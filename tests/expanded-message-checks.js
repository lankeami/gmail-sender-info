/**
 * Assertions for checkExpandedMessages() in src/content.js and its hook in the
 * MutationObserver scan() (issue #79, spec
 * docs/superpowers/specs/2026-12-29-thread-participants-design.md, "Who is
 * verified": any message the user expands is checked as it appears).
 * Run: node tests/expanded-message-checks.js
 *
 * Contract:
 *
 * checkExpandedMessages(state, root = document, fetcher = fetchEmailHeaders)
 *   state: { threadId, results: Map<id, result>, pending: Set<id>, onChecked }
 *   - Candidate ids come from getThreadMessageIds(root) (latest 20, plus the
 *     first message), so the 20-message cap still applies.
 *   - Only ids not already in state.results or state.pending are fetched.
 *     Returns null (no fetch) when there is nothing new.
 *   - When h2.hP[data-legacy-thread-id] changes, results/pending are reset.
 *   - Results land in state.results; state.onChecked(entries, state) is called
 *     with the newly checked [{ id, result }] so rows can upgrade from
 *     "not checked" to verified/failed.
 *   - Never clicks or mutates the Gmail DOM (no auto-expand).
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found in src/content.js`);
  let parens = 0;
  let bodyStart = -1;
  for (let i = start + marker.length - 1; i < source.length; i++) {
    if (source[i] === '(') parens++;
    else if (source[i] === ')' && --parens === 0) { bodyStart = source.indexOf('{', i); break; }
  }
  let depth = 0;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) {
      const head = source.lastIndexOf('\n', start);
      const isAsync = /async\s+$/.test(source.slice(head, start));
      return (isAsync ? 'async ' : '') + source.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced braces extracting ${name}`);
}

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

const factory = new Function('fetchEmailHeaders', `
  ${(src.match(/const THREAD_MESSAGE_CAP = \d+;/) || (() => { throw new Error('THREAD_MESSAGE_CAP not found in src/content.js'); })())[0]}
  ${(src.match(/const MESSAGE_CONTAINER_SEL = '[^']+';/) || (() => { throw new Error('MESSAGE_CONTAINER_SEL not found in src/content.js'); })())[0]}
  ${extractFunction(src, 'messageIdHex')}
  ${extractFunction(src, 'messageKey')}
  ${extractFunction(src, 'getThreadMessageIds')}
  ${extractFunction(src, 'fetchThreadMessageHeaders')}
  ${extractFunction(src, 'checkExpandedMessages')}
  return { checkExpandedMessages };
`);
const { checkExpandedMessages } = factory(async () => ({ headers: '' }));

const newState = () => ({ threadId: null, results: new Map(), pending: new Set(), onChecked: null });

(async () => {
  console.log('checkExpandedMessages');

  const win = new JSDOM(`<!doctype html><html><body>
    <h2 class="hP" data-legacy-thread-id="first1">Subj</h2>
    <div class="kv"><span class="gD" email="x@a.com"></span></div>
    <div class="kv"><span class="gD" email="y@b.com"></span></div>
    <div id="latest" data-legacy-message-id="latest1"></div>
  </body></html>`).window;
  const doc = win.document;
  const calls = [];
  const fetcher = async (id) => { calls.push(id); return { headers: `From: ${id}@x.com` }; };
  const state = newState();
  const seen = [];
  state.onChecked = (entries, s) => seen.push({ ids: entries.map(e => e.id), same: s === state });

  const clicks = [];
  doc.addEventListener('click', (e) => clicks.push(e.target), true);

  const first = await checkExpandedMessages(state, doc, fetcher);
  assert('initial pass fetches latest + first message',
    JSON.stringify(calls) === JSON.stringify(['latest1', 'first1']), calls);
  assert('results stored by id', state.results.get('latest1') && state.results.get('first1').headers === 'From: first1@x.com', [...state.results.keys()]);
  assert('returns the new entries', Array.isArray(first) && first.length === 2, first);
  assert('onChecked called with new entries and state',
    seen.length === 1 && seen[0].same && seen[0].ids.join() === 'latest1,first1', seen);
  assert('threadId recorded', state.threadId === 'first1', state.threadId);
  assert('pending cleared after fetch', state.pending.size === 0, [...state.pending]);

  const again = checkExpandedMessages(state, doc, fetcher);
  assert('no new ids → returns null, no fetch', again === null && calls.length === 2, { again, calls });

  // User expands a collapsed message: Gmail adds data-legacy-message-id.
  const kv = doc.querySelectorAll('.kv')[0];
  kv.setAttribute('data-legacy-message-id', 'mid2');
  const before = doc.body.innerHTML;
  const second = await checkExpandedMessages(state, doc, fetcher);
  assert('newly expanded message fetched once', calls.length === 3 && calls[2] === 'mid2', calls);
  assert('only the new entry is reported', second.length === 1 && second[0].id === 'mid2', second);
  assert('onChecked fired for the newly expanded message', seen.length === 2 && seen[1].ids.join() === 'mid2', seen);
  assert('never clicks or mutates the Gmail DOM', clicks.length === 0 && doc.body.innerHTML === before);

  // Concurrent scans while a fetch is in flight do not refetch.
  {
    const s = newState();
    let release;
    const slowCalls = [];
    const slow = (id) => { slowCalls.push(id); return new Promise(r => { release = () => r({ headers: id }); }); };
    const d = new JSDOM('<div data-legacy-message-id="p1"></div>').window.document;
    const p = checkExpandedMessages(s, d, slow);
    const q = checkExpandedMessages(s, d, slow);
    assert('in-flight id not refetched by a second scan', q === null && slowCalls.length === 1, slowCalls);
    release();
    await p;
    assert('in-flight result stored', s.results.has('p1') && s.pending.size === 0);
  }

  // Thread change resets state.
  {
    const h2 = doc.querySelector('h2.hP');
    h2.setAttribute('data-legacy-thread-id', 'other9');
    doc.querySelectorAll('[data-legacy-message-id]').forEach(el => el.removeAttribute('data-legacy-message-id'));
    doc.body.insertAdjacentHTML('beforeend', '<div data-legacy-message-id="o2"></div>');
    calls.length = 0;
    await checkExpandedMessages(state, doc, fetcher);
    assert('new thread resets results', state.threadId === 'other9' && !state.results.has('latest1') && state.results.has('o2'), [...state.results.keys()]);
    assert('new thread ids fetched', calls.join() === 'o2,other9', calls);
  }

  // Thread switch while thread A's fetch is still in flight: A's late results
  // must not land in B's state or re-render B's rows.
  {
    const s = newState();
    const seenIds = [];
    s.onChecked = (entries) => seenIds.push(...entries.map(e => e.id));
    let releaseA;
    const deferred = (id) => (id === 'a1'
      ? new Promise(r => { releaseA = () => r({ headers: 'From: a1@a.test' }); })
      : Promise.resolve({ headers: `From: ${id}@b.test` }));
    const d = new JSDOM('<h2 class="hP" data-legacy-thread-id="a1"></h2>').window.document;
    const pA = checkExpandedMessages(s, d, deferred);
    d.querySelector('h2.hP').setAttribute('data-legacy-thread-id', 'b1');
    d.body.insertAdjacentHTML('beforeend', '<div data-legacy-message-id="b2"></div>');
    await checkExpandedMessages(s, d, deferred);
    releaseA();
    await pA;
    assert('mid-fetch switch: onChecked never sees thread A ids', !seenIds.includes('a1'), seenIds);
    assert('mid-fetch switch: state holds only thread B ids',
      s.threadId === 'b1' && [...s.results.keys()].sort().join() === 'b1,b2', [...s.results.keys()]);
    assert('mid-fetch switch: thread B results were reported', seenIds.includes('b2'), seenIds);
  }

  // 20-message cap respected.
  {
    let html = '<h2 class="hP" data-legacy-thread-id="first"></h2>';
    for (let i = 1; i <= 25; i++) html += `<div data-legacy-message-id="m${i}"></div>`;
    const d = new JSDOM(html).window.document;
    const s = newState();
    const c = [];
    await checkExpandedMessages(s, d, async (id) => { c.push(id); return { headers: id }; });
    assert('at most 20 fetched (latest 19 plus the first message)', c.length === 20 && c.includes('first') && c.includes('m7') && !c.includes('m6'), c);
  }

  // A failed fetch is not cached; it is retried with backoff, at most 3 tries.
  {
    const s = newState();
    let renders = 0;
    s.onChecked = () => { renders++; };
    let attempt = 0;
    const flaky = async (id) => { attempt++; return attempt === 1 ? { error: 'timeout' } : { headers: id }; };
    const d = new JSDOM('<div data-legacy-message-id="r1"></div>').window.document;
    await checkExpandedMessages(s, d, flaky);
    assert('failed fetch is not stored', !s.results.has('r1') && s.pending.size === 0, [...s.results.keys()]);
    assert('an all-failed batch does not re-render', renders === 0, renders);
    assert('an immediate rescan waits for the backoff (no retry loop)', checkExpandedMessages(s, d, flaky) === null && attempt === 1, attempt);
    s.failures.get('r1').nextAt = 0; // backoff elapsed
    const retry = checkExpandedMessages(s, d, flaky);
    assert('failed fetch is retried once the backoff passes', retry !== null);
    await retry;
    assert('retried fetch stored once it succeeds', s.results.has('r1') && attempt === 2, attempt);
    assert('success re-renders', renders === 1, renders);
  }
  {
    const s = newState();
    let attempt = 0;
    const tried = [];
    const dead = async (id) => { attempt++; tried.push(id); return { error: 'HTTP 500' }; };
    const d = new JSDOM('<div data-legacy-message-id="z1"></div>').window.document;
    for (let i = 0; i < 5; i++) {
      const p = checkExpandedMessages(s, d, dead);
      if (p) await p;
      if (s.failures.has('z1')) s.failures.get('z1').nextAt = 0;
    }
    assert('a message that keeps failing is tried at most 3 times', attempt === 3, attempt);
    d.querySelector('div').remove();
    d.body.insertAdjacentHTML('beforeend', '<h2 class="hP" data-legacy-thread-id="newthread"></h2><div data-legacy-message-id="z1"></div>');
    tried.length = 0;
    await checkExpandedMessages(s, d, dead);
    assert('failures reset when the thread changes', tried.includes('z1'), tried);
  }

  // A throwing onChecked never breaks the check.
  {
    const s = newState();
    s.onChecked = () => { throw new Error('render failed'); };
    const d = new JSDOM('<div data-legacy-message-id="t1"></div>').window.document;
    let threw = false;
    try { await checkExpandedMessages(s, d, async () => ({ headers: '' })); } catch (_) { threw = true; }
    assert('onChecked error is contained', !threw && s.results.has('t1'));
  }

  console.log('scan() hook');
  {
    const scanBody = extractFunction(src, 'scan');
    assert('scan() calls checkExpandedMessages for the open thread', /checkExpandedMessages\(/.test(scanBody), scanBody);
    const checkBody = extractFunction(src, 'checkExpandedMessages');
    assert('checkExpandedMessages never clicks or dispatches events',
      !/\.click\(|dispatchEvent/.test(checkBody) && !/\.click\(|dispatchEvent/.test(scanBody));
    const insertBody = extractFunction(src, 'insertBanner');
    assert('insertBanner keeps checks when rebuilding in the same thread (no confirm/reset/refetch loop)',
      /removeBanner\(\s*\{\s*keepChecks\s*:\s*true\s*\}\s*\)/.test(insertBody));
  }

  console.log('removeBanner() — keepChecks behavior');
  {
    const removeBanner = (doc, checks) => new Function('document', 'expandedMessageChecks',
      `let currentBannerEmail = 'x@y.example';\n${extractFunction(src, 'removeBanner')}\nreturn removeBanner;`)(doc, checks);
    const filled = () => ({
      threadId: 'th1',
      results: new Map([['m1', { headers: 'From: me@x.example\r\n' }]]),
      pending: new Set(['m2']),
      failures: new Map([['m3', { count: 1, nextAt: 0 }]]),
    });
    const doc = () => new JSDOM('<div id="gsi-banner"></div>').window.document;

    const d1 = doc();
    const kept = filled();
    removeBanner(d1, kept)({ keepChecks: true });
    assert('keepChecks: true removes the banner', !d1.getElementById('gsi-banner'));
    assert('keepChecks: true keeps results, pending, failures and threadId',
      kept.threadId === 'th1' && kept.results.has('m1') && kept.pending.has('m2') && kept.failures.has('m3'), kept);

    const d2 = doc();
    const reset = filled();
    removeBanner(d2, reset)();
    assert('removeBanner() with no args removes the banner', !d2.getElementById('gsi-banner'));
    assert('removeBanner() with no args clears results, pending and failures, and nulls threadId',
      reset.threadId === null && reset.results.size === 0 && reset.pending.size === 0 && reset.failures.size === 0, reset);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
