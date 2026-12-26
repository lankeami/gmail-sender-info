/**
 * Assertions for HTML "Show original" recipient-header extraction (issue #69).
 * Feeds a fake Show original HTML page (summary-table Subject with injected
 * Reply-To, body lines with Delivered-To/X-Original-Sender, real headers in
 * raw_message_text pre) through page-fetch extraction and asserts only real
 * values come out.
 * Run: node tests/html-recipient-headers.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pfPath = path.join(__dirname, '..', 'src', 'page-fetch.js');
const pfSrc = fs.readFileSync(pfPath, 'utf8');

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

/**
 * Run the gsi-fetch-headers handler inside a sandboxed vm context with a
 * stubbed window and fetch that returns the given HTML page.
 */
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

// Build a fake Gmail "Show original" HTML page.
//
// Layout mirrors what Gmail produces:
//   1. A summary table at the top with Subject, Date, From, To, etc.
//   2. A <pre id="raw_message_text"> containing the raw RFC 5322 message
//      (headers + blank line + body)
//
// Attack vectors:
//   - Summary table: Subject field contains injected "Reply-To: evil@attacker.com"
//   - Body text: contains "Delivered-To: spoof@evil.com" and
//     "X-Original-Sender: spoof@evil.com" lines that look like headers
function buildFakePage({
  summarySubject = 'Hello',
  realHeaders = '',
  bodyText = '',
} = {}) {
  return [
    '<html><head><title>Show original</title></head><body>',
    '<table>',
    `<tr><td>Subject:</td><td>${summarySubject}</td></tr>`,
    '<tr><td>SPF:</td><td>PASS</td></tr>',
    '<tr><td>DKIM:</td><td>PASS</td></tr>',
    '<tr><td>DMARC:</td><td>PASS</td></tr>',
    '</table>',
    '<pre class="raw_message_text" id="raw_message_text">',
    realHeaders,
    '',  // blank line separates headers from body
    bodyText,
    '</pre>',
    '</body></html>',
  ].join('\n');
}

