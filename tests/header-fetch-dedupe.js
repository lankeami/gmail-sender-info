/**
 * Assertions for fetchEmailHeaders dedup (issue #69).
 * Stubs window.postMessage and the response listener, then verifies:
 *   - one postMessage per message ID while a request is pending
 *   - concurrent callers share the same promise
 *   - the pending map is empty after success, error, or timeout
 * Run: node tests/header-fetch-dedupe.js
 */

const fs = require('fs');
const path = require('path');

// --- Extract the function and its supporting state from content.js ---

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found in source`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced braces extracting ${name}`);
}

// Build a sandbox with stubbed globals that fetchEmailHeaders needs
let postMessages = [];
let messageListeners = [];
let timeoutCallbacks = [];

function resetStubs() {
  postMessages = [];
  messageListeners = [];
  timeoutCallbacks = [];
}

// Build the module in a closure that mirrors content.js's IIFE environment
function buildModule() {
  resetStubs();

  const fnSource = extractFunction(src, 'fetchEmailHeaders');

  // The function relies on these variables from the enclosing IIFE scope:
  //   let headerRequestId = 0;
  //   const pendingHeaderRequests = new Map();
  //   const pendingHeaderFetches = new Map();   // <-- the new dedup map
  const moduleCode = `
    let headerRequestId = 0;
    const pendingHeaderRequests = new Map();
    const pendingHeaderFetches = new Map();

    const _postMessages = [];
    const _timeoutCallbacks = [];
    const _messageListeners = [];

    const window = {
      postMessage(data, origin) { _postMessages.push({ data, origin }); },
      addEventListener(type, fn) { if (type === 'message') _messageListeners.push(fn); },
      location: { origin: 'https://mail.google.com' },
    };

    function setTimeout(fn, ms) { _timeoutCallbacks.push({ fn, ms }); }

    ${fnSource}

    // Simulate a response arriving for a given requestId
    function simulateResponse(requestId, payload) {
      for (const [rid, resolve] of pendingHeaderRequests) {
        if (rid === requestId) {
          pendingHeaderRequests.delete(rid);
          resolve(payload);
          return;
        }
      }
    }

    return {
      fetchEmailHeaders,
      get pendingHeaderFetches() { return pendingHeaderFetches; },
      get pendingHeaderRequests() { return pendingHeaderRequests; },
      get postMessages() { return _postMessages; },
      get timeoutCallbacks() { return _timeoutCallbacks; },
      simulateResponse,
    };
  `;

  return new Function(moduleCode)();
}

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

// ---- Test: one postMessage per messageId while pending ----
console.log('dedup: one postMessage per messageId while pending');
{
  const mod = buildModule();

  const p1 = mod.fetchEmailHeaders('msg-abc');
  const p2 = mod.fetchEmailHeaders('msg-abc');
  const p3 = mod.fetchEmailHeaders('msg-abc');

  // Only one postMessage should have been sent for msg-abc
  const fetchMessages = mod.postMessages.filter(m => m.data.type === 'gsi-fetch-headers');
  assert('only one postMessage sent for three calls', fetchMessages.length === 1, fetchMessages.length);
  assert('postMessage carries messageId', fetchMessages[0].data.messageId === 'msg-abc');
  assert('postMessage targets window.location.origin', fetchMessages[0].origin === 'https://mail.google.com');
}

// ---- Test: concurrent callers share the same promise ----
console.log('dedup: shared promise');
{
  const mod = buildModule();

  const p1 = mod.fetchEmailHeaders('msg-xyz');
  const p2 = mod.fetchEmailHeaders('msg-xyz');

  assert('same promise returned for same messageId', p1 === p2);
}

// ---- Test: different messageIds get separate requests ----
console.log('dedup: different messageIds are independent');
{
  const mod = buildModule();

  const p1 = mod.fetchEmailHeaders('msg-aaa');
  const p2 = mod.fetchEmailHeaders('msg-bbb');

  assert('different promises for different messageIds', p1 !== p2);
  const fetchMessages = mod.postMessages.filter(m => m.data.type === 'gsi-fetch-headers');
  assert('two postMessages for two different messageIds', fetchMessages.length === 2, fetchMessages.length);
}

