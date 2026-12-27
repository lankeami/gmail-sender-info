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
const names = ['extractRawHeaderLines', 'parseHeaderDate', 'getTimestampHeaders', 'timestampDelayThresholdHours', 'analyzeTimestamps', 'detectTimestampAnomaly', 'formatDelay'];
const fns = new Function(names.map(n => extractFunction(src, n)).join('\n') + `\nreturn { ${names.join(', ')} };`)();
const { getTimestampHeaders, detectTimestampAnomaly, parseHeaderDate, formatDelay } = fns;
const pfSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'page-fetch.js'), 'utf8');
const extractRawHeaderBlock = new Function(extractFunction(pfSrc, 'extractRawHeaderBlock') + '\nreturn extractRawHeaderBlock;')();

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
  assert('raw path: date values', h.dates.length === 1 && h.dates[0] === 'Mon, 21 Dec 2026 10:00:00 +0000', h);
  assert('raw path: topmost Received first', h.received.length === 2 && h.received[0].endsWith('Wed, 23 Dec 2026 12:00:00 +0000'), h);
  const html = getTimestampHeaders({ authData: { rawHeaderBlock: 'received: a;\n  Y\nDATE: X' } });
  assert('HTML path: parses rawHeaderBlock case-insensitively, unfolds', html.dates[0] === 'X' && html.received[0] === 'a; Y', html);
  const none = getTimestampHeaders({ authData: {} });
  assert('HTML path without block: empty', none.dates.length === 0 && none.received.length === 0, none);
}

console.log('detectTimestampAnomaly');
{
  const date = 'Mon, 21 Dec 2026 10:00:00 +0000';
  const late = detectTimestampAnomaly(date, ['by mx.google.com with SMTP id abc; Wed, 23 Dec 2026 12:00:00 +0000']);
  assert('50h delay flagged', late && late.delayHours === 50, late);
  assert('returns sent/received times', late && late.sentTime.toISOString() === '2026-12-21T10:00:00.000Z' && late.receivedTime.toISOString() === '2026-12-23T12:00:00.000Z');

  assert('23h delay not flagged', detectTimestampAnomaly(date, ['x; Tue, 22 Dec 2026 09:00:00 +0000']) === null);
  const justOver = detectTimestampAnomaly(date, ['x; Tue, 22 Dec 2026 10:10:00 +0000']);
  assert('24h10m flagged and reported as 25h (rounded up, never "24h")', justOver && justOver.delayHours === 25, justOver);
  assert('exactly 24h not flagged', detectTimestampAnomaly(date, ['x; Tue, 22 Dec 2026 10:00:00 +0000']) === null);
  assert('negative delay (clock skew) not flagged', detectTimestampAnomaly(date, ['x; Sat, 19 Dec 2026 10:00:00 +0000']) === null);
  assert('uses last ";" in Received', detectTimestampAnomaly(date, ['from a (b; c) by d; Wed, 23 Dec 2026 12:00:00 +0000'])?.delayHours === 50);
  assert('timezone-aware comparison', detectTimestampAnomaly('Mon, 21 Dec 2026 10:00:00 -0800', ['x; Tue, 22 Dec 2026 17:00:00 +0000']) === null);
  assert('topmost Received is used', detectTimestampAnomaly(date, ['x; Mon, 21 Dec 2026 10:05:00 +0000', 'y; Wed, 23 Dec 2026 12:00:00 +0000']) === null);
  assert('missing Date → null', detectTimestampAnomaly(null, ['x; Wed, 23 Dec 2026 12:00:00 +0000']) === null);
  assert('empty Date list → null', detectTimestampAnomaly([], ['x; Wed, 23 Dec 2026 12:00:00 +0000']) === null);
  assert('duplicate Date: prepended recent Date cannot mask old one',
    detectTimestampAnomaly(['Wed, 23 Dec 2026 11:00:00 +0000', date], ['x; Wed, 23 Dec 2026 12:00:00 +0000'])?.delayHours === 50);
  assert('duplicate Date: garbage extra Date ignored',
    detectTimestampAnomaly(['garbage', date], ['x; Wed, 23 Dec 2026 12:00:00 +0000'])?.delayHours === 50);
  assert('no Received → null', detectTimestampAnomaly(date, []) === null);
  assert('Received without date → null', detectTimestampAnomaly(date, ['from a by b']) === null);
  assert('unparseable Date → null', detectTimestampAnomaly('garbage', ['x; Wed, 23 Dec 2026 12:00:00 +0000']) === null);

  const h = getTimestampHeaders({ headers: rawHeaders(date, ['Wed, 23 Dec 2026 12:00:00 +0000']) });
  assert('end-to-end from raw headers', detectTimestampAnomaly(h.dates, h.received)?.delayHours === 50);
}

