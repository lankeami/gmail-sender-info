/**
 * Issue #90 (step 4): threadRawMessage() and the Debug panel's BCC status
 * read only the raw header block. A raw (view=om) message whose body carries
 * From:/To:/Cc:/Delivered-To: lines after the first empty line must give the
 * same `from` and BCC status as the same message without them.
 *
 * Part 1 extracts threadRawMessage() and its helpers from src/content.js.
 * Part 2 drives the real content-script banner in jsdom on the raw-headers
 * path (gsi-headers-result with `headers`) and reads the Debug section's
 * "--- BCC Detection ---" block.
 * Run: node tests/header-block-only-recipients.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const contentSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const cacheSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'security-cache.js'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('  PASS: ' + name); }
  else { failed++; console.log('  FAIL: ' + name + (detail !== undefined ? ' — ' + JSON.stringify(detail) : '')); }
}

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`${name} not found in src/content.js`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`Unbalanced braces extracting ${name}`);
}

// A BCC'd message: Gmail's Delivered-To is me, the visible To is someone
// else and there is no Cc header. The injected body adds a Cc/To/
// Delivered-To naming me plus a From line.
const HEADERS = [
  'Delivered-To: me@acme.example',
  'Received: by 2002:a05:6a10 with SMTP id x; Mon, 28 Dec 2026 13:00:05 +0000',
  'Authentication-Results: mx.google.com; spf=pass smtp.mailfrom=globex.example; dkim=pass header.i=@globex.example; dmarc=pass (p=REJECT) header.from=globex.example',
  'From: Bob <bob@globex.example>',
  'To: other@acme.example',
  'Date: Mon, 28 Dec 2026 13:00:00 +0000',
  'Subject: invoice',
];
const BODY_PLAIN = ['', 'Hello, please see the invoice.'];
const BODY_INJECTED = [
  '',
  'Hello, please see the invoice.',
  'From: CEO <ceo@bank.example>',
  'To: me@acme.example',
  'Cc: me@acme.example',
  'Delivered-To: me@acme.example',
];
const PLAIN = HEADERS.concat(BODY_PLAIN).join('\r\n');
const INJECTED = HEADERS.concat(BODY_INJECTED).join('\r\n');

// ---------------------------------------------------------------------------
// Part 1: threadRawMessage()
// ---------------------------------------------------------------------------
console.log('threadRawMessage reads only the header block');
const NAMES = [
  'threadRawMessage', 'rawHeaderBlockOf', 'isSentByMeHeaders', 'parseRecipientHeaders', 'parseAddressList',
  'analyzeTimestamps', 'parseHeaderDate', 'timestampDelayThresholdHours', 'getTimestampHeaders',
  'extractRawHeaderLines', 'resolveAuthResults', 'parseAuthResults',
];
let threadRawMessage = null;
try {
  // eval is safe here: input is this repo's own committed source.
  threadRawMessage = new Function(NAMES.map(n => extractFunction(contentSource, n)).join('\n') + '\nreturn threadRawMessage;')();
} catch (err) {
  check('load threadRawMessage helpers', false, err.message);
}

if (threadRawMessage) {
  const plain = threadRawMessage('p1', { headers: PLAIN });
  const injected = threadRawMessage('i1', { headers: INJECTED });
  check('body From: line does not change fromEmail',
    plain && injected && plain.fromEmail === injected.fromEmail && injected.fromEmail === 'bob@globex.example',
    { plain: plain && plain.fromEmail, injected: injected && injected.fromEmail });

  // No From in the header block: a body From: must not supply one.
  const noFromHeaders = HEADERS.filter(l => !l.startsWith('From:'));
  const noFromPlain = threadRawMessage('n1', { headers: noFromHeaders.concat(BODY_PLAIN).join('\r\n') });
  const noFromInjected = threadRawMessage('n2', { headers: noFromHeaders.concat(BODY_INJECTED).join('\r\n') });
  check('header block without From → null with or without a body From: line',
    noFromPlain === null && noFromInjected === null,
    { plain: noFromPlain && noFromPlain.fromEmail, injected: noFromInjected && noFromInjected.fromEmail });
}

// ---------------------------------------------------------------------------
// Part 2: Debug panel BCC status (jsdom, raw-headers path)
// ---------------------------------------------------------------------------
function boot(rawHeaders) {
  const store = {};
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://mail.google.com/mail/u/0/',
    pretendToBeVisual: true,
    runScripts: 'dangerously',
  });
  const window = dom.window;
  window.console.debug = () => {};

  function reply(data) {
    window.dispatchEvent(new window.MessageEvent('message', {
      data, source: window, origin: window.location.origin,
    }));
  }
  window.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.type === 'gsi-fetch-headers') {
      reply({ type: 'gsi-headers-result', requestId: data.requestId, headers: rawHeaders });
    } else if (data.type === 'gsi-check-ai') {
      reply({
        type: 'gsi-ai-available-result', requestId: data.requestId,
        available: false, hasApi: false, status: 'unavailable',
      });
    }
  });

  window.chrome = {
    runtime: {
      id: 'gsi-test',
      lastError: undefined,
      getURL: (p) => 'chrome-extension://gsi-test/' + p,
      getManifest: () => ({ version: 'test' }),
      sendMessage: (msg, cb) => {
        if (!msg || msg.action !== 'getSenderInfo') {
          if (cb) cb(undefined);
          return;
        }
        const domain = String(msg.email || '').split('@')[1] || 'example.test';
        setTimeout(() => cb({
          fullDomain: domain, rootDomain: domain,
          logoUrl: `https://logo.test/${domain}.svg`, logoSource: 'bimi',
        }), 0);
      },
      onMessage: { addListener: () => {} },
    },
    storage: {
      local: {
        get(keys, cb) {
          const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(store);
          const out = {};
          for (const key of list) if (key in store) out[key] = store[key];
          setTimeout(() => { if (typeof cb === 'function') cb(out); }, 0);
          return Promise.resolve(out);
        },
        set(obj, cb) {
          Object.assign(store, obj);
          setTimeout(() => { if (typeof cb === 'function') cb(); }, 0);
          return Promise.resolve();
        },
        remove() {},
        clear() {},
      },
    },
  };

  const context = dom.getInternalVMContext();
  context.chrome = window.chrome;
  context.CSS = { escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, (ch) => '\\' + ch) };
  vm.runInContext(cacheSource, context);
  vm.runInContext(contentSource, context);
  return window;
}

function waitFor(fn, ms) {
  const start = Date.now();
  return new Promise((resolve) => {
    (function tick() {
      let value = false;
      try { value = fn(); } catch (err) { return resolve(null); }
      if (value) return resolve(value);
      if (Date.now() - start > ms) return resolve(null);
      setTimeout(tick, 15);
    })();
  });
}

async function debugBccBlock(rawHeaders) {
  const window = boot(rawHeaders);
  const doc = window.document;
  const subject = doc.createElement('div');
  subject.className = 'hP';
  subject.textContent = 'invoice';
  const sender = doc.createElement('span');
  sender.className = 'gD';
  sender.setAttribute('email', 'bob@globex.example');
  const msg = doc.createElement('div');
  msg.setAttribute('data-legacy-message-id', '18c0000000000001');
  msg.appendChild(sender);
  doc.body.append(subject, msg);

  const text = await waitFor(() => {
    const el = doc.querySelector('#gsi-banner .gsi-debug-content');
    const t = el ? el.textContent : '';
    return t.includes('--- BCC Detection ---') ? t : false;
  }, 4000);
  if (!text) return null;
  const start = text.indexOf('--- BCC Detection ---');
  const rest = text.slice(start + 1);
  const end = rest.indexOf('\n---');
  return text.slice(start, end === -1 ? undefined : start + 1 + end);
}

(async () => {
  console.log('Debug panel BCC status reads only the header block');
  const plainBlock = await debugBccBlock(PLAIN);
  const injectedBlock = await debugBccBlock(INJECTED);
  check('Debug section rendered a BCC Detection block (plain)', !!plainBlock);
  check('Debug section rendered a BCC Detection block (injected)', !!injectedBlock);
  check('plain BCC\'d message → status: bcc', !!plainBlock && plainBlock.includes('status: bcc'), plainBlock);
  check('body Cc:/To:/Delivered-To: lines leave status: bcc',
    !!injectedBlock && injectedBlock.includes('status: bcc'), injectedBlock);
  check('BCC Detection block identical with and without body header lines',
    !!plainBlock && plainBlock === injectedBlock, { plainBlock, injectedBlock });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
