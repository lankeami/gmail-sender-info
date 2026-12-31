/**
 * isSentByMeHeaders(result) in src/content.js (issue #79). A message from your
 * own address adds no auth verdict only when its raw header block was read and
 * shows it was sent, not received: no Authentication-Results header and no
 * Delivered-To header (Gmail stamps both on every inbound message). Anything
 * else — fetch error, no header block, or an inbound-looking block — is not
 * "sent by me", so a missing auth result still counts as caution (fail closed).
 * Run: node tests/sent-by-me.js
 */
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  if (start === -1) return null;
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  return null;
}

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

const fnSrc = extractFunction(src, 'isSentByMeHeaders');
assert('isSentByMeHeaders is defined in src/content.js', !!fnSrc);
if (fnSrc) {
  const isSentByMe = new Function(`${extractFunction(src, 'rawHeaderBlockOf')}\n${fnSrc}\nreturn isSentByMeHeaders;`)();
  const SENT = 'From: Me <me@acme.com>\r\nTo: bob@globex.com\r\nDate: Mon, 28 Dec 2026 13:00:00 +0000\r\nReceived: by 2002:a05:6a10 with SMTP id x;\r\n Mon, 28 Dec 2026 13:00:01 -0800\r\nSubject: hi\r\n';
  const INBOUND = 'Delivered-To: me@acme.com\r\nReceived: from mx\r\nAuthentication-Results: mx.google.com;\r\n spf=pass smtp.mailfrom=acme.com\r\nFrom: Me <me@acme.com>\r\n';
  const SPOOF_NO_AR = 'Delivered-To: me@acme.com\r\nFrom: Me <me@acme.com>\r\nDate: Mon, 28 Dec 2026 13:00:00 +0000\r\n';

  assert('raw headers of a sent message → true', isSentByMe({ headers: SENT }) === true);
  assert('raw headers with Authentication-Results → false', isSentByMe({ headers: INBOUND }) === false);
  assert('raw headers with Delivered-To but no Authentication-Results → false', isSentByMe({ headers: SPOOF_NO_AR }) === false);
  assert('lowercase authentication-results header name still counts → false',
    isSentByMe({ headers: 'From: me@acme.com\r\nX: y\r\nauthentication-results: mx.google.com;\r\n dkim=pass\r\n' }) === false);
  assert('HTML path: rawHeaderBlock of a sent message → true', isSentByMe({ authData: { rawHeaderBlock: SENT } }) === true);
  assert('HTML path: no rawHeaderBlock → false (unknown, fail closed)', isSentByMe({ authData: { fromHeader: 'me@acme.com' } }) === false);
  assert('fetch error → false', isSentByMe({ error: 'timeout' }) === false);
  assert('null → false', isSentByMe(null) === false);
  assert('empty header text → false', isSentByMe({ headers: '' }) === false);
  assert('Authentication-Results line in the body (after the blank line) is ignored → true',
    isSentByMe({ headers: SENT + '\r\nAuthentication-Results: mx.google.com; spf=pass\r\nDelivered-To: me@acme.com\r\n' }) === true);
  assert('Authentication-Results folded under another header is part of that header → true',
    isSentByMe({ headers: 'From: me@acme.com\r\nX-Foo: a\r\n Authentication-Results: x\r\n\tDelivered-To: y\r\nDate: Mon, 28 Dec 2026 13:00:00 +0000\r\n' }) === true);
  const lf = (t) => t.replace(/\r\n/g, '\n');
  assert('LF-only sent header block → true', isSentByMe({ headers: lf(SENT) }) === true);
  assert('LF-only inbound header block → false', isSentByMe({ headers: lf(INBOUND) }) === false);
  assert('LF-only: Authentication-Results in the body is ignored → true',
    isSentByMe({ headers: lf(SENT) + '\nAuthentication-Results: mx.google.com\n' }) === true);
  assert('LF-only: folded continuation is not a header → true',
    isSentByMe({ headers: 'From: me@acme.com\nX-Foo: a\n Authentication-Results: x\n' }) === true);
  assert('"Authentication-Results" only inside another header value does not count as the header',
    isSentByMe({ headers: 'From: me@acme.com\r\nSubject: Authentication-Results: fake\r\n' }) === true);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