console.log('extractRawHeaderBlock (HTML Show original)');
{
  const page = [
    '<html><body><table>',
    // Attacker-controlled Subject in the summary table, double-encoded newline
    '<tr><td>Subject:</td><td>hi&amp;#10;Received: x; Mon, 21 Dec 2026 10:01:00 +0000</td></tr>',
    '</table>',
    '<pre class="raw_message_text" id="raw_message_text">Delivered-To: me@example.com',
    'Received: by 2002:a05:6a10 with SMTP id q;',
    '        Wed, 23 Dec 2026 12:00:00 +0000',
    'Subject: =?UTF-8?Q?a=26b?= &amp;#10;Date: Wed, 23 Dec 2026 11:59:00 +0000',
    'Date: Mon, 21 Dec 2026 10:00:00 +0000',
    'From: &lt;a@example.com&gt;',
    '',
    'Body text',
    'Received: y; Mon, 21 Dec 2026 10:02:00 +0000',
    'Date: Mon, 21 Dec 2026 10:03:00 +0000',
    '</pre></body></html>',
  ].join('\n');
  const block = extractRawHeaderBlock(page);
  assert('reads only the raw-message <pre> header block', block && block.startsWith('Delivered-To:') && !block.includes('Body text'), block);
  assert('decodes entities once (&amp;#10; stays literal)', block.includes('&#10;Date:') && block.includes('From: <a@example.com>'), block);
  const ts = getTimestampHeaders({ authData: { rawHeaderBlock: block } });
  assert('summary-table/body injection ignored', ts.received.length === 1 && ts.dates.length === 1, ts);
  assert('end-to-end from HTML page flags 50h', detectTimestampAnomaly(ts.dates, ts.received)?.delayHours === 50);
  assert('no <pre> → null', extractRawHeaderBlock('<html>Received: x; Mon</html>') === null);
  const fallback = extractRawHeaderBlock('<pre>short</pre><pre>Received: a; b\nDate: c\n\nbody</pre>');
  assert('falls back to longest <pre>', fallback === 'Received: a; b\nDate: c', fallback);
}

console.log('formatDelay');
assert('hours under 48', formatDelay(30) === '30h', formatDelay(30));
assert('47h stays hours', formatDelay(47) === '47h', formatDelay(47));
assert('48h switches to days', formatDelay(48) === '2d', formatDelay(48));
assert('days at 48+', formatDelay(50) === '2d', formatDelay(50));
assert('rounds days', formatDelay(24 * 9 + 13) === '10d', formatDelay(24 * 9 + 13));

console.log('extractRawHeaderBlock decoder and line endings');
{
  assert('hex, uppercase hex, out-of-range, unknown and uppercase named entities',
    extractRawHeaderBlock('<pre>X: &#x26;&#X3c;&#x110000;&foo;&AMP;</pre>') === 'X: &<&#x110000;&foo;&',
    extractRawHeaderBlock('<pre>X: &#x26;&#X3c;&#x110000;&foo;&AMP;</pre>'));
  const crlf = extractRawHeaderBlock('<pre>\n  Received: a; b\r\nDate: c\r\n\r\nbody</pre>');
  assert('CRLF blank line ends the block; leading whitespace stripped', crlf === 'Received: a; b\r\nDate: c', crlf);
  const headersOnly = extractRawHeaderBlock('<pre>Received: a; b\nDate: c</pre>');
  assert('no blank line: whole pre is the header block', headersOnly === 'Received: a; b\nDate: c', headersOnly);
}