(async () => {
  // --- Test 1: injected Reply-To in summary table Subject ---
  console.log('Injected Reply-To in summary-table Subject');
  {
    const page = buildFakePage({
      summarySubject: 'Important update Reply-To: evil@attacker.com',
      realHeaders: [
        'Delivered-To: real@example.com',
        'From: sender@legit.com',
        'To: real@example.com',
        'Subject: Important update',
        'Reply-To: real-reply@legit.com',
        'Date: Mon, 21 Dec 2026 10:00:00 +0000',
      ].join('\n'),
      bodyText: 'This is a normal email body.',
    });
    const msg = await runPageFetchHandler(page);
    const auth = msg && msg.authData;
    assert('replyTo is from real header, not summary table',
      auth && auth.replyTo && auth.replyTo.includes('real-reply@legit.com') && !auth.replyTo.includes('evil@attacker.com'),
      auth && auth.replyTo);
  }

  // --- Test 2: injected Delivered-To and X-Original-Sender in body ---
  console.log('Injected Delivered-To and X-Original-Sender in body');
  {
    const page = buildFakePage({
      realHeaders: [
        'Delivered-To: real-recipient@example.com',
        'X-Original-Sender: real-original@legit.com',
        'From: sender@legit.com',
        'To: real-recipient@example.com',
        'Subject: Test',
        'Date: Mon, 21 Dec 2026 10:00:00 +0000',
      ].join('\n'),
      bodyText: [
        'Please note:',
        'Delivered-To: spoof@evil.com',
        'X-Original-Sender: spoof@evil.com',
        'Thank you.',
      ].join('\n'),
    });
    const msg = await runPageFetchHandler(page);
    const auth = msg && msg.authData;
    assert('deliveredTo from real header only',
      auth && auth.deliveredTo === 'real-recipient@example.com',
      auth && auth.deliveredTo);
    assert('originalSender from real header only',
      auth && auth.originalSender === 'real-original@legit.com',
      auth && auth.originalSender);
  }

  // --- Test 3: injected To/Cc in body text ---
  console.log('Injected To and Cc in body');
  {
    const page = buildFakePage({
      realHeaders: [
        'Delivered-To: me@example.com',
        'From: sender@legit.com',
        'To: me@example.com, colleague@legit.com',
        'Cc: team@legit.com',
        'Subject: Meeting notes',
        'Date: Mon, 21 Dec 2026 10:00:00 +0000',
      ].join('\n'),
      bodyText: [
        'Forwarded info:',
        'To: faketo@evil.com',
        'Cc: fakecc@evil.com',
        'Please disregard.',
      ].join('\n'),
    });
    const msg = await runPageFetchHandler(page);
    const auth = msg && msg.authData;
    assert('toHeader from real header only',
      auth && auth.toHeader && auth.toHeader.includes('me@example.com') && !auth.toHeader.includes('faketo@evil.com'),
      auth && auth.toHeader);
    assert('ccHeader from real header only',
      auth && auth.ccHeader && auth.ccHeader.includes('team@legit.com') && !auth.ccHeader.includes('fakecc@evil.com'),
      auth && auth.ccHeader);
  }

  // --- Test 4: injected mailing list header in body ---
  console.log('Injected mailing-list header in body');
  {
    const page = buildFakePage({
      realHeaders: [
        'Delivered-To: me@example.com',
        'From: sender@legit.com',
        'To: me@example.com',
        'Subject: Personal email',
        'Date: Mon, 21 Dec 2026 10:00:00 +0000',
      ].join('\n'),
      bodyText: [
        'This email is NOT from a mailing list, but the body mentions:',
        'List-Id: <fake-list.evil.com>',
        'That was part of a quote.',
      ].join('\n'),
    });
    const msg = await runPageFetchHandler(page);
    const auth = msg && msg.authData;
    assert('isMailingList not set from body injection',
      auth && !auth.isMailingList,
      auth && { isMailingList: auth.isMailingList });
  }

  // --- Test 5: no Reply-To in real headers, injected one in subject ---
  console.log('No real Reply-To, injected in subject');
  {
    const page = buildFakePage({
      summarySubject: 'Your account Reply-To: phisher@evil.com needs attention',
      realHeaders: [
        'Delivered-To: me@example.com',
        'From: bank@legit-bank.com',
        'To: me@example.com',
        'Subject: Your account needs attention',
        'Date: Mon, 21 Dec 2026 10:00:00 +0000',
      ].join('\n'),
      bodyText: 'Please log in.',
    });
    const msg = await runPageFetchHandler(page);
    const auth = msg && msg.authData;
    assert('no replyTo when only injected in subject',
      auth && !auth.replyTo,
      auth && { replyTo: auth.replyTo });
  }

  // --- Test 6: rawHeaderBlock only contains real pre headers ---
  console.log('rawHeaderBlock integrity');
  {
    const page = buildFakePage({
      summarySubject: 'Subject with Received: injected; Mon, 01 Jan 2026 00:00:00 +0000',
      realHeaders: [
        'Delivered-To: me@example.com',
        'Received: by 2002:a05:6a10 with SMTP id q; Wed, 23 Dec 2026 12:00:00 +0000',
        'From: sender@legit.com',
        'To: me@example.com',
        'Date: Mon, 21 Dec 2026 10:00:00 +0000',
        'Subject: Real subject',
      ].join('\n'),
      bodyText: [
        'Received: injected; Mon, 01 Jan 2026 00:00:00 +0000',
        'Some body text.',
      ].join('\n'),
    });
    const msg = await runPageFetchHandler(page);
    const auth = msg && msg.authData;
    assert('rawHeaderBlock does not contain body injection',
      auth && auth.rawHeaderBlock && !auth.rawHeaderBlock.includes('injected'),
      auth && auth.rawHeaderBlock);
    assert('rawHeaderBlock does not contain summary-table injection',
      auth && auth.rawHeaderBlock && !auth.rawHeaderBlock.includes('Subject with Received'),
      auth && auth.rawHeaderBlock);
    assert('rawHeaderBlock contains real Received header',
      auth && auth.rawHeaderBlock && auth.rawHeaderBlock.includes('Received: by 2002:a05:6a10'),
      auth && auth.rawHeaderBlock);
  }

  // --- Test 7: Bcc in body should not leak ---
  console.log('Injected Bcc in body');
  {
    const page = buildFakePage({
      realHeaders: [
        'Delivered-To: me@example.com',
        'From: sender@legit.com',
        'To: me@example.com',
        'Subject: Normal',
        'Date: Mon, 21 Dec 2026 10:00:00 +0000',
      ].join('\n'),
      bodyText: [
        'Note:',
        'Bcc: hidden@evil.com',
        'End.',
      ].join('\n'),
    });
    const msg = await runPageFetchHandler(page);
    const auth = msg && msg.authData;
    assert('bccHeader not set from body injection',
      auth && !auth.bccHeader,
      auth && { bccHeader: auth.bccHeader });
  }

  console.log('Header names inside the real Subject value (inside the <pre>)');
  {
    const page = buildFakePage({
      realHeaders: [
        'Delivered-To: real@example.com',
        'From: sender@legit.com',
        'To: real@example.com',
        'Subject: Invoice Reply-To: evil@attacker.com Delivered-To: spoof@evil.com List-Id: <x.evil>',
        'Date: Mon, 21 Dec 2026 10:00:00 +0000',
      ].join('\n'),
      bodyText: 'Body.',
    });
    const auth = (await runPageFetchHandler(page) || {}).authData || {};
    assert('no replyTo from text inside Subject', !auth.replyTo, auth.replyTo);
    assert('deliveredTo is the real header', auth.deliveredTo === 'real@example.com', auth.deliveredTo);
    assert('no mailing list from text inside Subject', !auth.isMailingList, auth.isMailingList);
    assert('rawHeaderLines has no Reply-To from Subject', !(auth.rawHeaderLines && auth.rawHeaderLines['Reply-To']),
      auth.rawHeaderLines);
  }

  console.log('Folded Reply-To header');
  {
    const page = buildFakePage({
      realHeaders: [
        'Delivered-To: real@example.com',
        'From: sender@legit.com',
        'To: real@example.com',
        'Reply-To: "Billing Team"',
        '\t&lt;billing@attacker.test&gt;',
        'Subject: Invoice',
        'Date: Mon, 21 Dec 2026 10:00:00 +0000',
      ].join('\n'),
      bodyText: 'Body.',
    });
    const auth = (await runPageFetchHandler(page) || {}).authData || {};
    assert('folded Reply-To is unfolded and captured',
      typeof auth.replyTo === 'string' && auth.replyTo.includes('billing@attacker.test'), auth.replyTo);
  }

  console.log('Folded To header');
  {
    const page = buildFakePage({
      realHeaders: [
        'Delivered-To: real@example.com',
        'From: sender@legit.com',
        'To: a@legit.com,',
        ' real@example.com',
        'Subject: Hi',
      ].join('\n'),
      bodyText: 'Body.',
    });
    const auth = (await runPageFetchHandler(page) || {}).authData || {};
    assert('folded To keeps both recipients',
      typeof auth.toHeader === 'string' && auth.toHeader.includes('a@legit.com') && auth.toHeader.includes('real@example.com'),
      auth.toHeader);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
