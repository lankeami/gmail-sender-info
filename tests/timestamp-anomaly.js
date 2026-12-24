/**
 * Assertions for header timestamp anomaly detection (issue #21).
 * Extracts the helpers from src/content.js at runtime so the tests exercise
 * the shipped code. Run: node tests/timestamp-anomaly.js
 */

const fs = require('fs');
const path = require('path');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found`);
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

// eval is safe here: input is this repo's own committed source.
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const names = ['extractRawHeaderLines', 'parseHeaderDate', 'getTimestampHeaders', 'detectTimestampAnomaly', 'formatDelay'];
const fns = new Function(names.map(n => extractFunction(src, n)).join('\n') + `\nreturn { ${names.join(', ')} };`)();
const { getTimestampHeaders, detectTimestampAnomaly, parseHeaderDate, formatDelay } = fns;

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

const rawHeaders = (date, receivedDates) => [
  ...receivedDates.map((d, i) => `Received: by 2002:a05:6a10:${i} with SMTP id x${i};\r\n        ${d}`),
  'Return-Path: <a@example.com>',
  `Date: ${date}`,
  'From: A <a@example.com>',
  'Subject: hi',
].join('\r\n');

console.log('parseHeaderDate');
assert('RFC 5322 date with comment', parseHeaderDate('Tue, 22 Dec 2026 10:00:00 -0800 (PST)')?.toISOString() === '2026-12-22T18:00:00.000Z');
assert('invalid date → null', parseHeaderDate('not a date') === null);
assert('empty → null', parseHeaderDate('') === null && parseHeaderDate(undefined) === null);

console.log('getTimestampHeaders');
{
  const h = getTimestampHeaders({ headers: rawHeaders('Mon, 21 Dec 2026 10:00:00 +0000', ['Wed, 23 Dec 2026 12:00:00 +0000', 'Wed, 23 Dec 2026 11:59:00 +0000']) });
  assert('raw path: date value', h.date === 'Mon, 21 Dec 2026 10:00:00 +0000', h);
  assert('raw path: topmost Received first', h.received.length === 2 && h.received[0].endsWith('Wed, 23 Dec 2026 12:00:00 +0000'), h);
  const html = getTimestampHeaders({ authData: { dateHeader: 'X', receivedHeaders: ['a; Y'] } });
  assert('HTML path: uses authData fields', html.date === 'X' && html.received[0] === 'a; Y', html);
  const none = getTimestampHeaders({ authData: {} });
  assert('HTML path without fields: empty', none.date === null && none.received.length === 0, none);
}

console.log('detectTimestampAnomaly');
{
  const date = 'Mon, 21 Dec 2026 10:00:00 +0000';
  const late = detectTimestampAnomaly(date, ['by mx.google.com with SMTP id abc; Wed, 23 Dec 2026 12:00:00 +0000']);
  assert('50h delay flagged', late && late.delayHours === 50, late);
  assert('returns sent/received times', late && late.sentTime.toISOString() === '2026-12-21T10:00:00.000Z' && late.receivedTime.toISOString() === '2026-12-23T12:00:00.000Z');

  assert('23h delay not flagged', detectTimestampAnomaly(date, ['x; Tue, 22 Dec 2026 09:00:00 +0000']) === null);
  assert('exactly 24h not flagged', detectTimestampAnomaly(date, ['x; Tue, 22 Dec 2026 10:00:00 +0000']) === null);
  assert('negative delay (clock skew) not flagged', detectTimestampAnomaly(date, ['x; Sat, 19 Dec 2026 10:00:00 +0000']) === null);
  assert('uses last ";" in Received', detectTimestampAnomaly(date, ['from a (b; c) by d; Wed, 23 Dec 2026 12:00:00 +0000'])?.delayHours === 50);
  assert('timezone-aware comparison', detectTimestampAnomaly('Mon, 21 Dec 2026 10:00:00 -0800', ['x; Tue, 22 Dec 2026 17:00:00 +0000']) === null);
  assert('topmost Received is used', detectTimestampAnomaly(date, ['x; Mon, 21 Dec 2026 10:05:00 +0000', 'y; Wed, 23 Dec 2026 12:00:00 +0000']) === null);
  assert('missing Date → null', detectTimestampAnomaly(null, ['x; Wed, 23 Dec 2026 12:00:00 +0000']) === null);
  assert('no Received → null', detectTimestampAnomaly(date, []) === null);
  assert('Received without date → null', detectTimestampAnomaly(date, ['from a by b']) === null);
  assert('unparseable Date → null', detectTimestampAnomaly('garbage', ['x; Wed, 23 Dec 2026 12:00:00 +0000']) === null);

  const h = getTimestampHeaders({ headers: rawHeaders(date, ['Wed, 23 Dec 2026 12:00:00 +0000']) });
  assert('end-to-end from raw headers', detectTimestampAnomaly(h.date, h.received)?.delayHours === 50);
}

console.log('formatDelay');
assert('hours under 48', formatDelay(30) === '30h', formatDelay(30));
assert('days at 48+', formatDelay(50) === '2d', formatDelay(50));
assert('rounds days', formatDelay(24 * 9 + 13) === '10d', formatDelay(24 * 9 + 13));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