// Drive the real gsi-fetch-headers handler in page-fetch.js (MAIN world) with a
// stubbed window and fetch, and check it attaches rawHeaderBlock on the HTML path.
async function runPageFetchHandler(html) {
  const vm = require('vm');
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
    await listener({ source: win, data: { type: 'gsi-fetch-headers', messageId: 'abc', requestId: 7 } });
  }
  return posted.find(m => m.type === 'gsi-headers-result' && m.requestId === 7);
}

(async () => {
  console.log('page-fetch gsi-fetch-headers handler (HTML path)');
  const page = '<html><table><tr><td>SPF:</td><td>PASS</td></tr></table>'
    + '<pre id="raw_message_text">Received: by mx.google.com; Wed, 23 Dec 2026 12:00:00 +0000\n'
    + 'Date: Mon, 21 Dec 2026 10:00:00 +0000\n\nbody</pre></html>';
  const msg = await runPageFetchHandler(page);
  const block = msg && msg.authData && msg.authData.rawHeaderBlock;
  assert('handler posts authData.rawHeaderBlock from the raw-message <pre>',
    block === 'Received: by mx.google.com; Wed, 23 Dec 2026 12:00:00 +0000\nDate: Mon, 21 Dec 2026 10:00:00 +0000', msg);
  const ts = getTimestampHeaders({ authData: msg && msg.authData });
  assert('posted block feeds detection end to end (50h)', detectTimestampAnomaly(ts.dates, ts.received)?.delayHours === 50);

  const noPre = await runPageFetchHandler('<html><td>SPF:</td><td>PASS</td></html>');
  // Page text (the SPF: PASS row) is never read, so with no <pre> there is no
  // header data at all and the handler replies with an error (Use Caution).
  assert('no <pre>: no rawHeaderBlock attached',
    !!noPre && !(noPre.authData && 'rawHeaderBlock' in noPre.authData) && (noPre.error === 'no auth data in HTML' || !!noPre.authData), noPre);

  console.log('shared timestamp analysis (pill + Debug use one path)');
  {
    const hasFn = (n) => src.indexOf(`function ${n}(`) !== -1;
    assert('timestampDelayThresholdHours is a single function', hasFn('timestampDelayThresholdHours'));
    assert('analyzeTimestamps is a single function', hasFn('analyzeTimestamps'));
    if (hasFn('timestampDelayThresholdHours') && hasFn('analyzeTimestamps')) {
      const shared = new Function(
        ['timestampDelayThresholdHours', 'analyzeTimestamps', 'parseHeaderDate']
          .map(n => extractFunction(src, n)).join('\n') + '\nreturn { timestampDelayThresholdHours, analyzeTimestamps };'
      )();
      const a = shared.analyzeTimestamps(
        ['Mon, 21 Dec 2026 10:00:00 +0000', 'Sun, 20 Dec 2026 10:00:00 +0000'],
        ['x; Wed, 23 Dec 2026 12:00:00 +0000']
      );
      assert('threshold is 24h', shared.timestampDelayThresholdHours() === 24);
      assert('reports the oldest Date used, even when not flagged',
        a.sentTime && a.sentTime.toISOString() === '2026-12-20T10:00:00.000Z', a);
      assert('reports the last-hop receive time',
        a.receivedTime && a.receivedTime.toISOString() === '2026-12-23T12:00:00.000Z', a);
      assert('flags a 74h delay (Dec 20 10:00 to Dec 23 12:00)', a.flagged === true && a.delayHours === 74, a);
      const quiet = shared.analyzeTimestamps(['Mon, 21 Dec 2026 10:00:00 +0000'], ['x; Mon, 21 Dec 2026 10:05:00 +0000']);
      assert('no anomaly: flagged=false, times still reported',
        quiet.flagged === false && !!quiet.sentTime && !!quiet.receivedTime, quiet);
    }
    assert('no hardcoded "more than 24 hours" copy in content.js', src.indexOf('more than 24 hours') === -1);
    assert('no hardcoded "Delayed >24h" label in content.js', src.indexOf('Delayed >24h') === -1);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
