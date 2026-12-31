/**
 * threadRawMessage(id, result) in src/content.js (issue #79): the only bridge
 * from a fetchEmailHeaders() result to a buildThreadParticipants() raw record.
 * Extracts it and its helpers from src/content.js at runtime.
 * Covers: an undated record is kept (date ''), sentByMe from
 * isSentByMeHeaders(), parsed auth on inbound mail, the HTML path
 * (authData.fromHeader / rawHeaderBlock), and null for errors or an
 * unreadable From.
 * Run: node tests/thread-raw-message.js
 */
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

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

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

const NAMES = [
  'threadRawMessage', 'rawHeaderBlockOf', 'isSentByMeHeaders', 'parseRecipientHeaders', 'parseAddressList',
  'analyzeTimestamps', 'parseHeaderDate', 'timestampDelayThresholdHours', 'getTimestampHeaders',
  'extractRawHeaderLines', 'resolveAuthResults', 'parseAuthResults', 'headerValues', 'topmostHeaderValue',
];
let threadRawMessage;
try {
  // eval is safe here: input is this repo's own committed source.
  threadRawMessage = new Function(NAMES.map(n => extractFunction(src, n)).join('\n') + '\nreturn threadRawMessage;')();
} catch (err) {
  console.log(`  FAIL: load functions — ${err.message}`);
  console.log('\n0 passed, 1 failed');
  process.exit(1);
}

const SENT = [
  'From: Me <me@acme.com>',
  'To: bob@globex.com',
  'Date: Mon, 28 Dec 2026 13:00:00 +0000',
  'Subject: hi',
].join('\r\n');
const INBOUND = [
  'Delivered-To: me@acme.com',
  'Received: by 2002:a05:6a10 with SMTP id x; Mon, 28 Dec 2026 13:00:05 -0800',
  'Authentication-Results: mx.google.com;',
  '       spf=pass smtp.mailfrom=globex.com;',
  '       dkim=pass header.i=@globex.com;',
  '       dmarc=pass (p=REJECT) header.from=globex.com',
  'From: Bob <Bob@Globex.com>',
  'To: me@acme.com',
  'Date: Mon, 28 Dec 2026 13:00:00 +0000',
].join('\r\n');

console.log('threadRawMessage');

const undated = threadRawMessage('u1', { headers: 'From: Bob <bob@globex.com>\r\nTo: me@acme.com\r\nSubject: x' });
assert('(a) From with no Date → record kept, not null', undated !== null, undated);
assert('(a) undated record has date \'\'', undated && undated.date === '', undated);
assert('(a) undated record keeps the sender address', undated && undated.fromEmail === 'bob@globex.com', undated);

const sent = threadRawMessage('s1', { headers: SENT });
assert('(b) sent-message header block → sentByMe === true', sent && sent.sentByMe === true, sent);
assert('(b) sent message has the parsed Date', sent && sent.date !== '' &&
  new Date(sent.date).getTime() === Date.UTC(2026, 11, 28, 13, 0, 0), sent);
assert('(b) sent message has no auth results', sent && sent.authResults === null, sent);
assert('(b) id is passed through', sent && sent.id === 's1', sent);

const inbound = threadRawMessage('i1', { headers: INBOUND });
assert('(c) inbound block with Authentication-Results → sentByMe === false', inbound && inbound.sentByMe === false, inbound);
assert('(c) inbound auth results are parsed', inbound && inbound.authResults &&
  inbound.authResults.spf === 'pass' && inbound.authResults.dkim === 'pass' && inbound.authResults.dmarc === 'pass', inbound);
assert('(c) From address is lowercased', inbound && inbound.fromEmail === 'bob@globex.com', inbound);

const html = threadRawMessage('h1', { authData: { fromHeader: 'Bob <bob@globex.com>', rawHeaderBlock: INBOUND } });
assert('(d) HTML path reads authData.fromHeader', html && html.fromEmail === 'bob@globex.com', html);
assert('(d) HTML path reads auth and Date from rawHeaderBlock', html && html.authResults && html.authResults.dmarc === 'pass' && html.date !== '', html);
assert('(d) HTML path sentByMe comes from rawHeaderBlock', html && html.sentByMe === false, html);
const htmlNoBlock = threadRawMessage('h2', { authData: { fromHeader: 'me@acme.com' } });
assert('(d) HTML path without rawHeaderBlock → not sentByMe (fail closed)', htmlNoBlock && htmlNoBlock.sentByMe === false, htmlNoBlock);

assert('(e) error result → null', threadRawMessage('e1', { error: 'timeout' }) === null);
assert('(e) null result → null', threadRawMessage('e2', null) === null);
assert('(e) unreadable From → null', threadRawMessage('e3', { headers: 'From: not an address\r\nDate: Mon, 28 Dec 2026 13:00:00 +0000' }) === null);
assert('(e) no From at all → null', threadRawMessage('e4', { headers: 'Date: Mon, 28 Dec 2026 13:00:00 +0000' }) === null);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
