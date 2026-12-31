/**
 * Assertions for first-occurrence-wins recipient headers (issue #90).
 * Gmail prepends its own Delivered-To, so the topmost value must win: a
 * sender-added Delivered-To (or To/Cc/Bcc/Reply-To) lower in the header block
 * must not replace the first one. Checks the raw path (parseRecipientHeaders +
 * detectBccStatus in src/content.js) and that the HTML path (page-fetch.js
 * firstHeader(), fed a <pre id="raw_message_text">) returns the same values.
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

const { extractFunction } = require('./helpers/extract-function');
const extractContentFunction = (name) => extractFunction(contentSrc, name, 'src/content.js');

const sandbox = vm.createContext({});
vm.runInContext(
  [extractContentFunction('parseRecipientHeaders'), extractContentFunction('detectBccStatus')].join('\n'),
  sandbox,
);
const parseRecipientHeaders = sandbox.parseRecipientHeaders;
const detectBccStatus = sandbox.detectBccStatus;

/** Run page-fetch.js's gsi-fetch-headers handler on an HTML "Show original" page. */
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

function htmlPage(headerBlock, body = 'Body text.') {
  return [
    '<html><head><title>Show original</title></head><body>',
    '<pre class="raw_message_text" id="raw_message_text">',
    headerBlock,
    '',
    body,
    '</pre>',
    '</body></html>',
  ].join('\n');
}

/** Map HTML-path authData to the same shape content.js builds for detectBccStatus. */
function htmlRecipientHeaders(authData) {
  return {
    to: authData.toHeader || '',
    cc: authData.ccHeader || '',
    bcc: authData.bccHeader || '',
    deliveredTo: authData.deliveredTo || '',
    isMailingList: authData.isMailingList || false,
    replyTo: authData.replyTo || '',
  };
}

// Gmail prepends Delivered-To; the sender adds a second one matching To.
const BCC_SPOOF = [
  'Delivered-To: me@acme.example',
  'Received: by 2002:a05:1234 with SMTP id x; Mon, 21 Dec 2026 10:00:05 -0800 (PST)',
  'From: sender@vendor.example',
  'To: other@acme.example',
  'Subject: Invoice',
  'Date: Mon, 21 Dec 2026 10:00:00 -0800',
  'Delivered-To: other@acme.example',
].join('\n');

const DUPLICATES = [
  'Delivered-To: me@acme.example',
  'From: sender@vendor.example',
  'To: first-to@acme.example',
  'Cc: first-cc@acme.example',
  'Bcc: first-bcc@acme.example',
  'Reply-To: first-reply@vendor.example',
  'Subject: Duplicates',
  'Date: Mon, 21 Dec 2026 10:00:00 -0800',
  'To: second-to@evil.example',
  'Cc: second-cc@evil.example',
  'Bcc: second-bcc@evil.example',
  'Reply-To: second-reply@evil.example',
  'Delivered-To: second-delivered@evil.example',
].join('\n');

const DUPLICATES_CRLF_FOLDED = [
  'Delivered-To: me@acme.example',
  'To: first-to@acme.example,',
  '  colleague@acme.example',
  'Reply-To: first-reply@vendor.example',
  'Cc: first-cc@acme.example',
  'Bcc: first-bcc@acme.example',
  'From: sender@vendor.example',
  'to: second-to@evil.example',
  'cc: second-cc@evil.example',
  'BCC: second-bcc@evil.example',
  'REPLY-TO: second-reply@evil.example',
].join('\r\n');

(async () => {
  console.log('Raw path: sender-added Delivered-To cannot hide a BCC');
  {
    const parsed = parseRecipientHeaders(BCC_SPOOF);
    assert('deliveredTo is the Gmail-prepended (first) value',
      parsed && parsed.deliveredTo === 'me@acme.example', parsed && parsed.deliveredTo);
    const status = detectBccStatus(parsed);
    assert('recipientStatus stays bcc', status === 'bcc', status);
  }

  console.log('Raw path: duplicate headers keep the first value');
  {
    const parsed = parseRecipientHeaders(DUPLICATES) || {};
    assert('To keeps first', parsed.to === 'first-to@acme.example', parsed.to);
    assert('Cc keeps first', parsed.cc === 'first-cc@acme.example', parsed.cc);
    assert('Bcc keeps first', parsed.bcc === 'first-bcc@acme.example', parsed.bcc);
    assert('Reply-To keeps first', parsed.replyTo === 'first-reply@vendor.example', parsed.replyTo);
    assert('Delivered-To keeps first', parsed.deliveredTo === 'me@acme.example', parsed.deliveredTo);
    assert('From keeps first (unchanged)', parsed.from === 'sender@vendor.example', parsed.from);
  }

  console.log('Raw path: folded, CRLF, mixed-case duplicates keep the first value');
  {
    const parsed = parseRecipientHeaders(DUPLICATES_CRLF_FOLDED) || {};
    assert('folded To keeps first (unfolded)',
      parsed.to === 'first-to@acme.example, colleague@acme.example', parsed.to);
    assert('Reply-To keeps first despite upper-case duplicate',
      parsed.replyTo === 'first-reply@vendor.example', parsed.replyTo);
    assert('Cc keeps first despite lower-case duplicate', parsed.cc === 'first-cc@acme.example', parsed.cc);
    assert('Bcc keeps first despite upper-case duplicate', parsed.bcc === 'first-bcc@acme.example', parsed.bcc);
  }

  console.log('HTML path: sender-added Delivered-To cannot hide a BCC');
  {
    const msg = await runPageFetchHandler(htmlPage(BCC_SPOOF));
    const auth = (msg && msg.authData) || {};
    assert('HTML deliveredTo is first', auth.deliveredTo === 'me@acme.example', auth.deliveredTo);
    const status = detectBccStatus(htmlRecipientHeaders(auth));
    assert('HTML recipientStatus is bcc', status === 'bcc', status);
  }

  console.log('Parity: raw path and HTML path agree on duplicate-header blocks');
  for (const [label, block] of [['BCC spoof', BCC_SPOOF], ['duplicates', DUPLICATES], ['CRLF folded', DUPLICATES_CRLF_FOLDED]]) {
    const raw = parseRecipientHeaders(block) || {};
    const msg = await runPageFetchHandler(htmlPage(block));
    const auth = (msg && msg.authData) || {};
    const html = {
      to: auth.toHeader, cc: auth.ccHeader, bcc: auth.bccHeader,
      deliveredTo: auth.deliveredTo, replyTo: auth.replyTo,
    };
    // A field unset on both paths proves nothing about parity: report it as
    // skipped instead of counting it as a passing comparison.
    let compared = 0;
    for (const field of ['to', 'cc', 'bcc', 'deliveredTo', 'replyTo']) {
      if (raw[field] === undefined && html[field] === undefined) {
        console.log(`  SKIP: ${label}: ${field} unset on both paths`);
        continue;
      }
      compared++;
      assert(`${label}: ${field} identical`, raw[field] === html[field], { raw: raw[field], html: html[field] });
    }
    assert(`${label}: at least two parsed fields compared`, compared >= 2, compared);
    assert(`${label}: BCC status identical`,
      detectBccStatus(raw) === detectBccStatus(htmlRecipientHeaders(auth)),
      { raw: detectBccStatus(raw), html: detectBccStatus(htmlRecipientHeaders(auth)) });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
