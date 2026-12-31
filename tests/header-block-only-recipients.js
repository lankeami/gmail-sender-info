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
const { extractFunction } = require('./helpers/extract-function');
const { bootBanner, waitFor, openMessage } = require('./helpers/jsdom-banner');

const contentSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('  PASS: ' + name); }
  else { failed++; console.log('  FAIL: ' + name + (detail !== undefined ? ' — ' + JSON.stringify(detail) : '')); }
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
  'extractRawHeaderLines', 'resolveAuthResults', 'parseAuthResults', 'headerValues', 'topmostHeaderValue',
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
async function debugSection(rawHeaders, heading) {
  const { window } = bootBanner({ headers: rawHeaders });
  const doc = window.document;
  openMessage(window, { email: 'bob@globex.example' });

  const text = await waitFor(() => {
    const el = doc.querySelector('#gsi-banner .gsi-debug-content');
    const t = el ? el.textContent : '';
    return t.includes(heading) ? t : false;
  }, 4000);
  if (!text) return null;
  const start = text.indexOf(heading);
  const rest = text.slice(start + 1);
  const end = rest.indexOf('\n---');
  return text.slice(start, end === -1 ? undefined : start + 1 + end);
}

async function debugBccBlock(rawHeaders) {
  const { window } = bootBanner({ headers: rawHeaders });
  const doc = window.document;
  openMessage(window, { email: 'bob@globex.example' });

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

  // #92 review: an unreadable Reply-To list must not show the '(unreadable)'
  // sentinel as if it were a domain in the Debug section's Mismatch line.
  console.log('Debug panel Mismatch line for an unreadable Reply-To list');
  const unreadableHeaders = HEADERS.concat(['Reply-To: <bob@globex.example>, pay@evil.example (Collector)'], BODY_PLAIN).join('\r\n');
  const replyToBlock = await debugSection(unreadableHeaders, '--- Reply-To ---');
  const mismatchLine = replyToBlock ? (replyToBlock.split('\n').find(l => l.startsWith('Mismatch:')) || '') : '';
  check('Debug section rendered a Reply-To block', !!replyToBlock, replyToBlock);
  check('Mismatch line says YES', mismatchLine.startsWith('Mismatch: YES'), mismatchLine);
  check('Mismatch line says the list could not be read', mismatchLine.includes('could not be read'), mismatchLine);
  check('Mismatch line does not show the (unreadable) sentinel as a domain', !mismatchLine.includes('(unreadable)'), mismatchLine);
  check('Mismatch line names the sender domain', mismatchLine.includes('globex.example'), mismatchLine);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
