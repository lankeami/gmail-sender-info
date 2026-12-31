/**
 * Assertions for first-occurrence-wins recipient headers (issue #90).
 * Gmail prepends its own Delivered-To, so the topmost one is the real
 * mailbox; a later sender-added Delivered-To/To/Cc/Bcc/Reply-To must never
 * replace the first one. Checks the raw path (parseRecipientHeaders +
 * detectBccStatus in content.js) and parity with the HTML path
 * (firstHeader() in page-fetch.js).
 * Run: node tests/recipient-header-first-wins.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const contentSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const pfSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'page-fetch.js'), 'utf8');

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

function extractContentFunction(name) {
  const marker = `function ${name}(`;
  const start = contentSrc.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found in src/content.js`);
  let depth = 0;
  for (let i = contentSrc.indexOf('{', start); i < contentSrc.length; i++) {
    if (contentSrc[i] === '{') depth++;
    else if (contentSrc[i] === '}') {
      depth--;
      if (depth === 0) return contentSrc.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced braces extracting ${name}`);
}

const parseRecipientHeaders = new Function(`${extractContentFunction('parseRecipientHeaders')}; return parseRecipientHeaders;`)();
const detectBccStatus = new Function(`${extractContentFunction('detectBccStatus')}; return detectBccStatus;`)();

async function runPageFetchHandler(html) {
  const listeners = [];
  const posted = [];
  const win = {
    location: { origin: 'https://mail.google.com', pathname: '/mail/u/0/' },
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    postMessage: (msg) => posted.push(msg),
  };
  win.window = win;
  const ctx = vm.createContext({
    window: win, document: { querySelector: () => null }, console, URL, setTimeout, clearTimeout,
    fetch: async () => ({ ok: true, text: async () => html }),
  });
  vm.runInContext(pfSrc, ctx);
  for (const listener of listeners) {
    await listener({ source: win, data: { type: 'gsi-fetch-headers', messageId: 'test', requestId: 1 } });
  }
  return posted.find(m => m.type === 'gsi-headers-result' && m.requestId === 1);
}

function htmlPage(headerBlock) {
  return [
    '<html><head><title>Show original</title></head><body>',
    '<pre class="raw_message_text" id="raw_message_text">',
    headerBlock,
    '',
    'Body text.',
    '</pre>',
    '</body></html>',
  ].join('\n');
}

// Gmail's Delivered-To at the top; the sender BCC'd me and added their own
// Delivered-To/To lower down to make the message look directly addressed.
const BCC_SPOOF = [
  'Delivered-To: me@acme.example',
  'Received: by 2002:a05:6000:1:b0:1 with SMTP id x; Mon, 21 Dec 2026 10:00:01 +0000',
  'From: sender@legit.example',
  'To: other@acme.example',
  'Subject: Invoice',
  'Date: Mon, 21 Dec 2026 10:00:00 +0000',
  'Delivered-To: other@acme.example',
].join('\r\n');

const DUPLICATES = [
  'Delivered-To: me@acme.example',
  'From: sender@legit.example',
  'To: first-to@acme.example',
  'Cc: first-cc@acme.example',
  'Bcc: first-bcc@acme.example',
  'Reply-To: first-reply@legit.example',
  'Subject: Dupes',
  'To: second-to@evil.example',
  'Cc: second-cc@evil.example',
  'Bcc: second-bcc@evil.example',
  'Reply-To: second-reply@evil.example',
  'Delivered-To: second-dt@evil.example',
].join('\r\n');

(async () => {
  console.log('Raw path: later sender-added Delivered-To keeps a BCC\'d message bcc');
  {
    const rh = parseRecipientHeaders(BCC_SPOOF) || {};
    assert('deliveredTo is the topmost (Gmail) value', rh.deliveredTo === 'me@acme.example', rh.deliveredTo);
    assert('recipientStatus is bcc', detectBccStatus(rh) === 'bcc', detectBccStatus(rh));
  }

  console.log('Raw path: duplicate To/Cc/Bcc/Reply-To/Delivered-To keep the first value');
  {
    const rh = parseRecipientHeaders(DUPLICATES) || {};
    assert('to is first', rh.to === 'first-to@acme.example', rh.to);
    assert('cc is first', rh.cc === 'first-cc@acme.example', rh.cc);
    assert('bcc is first', rh.bcc === 'first-bcc@acme.example', rh.bcc);
    assert('replyTo is first', rh.replyTo === 'first-reply@legit.example', rh.replyTo);
    assert('deliveredTo is first', rh.deliveredTo === 'me@acme.example', rh.deliveredTo);
  }

  console.log('Raw path: folded first header still wins over a later one');
  {
    const rh = parseRecipientHeaders('To: "First Person"\r\n <first@acme.example>\r\nTo: later@evil.example') || {};
    assert('folded first To wins', rh.to === '"First Person" <first@acme.example>', rh.to);
  }

  console.log('Parity: raw path and HTML path agree on duplicate headers');
  for (const [label, block] of [['bcc spoof', BCC_SPOOF], ['duplicates', DUPLICATES]]) {
    const raw = parseRecipientHeaders(block) || {};
    const msg = await runPageFetchHandler(htmlPage(block));
    const a = (msg && msg.authData) || {};
    const html = {
      to: a.toHeader, cc: a.ccHeader, bcc: a.bccHeader, deliveredTo: a.deliveredTo, replyTo: a.replyTo,
    };
    for (const key of ['to', 'cc', 'bcc', 'deliveredTo', 'replyTo']) {
      assert(`${label}: ${key} matches`, raw[key] === html[key], { raw: raw[key], html: html[key] });
    }
    const htmlStatus = detectBccStatus({
      to: a.toHeader, cc: a.ccHeader, bcc: a.bccHeader, deliveredTo: a.deliveredTo, isMailingList: a.isMailingList,
    });
    assert(`${label}: recipientStatus matches`, detectBccStatus(raw) === htmlStatus, { raw: detectBccStatus(raw), html: htmlStatus });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
