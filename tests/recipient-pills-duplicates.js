/**
 * Banner BCC and Reply-To pills on messages whose header block repeats a
 * recipient header (issue #90). Drives the real content-script banner in
 * jsdom, on the raw-headers path (gsi-headers-result `headers`) and on the
 * HTML path (authData built by the real page-fetch.js handler), so a
 * regression in computeRecipientChecks() or a parser swap shows up in the
 * pills the user sees, not only in the parser unit tests.
 * Run: node tests/recipient-pills-duplicates.js
 */

const { bootBanner, waitFor, openMessage, waitSettledBanner, findPill } = require('./helpers/jsdom-banner');
const { runPageFetchHandler, htmlPage } = require('./helpers/page-fetch-handler');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('  PASS: ' + name); }
  else { failed++; console.log('  FAIL: ' + name + (detail !== undefined ? ' — ' + JSON.stringify(detail) : '')); }
}

const SENDER = 'sender@vendor.example';
const AR = 'Authentication-Results: mx.google.com; spf=pass smtp.mailfrom=vendor.example; dkim=pass header.i=@vendor.example; dmarc=pass (p=REJECT) header.from=vendor.example';

function block(lines) {
  return [
    'Delivered-To: me@acme.example',
    'Received: by 2002:a05:1234 with SMTP id x; Mon, 21 Dec 2026 10:00:05 -0800 (PST)',
    AR,
    `From: Sender <${SENDER}>`,
    'Subject: Invoice',
    'Date: Mon, 21 Dec 2026 10:00:00 -0800',
  ].concat(lines).join('\r\n');
}

// Gmail prepends Delivered-To: me; the sender adds a second one matching To.
const BCC_SPOOF = block(['To: other@acme.example', 'Delivered-To: other@acme.example']);
// The first Reply-To points off-domain; a later one is on the sender's domain.
const REPLY_FIRST_MISMATCH = block([
  'To: me@acme.example',
  'Reply-To: Collector <pay@evil.example>',
  'Reply-To: billing@vendor.example',
]);
// A same-domain Reply-To first hides an off-domain one below it unless every
// Reply-To is checked: RFC 5322 allows one, Gmail has no prepended Reply-To,
// and a client honoring the later one sends replies to the attacker.
const REPLY_SECOND_MISMATCH = block([
  'To: me@acme.example',
  'Reply-To: billing@vendor.example',
  'Reply-To: Collector <pay@evil.example>',
]);
// Every Reply-To is on the sender's domain.
const REPLY_ALL_SAME = block([
  'To: me@acme.example',
  'Reply-To: billing@vendor.example',
  'Reply-To: help@vendor.example',
]);

// One Reply-To line listing two addresses, the second off-domain (#92).
const REPLY_MULTI_ADDRESS = block([
  'To: me@acme.example',
  'Reply-To: <billing@vendor.example>, Collector <pay@evil.example>',
]);

// One Reply-To line the parser cannot read unambiguously (#92 review).
const REPLY_UNREADABLE = block([
  'To: me@acme.example',
  'Reply-To: <billing@vendor.example>, pay@evil.example (Collector)',
]);

async function bannerFor(source) {
  const { window } = bootBanner(source);
  openMessage(window, { email: SENDER });
  return waitSettledBanner(window);
}

function visiblePill(banner, text, ms = 2000) {
  return waitFor(() => {
    const pill = findPill(banner, text);
    return pill && pill.style.display !== 'none' ? pill : false;
  }, ms);
}

async function hiddenPill(banner, text) {
  await new Promise((r) => setTimeout(r, 300));
  const pill = findPill(banner, text);
  return !!pill && pill.style.display === 'none';
}

// Gmail's "Show original" page HTML-escapes the raw message inside <pre>.
const escapeHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function sources(headers) {
  const msg = await runPageFetchHandler(htmlPage(escapeHtml(headers)));
  return [['raw path', { headers }], ['HTML path', { authData: msg && msg.authData }]];
}

(async () => {
  for (const [label, source] of await sources(BCC_SPOOF)) {
    console.log(`${label}: a sender-added Delivered-To cannot hide the BCC pill`);
    const banner = await bannerFor(source);
    check(`${label}: banner rendered and auth settled`, !!banner);
    check(`${label}: BCC pill is visible`, !!(await visiblePill(banner, 'BCC')));
  }

  for (const [label, source] of await sources(REPLY_FIRST_MISMATCH)) {
    console.log(`${label}: duplicate Reply-To, first one off-domain`);
    const banner = await bannerFor(source);
    const pill = await visiblePill(banner, 'REPLY-TO');
    check(`${label}: Reply-To pill is visible`, !!pill);
    check(`${label}: Reply-To pill names the off-domain address`,
      !!pill && pill.title.includes('pay@evil.example'), pill && pill.title);
    check(`${label}: BCC pill stays hidden (To is me)`, await hiddenPill(banner, 'BCC'));
  }

  for (const [label, source] of await sources(REPLY_SECOND_MISMATCH)) {
    console.log(`${label}: duplicate Reply-To, a later one off-domain`);
    const banner = await bannerFor(source);
    const pill = await visiblePill(banner, 'REPLY-TO');
    check(`${label}: Reply-To pill is visible`, !!pill);
    check(`${label}: Reply-To pill names the off-domain address`,
      !!pill && pill.title.includes('pay@evil.example'), pill && pill.title);
  }

  for (const [label, source] of await sources(REPLY_MULTI_ADDRESS)) {
    console.log(`${label}: one Reply-To line, second address off-domain`);
    const banner = await bannerFor(source);
    const pill = await visiblePill(banner, 'REPLY-TO');
    check(`${label}: Reply-To pill is visible`, !!pill);
    check(`${label}: Reply-To pill names the off-domain address`,
      !!pill && pill.title.includes('pay@evil.example'), pill && pill.title);
  }

  for (const [label, source] of await sources(REPLY_UNREADABLE)) {
    console.log(`${label}: one Reply-To line that cannot be read`);
    const banner = await bannerFor(source);
    const pill = await visiblePill(banner, 'REPLY-TO');
    check(`${label}: Reply-To pill is visible`, !!pill);
    check(`${label}: Reply-To pill says the list could not be read`,
      !!pill && /could not be read/.test(pill.title), pill && pill.title);
    check(`${label}: Reply-To pill title never says ((unreadable))`,
      !!pill && !pill.title.includes('((unreadable))'), pill && pill.title);
  }

  for (const [label, source] of await sources(REPLY_ALL_SAME)) {
    console.log(`${label}: duplicate Reply-To, all on the sender's domain`);
    const banner = await bannerFor(source);
    check(`${label}: Reply-To pill stays hidden`, await hiddenPill(banner, 'REPLY-TO'));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
