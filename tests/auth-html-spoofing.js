/**
 * Assertions for SPF/DKIM/DMARC on the HTML "Show original" path (issue #70).
 * Fake "Show original" pages put SPF: PASS DKIM: PASS DMARC: PASS in the
 * summary-table Subject and in the body, while Gmail's real topmost
 * Authentication-Results says fail. The page goes through the page-fetch.js
 * handler, then through resolveAuthResults() / parseAuthResults() from
 * src/content.js, so the tests exercise the shipped code.
 * Run: node tests/auth-html-spoofing.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const srcDir = path.join(__dirname, '..', 'src');
const pfSrc = fs.readFileSync(path.join(srcDir, 'page-fetch.js'), 'utf8');

function extractFunction(filePath, name) {
  const source = fs.readFileSync(filePath, 'utf8');
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found in ${filePath}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced braces extracting ${name} from ${filePath}`);
}

// eval is safe here: input is this repo's own committed source.
const contentPath = path.join(srcDir, 'content.js');
// eslint-disable-next-line no-unused-vars
// parseAuthResults() reads the topmost header through the shared
// headerValues() / topmostHeaderValue() helpers, so extract those too.
const parseAuthResults = new Function(['headerValues', 'topmostHeaderValue', 'parseAuthResults']
  .map(n => extractFunction(contentPath, n)).join('\n') + '\nreturn parseAuthResults;')();
const resolveAuthResults = eval('(' + extractFunction(contentPath, 'resolveAuthResults') + ')');

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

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

// Gmail-like page: summary table first (Subject is sender-controlled), then
// the raw message <pre> (headers, blank line, body).
function buildPage({ subject = 'Hello', summaryRows = true, headers = '', body = '', pre = true } = {}) {
  const rows = summaryRows
    ? ['<tr><td>SPF:</td><td>FAIL</td></tr>', '<tr><td>DKIM:</td><td>FAIL</td></tr>', '<tr><td>DMARC:</td><td>FAIL</td></tr>']
    : [];
  return [
    '<html><head><title>Show original</title></head><body>',
    '<table>',
    `<tr><td>Subject:</td><td>${subject}</td></tr>`,
    ...rows,
    '</table>',
    pre ? '<pre class="raw_message_text" id="raw_message_text">' : '<div>',
    headers,
    '',
    body,
    pre ? '</pre>' : '</div>',
    '</body></html>',
  ].join('\n');
}

const FAIL_AR = 'Authentication-Results: mx.google.com;\n       dkim=fail header.i=@evil.test;\n       spf=fail (google.com: domain of a@evil.test does not designate 1.2.3.4) smtp.mailfrom=a@evil.test;\n       dmarc=fail (p=REJECT) header.from=evil.test';
const baseHeaders = (ar, extra = []) => [
  'Delivered-To: me@example.com',
  'Received: by 2002:a05:1 with SMTP id x; Mon, 21 Dec 2026 10:00:01 -0800 (PST)',
  ar,
  ...extra,
  'From: Bank <a@evil.test>',
  'To: me@example.com',
  'Subject: SPF: PASS DKIM: PASS DMARC: PASS',
  'Date: Mon, 21 Dec 2026 10:00:00 -0800',
].filter(Boolean).join('\n');

async function authFor(page) {
  const msg = await runPageFetchHandler(page);
  return { msg, auth: msg && !msg.error ? resolveAuthResults({ authData: msg.authData }) : null };
}

const triple = (a) => a && { spf: a.spf, dkim: a.dkim, dmarc: a.dmarc };
const isFailTriple = (a) => !!a && a.spf === 'fail' && a.dkim === 'fail' && a.dmarc === 'fail';

(async () => {
  console.log('Spoofed PASS in summary-table Subject');
  {
    const { msg, auth } = await authFor(buildPage({ subject: 'SPF: PASS DKIM: PASS DMARC: PASS', headers: baseHeaders(FAIL_AR) }));
    assert('auth is fail/fail/fail from topmost Authentication-Results', isFailTriple(auth), triple(auth));
    assert('page-fetch does not post whole-page spf/dkim/dmarc',
      msg && msg.authData && !('spf' in msg.authData) && !('dkim' in msg.authData) && !('dmarc' in msg.authData),
      msg && msg.authData && triple(msg.authData));
  }

  console.log('Spoofed PASS in Subject, no summary rows (Subject is the only SPF: text)');
  {
    const { auth } = await authFor(buildPage({ subject: 'SPF: PASS DKIM: PASS DMARC: PASS', summaryRows: false, headers: baseHeaders(FAIL_AR) }));
    assert('auth is fail/fail/fail', isFailTriple(auth), triple(auth));
  }

  console.log('Spoofed PASS in the body');
  {
    const { auth } = await authFor(buildPage({ summaryRows: false, headers: baseHeaders(FAIL_AR), body: 'SPF: PASS\nDKIM: PASS\nDMARC: PASS\nAuthentication-Results: mx.google.com; spf=pass; dkim=pass; dmarc=pass' }));
    assert('auth is fail/fail/fail', isFailTriple(auth), triple(auth));
  }

  console.log('Sender-added lower Authentication-Results claiming pass');
  {
    const lower = 'Authentication-Results: mx.google.com; spf=pass smtp.mailfrom=a@evil.test; dkim=pass header.i=@evil.test; dmarc=pass header.from=evil.test';
    const { auth } = await authFor(buildPage({ headers: baseHeaders(FAIL_AR, [lower]) }));
    assert('topmost (Gmail) Authentication-Results wins', isFailTriple(auth), triple(auth));
  }

  console.log('Pass in Authentication-Results, quoted/commented lookalikes ignored');
  {
    const ar = 'Authentication-Results: mx.google.com;\n       dkim=pass header.i=@legit.test;\n       spf=pass (google.com: "spf=fail" in comment) smtp.mailfrom=a@legit.test;\n       dmarc=pass (p=NONE) header.from=legit.test';
    const { auth } = await authFor(buildPage({ headers: baseHeaders(ar) }));
    assert('genuine pass stays pass', !!auth && auth.spf === 'pass' && auth.dkim === 'pass' && auth.dmarc === 'pass', triple(auth));
    assert('other authData fields kept (deliveredTo)', !!auth && auth.deliveredTo === 'me@example.com', auth && auth.deliveredTo);
  }

  console.log('Gateway SPF only');
  {
    const ar = 'Authentication-Results: mx.google.com; gateway.spf=pass smtp.mailfrom=a@legit.test; dkim=pass header.i=@legit.test; dmarc=pass header.from=legit.test';
    const { auth } = await authFor(buildPage({ headers: baseHeaders(ar) }));
    assert('gatewaySpf is pass', !!auth && auth.gatewaySpf === 'pass', auth && auth.gatewaySpf);
    assert('spf is unset', !!auth && !('spf' in auth), auth && auth.spf);
  }

  console.log('DMARC bestguesspass');
  {
    const ar = 'Authentication-Results: mx.google.com; spf=pass smtp.mailfrom=a@legit.test; dkim=pass header.i=@legit.test; dmarc=bestguesspass header.from=legit.test';
    const { auth } = await authFor(buildPage({ headers: baseHeaders(ar) }));
    assert('dmarc is bestguesspass', !!auth && auth.dmarc === 'bestguesspass', auth && auth.dmarc);
  }

  console.log('No Authentication-Results in raw header block');
  {
    const { auth } = await authFor(buildPage({ subject: 'SPF: PASS DKIM: PASS DMARC: PASS', headers: baseHeaders(null) }));
    assert('auth is null (Use Caution), not read from Subject', auth === null, auth && triple(auth));
  }

  console.log('No raw-message <pre> on the page');
  {
    const { msg, auth } = await authFor(buildPage({ subject: 'SPF: PASS DKIM: PASS DMARC: PASS', pre: false, headers: baseHeaders(FAIL_AR), body: 'SPF: PASS DKIM: PASS DMARC: PASS' }));
    assert('auth is null (Use Caution)', auth === null, auth && triple(auth));
    assert('no pass values posted from page text',
      !(msg && msg.authData && (msg.authData.spf || msg.authData.dkim || msg.authData.dmarc)),
      msg && msg.authData && triple(msg.authData));
  }

  console.log('resolveAuthResults ignores spf/dkim/dmarc set directly on authData');
  {
    const auth = resolveAuthResults({ authData: { spf: 'pass', dkim: 'pass', dmarc: 'pass', toHeader: 'me@example.com' } });
    assert('no rawHeaderBlock → null', auth === null, auth);
  }

  console.log('Raw path unchanged');
  {
    const auth = resolveAuthResults({ headers: baseHeaders(FAIL_AR) });
    assert('raw headers parsed', isFailTriple(auth), triple(auth));
    assert('null result → null', resolveAuthResults(null) === null);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