// ---- Test: pending map empty after success ----
console.log('dedup: pending map cleared after success');
(async () => {
  const mod = buildModule();

  const p = mod.fetchEmailHeaders('msg-ok');
  assert('pendingHeaderFetches has entry while pending', mod.pendingHeaderFetches.has('msg-ok'));

  // Find the requestId that was posted
  const reqId = mod.postMessages[0].data.requestId;

  // Simulate a successful response
  mod.simulateResponse(reqId, { headers: 'From: test@example.com' });
  const result = await p;

  assert('resolves with the response', result && result.headers === 'From: test@example.com', result);
  assert('pendingHeaderFetches empty after success', mod.pendingHeaderFetches.size === 0, mod.pendingHeaderFetches.size);
  assert('pendingHeaderRequests empty after success', mod.pendingHeaderRequests.size === 0, mod.pendingHeaderRequests.size);

  // ---- Test: a new call after resolution sends a fresh postMessage ----
  console.log('dedup: new request after resolution');
  const p2 = mod.fetchEmailHeaders('msg-ok');
  assert('new promise after resolution', p2 !== p);
  const fetchMessages = mod.postMessages.filter(m => m.data.type === 'gsi-fetch-headers');
  assert('second postMessage sent after resolution', fetchMessages.length === 2, fetchMessages.length);

  // ---- Test: pending map empty after error ----
  console.log('dedup: pending map cleared after error');
  {
    const mod2 = buildModule();
    const pe = mod2.fetchEmailHeaders('msg-err');
    assert('pendingHeaderFetches has entry while pending (error test)', mod2.pendingHeaderFetches.has('msg-err'));
    const eReqId = mod2.postMessages[0].data.requestId;
    mod2.simulateResponse(eReqId, { error: 'network_failure' });
    const errResult = await pe;
    assert('resolves with error payload', errResult && errResult.error === 'network_failure', errResult);
    assert('pendingHeaderFetches empty after error', mod2.pendingHeaderFetches.size === 0, mod2.pendingHeaderFetches.size);
  }

  // ---- Test: pending map empty after timeout ----
  console.log('dedup: pending map cleared after timeout');
  {
    const mod3 = buildModule();
    const pt = mod3.fetchEmailHeaders('msg-timeout');
    assert('pendingHeaderFetches has entry while pending (timeout test)', mod3.pendingHeaderFetches.has('msg-timeout'));

    // Fire the timeout callback
    assert('timeout callback registered', mod3.timeoutCallbacks.length === 1);
    mod3.timeoutCallbacks[0].fn();
    const timeoutResult = await pt;
    assert('resolves with timeout error', timeoutResult && timeoutResult.error === 'timeout', timeoutResult);
    assert('pendingHeaderFetches empty after timeout', mod3.pendingHeaderFetches.size === 0, mod3.pendingHeaderFetches.size);
    assert('pendingHeaderRequests empty after timeout', mod3.pendingHeaderRequests.size === 0, mod3.pendingHeaderRequests.size);
  }

  // ---- Test: shared promise resolves for all callers ----
  console.log('dedup: all callers receive the result');
  {
    const mod4 = buildModule();
    const pa = mod4.fetchEmailHeaders('msg-shared');
    const pb = mod4.fetchEmailHeaders('msg-shared');
    const pc = mod4.fetchEmailHeaders('msg-shared');

    const reqId4 = mod4.postMessages[0].data.requestId;
    mod4.simulateResponse(reqId4, { headers: 'shared-result' });

    const [ra, rb, rc] = await Promise.all([pa, pb, pc]);
    assert('all three callers get the same result', ra.headers === 'shared-result' && rb.headers === 'shared-result' && rc.headers === 'shared-result');
  }

  // ---- Summary ----
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
