/**
 * Assertions for fetchThreadParticipants(threadPermId) in src/page-fetch.js (issue #79).
 *
 * Contract:
 *   - exactly one same-origin GET to
 *     https://mail.google.com/mail/u/<acct>/?view=pt&search=all&permthid=<encoded id>[&ik=<ik>]
 *   - the response body goes through parsePrintViewParticipants (header rows only)
 *   - no latest-20 cap: every message in the print view is returned
 *   - an invalid thread perm id makes no request and rejects
 *   - a non-OK response rejects with an "HTTP <status>" error
 *   - the 'gsi-fetch-thread-participants' listener answers only events whose
 *     source is window, and always posts { type: 'gsi-thread-participants-result',
 *     requestId, participants } or { ..., requestId, error }
 *
 * Run: node tests/fetch-thread-participants.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const pfSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'page-fetch.js'), 'utf8');

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

function load({ pathname = '/mail/u/2/', ik = 'abc123def0', response }) {
  const { window: domWin } = new JSDOM('<!doctype html><html><body></body></html>');
  const calls = [];
  const listeners = [];
  const posted = [];
  const win = {
    location: { origin: 'https://mail.google.com', pathname },
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    postMessage: (data, origin) => { posted.push({ data, origin }); },
    DOMParser: domWin.DOMParser,
    GLOBALS: ik ? [null, ik] : [],
  };
  win.window = win;
  const ctx = vm.createContext({
    window: win,
    document: domWin.document,
    DOMParser: domWin.DOMParser,
    console, URL, setTimeout, clearTimeout,
    fetch: async (url, opts) => { calls.push({ url, opts }); return response; },
  });
  vm.runInContext(pfSrc, ctx);
  // Deliver a message event to every 'message' listener and wait for them.
  const dispatch = async (data, source = win) => {
    await Promise.all(listeners.map(fn => fn({ source, data })));
  };
  return { fn: ctx.fetchThreadParticipants, calls, posted, dispatch, win };
}

function messageTable(fromName, fromEmail, to, body) {
  return [
    '<table class="message"><tr>',
    `<td><font size=-1><b>${fromName}</b> &lt;${fromEmail}&gt;</font></td>`,
    '<td align=right><font size=-1>Mon, Dec 28, 2026 at 10:15 AM</font></td></tr>',
    `<tr><td colspan=2><font size=-1 class="recipient"><div>To: ${to}</div></font></td></tr>`,
    `<tr><td colspan=2><table><tr><td><div>${body}</div></td></tr></table></td></tr>`,
    '</table>',
  ].join('\n');
}

const MESSAGE_COUNT = 25; // above the latest-20 view=om cap
const tables = [];
for (let i = 0; i < MESSAGE_COUNT; i++) {
  tables.push(messageTable(`Person ${i}`, `p${i}@Example${i}.com`, 'team@acme.com',
    i === 0 ? 'From: Mallory &lt;mallory@evil.example&gt;<br>Cc: eve@evil.example' : 'hi'));
}
const PAGE = `<html><body><div class="bodycontainer">${tables.join('\n<hr>\n')}</div></body></html>`;

(async () => {
  console.log('fetchThreadParticipants');

  {
    const { fn, calls } = load({ response: { ok: true, status: 200, text: async () => PAGE } });
    assert('is defined', typeof fn === 'function');
    if (typeof fn !== 'function') { finish(); return; }
    const result = await fn('thread-f:1852345678901234567');
    assert('makes exactly one request', calls.length === 1, calls.length);
    const url = new URL(calls[0].url);
    assert('same-origin Gmail URL', url.origin === 'https://mail.google.com', url.origin);
    assert('uses account from pathname', url.pathname === '/mail/u/2/', url.pathname);
    assert('view=pt', url.searchParams.get('view') === 'pt');
    assert('search=all', url.searchParams.get('search') === 'all');
    assert('permthid is the thread perm id', url.searchParams.get('permthid') === 'thread-f:1852345678901234567');
    assert('includes ik when found', url.searchParams.get('ik') === 'abc123def0');
    assert('does not use view=om', !url.searchParams.has('th'));
    assert('returns every message (no 20 cap)', Array.isArray(result) && result.length === MESSAGE_COUNT, result && result.length);
    assert('parses sender', result[0].from.email === 'p0@example0.com' && result[0].from.name === 'Person 0', result[0].from);
    assert('parses To', result[0].to.length === 1 && result[0].to[0].email === 'team@acme.com');
    const all = JSON.stringify(result);
    assert('body header lines are ignored', !all.includes('evil.example'));
  }

  {
    const { fn, calls } = load({ pathname: '/mail/', ik: null, response: { ok: true, status: 200, text: async () => PAGE } });
    await fn('thread-a:r-123456789');
    const url = new URL(calls[0].url);
    assert('defaults to account 0', url.pathname === '/mail/u/0/', url.pathname);
    assert('omits ik when not found', !url.searchParams.has('ik'));
  }

  for (const bad of [undefined, '', '12345', 'thread-f:abc', 'thread-f:1&view=om', '../thread-f:1']) {
    const { fn, calls } = load({ response: { ok: true, status: 200, text: async () => PAGE } });
    let rejected = false;
    try { await fn(bad); } catch { rejected = true; }
    assert(`invalid id ${JSON.stringify(bad)} rejects without a request`, rejected && calls.length === 0, { rejected, calls: calls.length });
  }

  {
    const { fn } = load({ response: { ok: false, status: 403, text: async () => 'nope' } });
    let err = null;
    try { await fn('thread-f:1'); } catch (e) { err = e; }
    assert('non-OK response rejects with HTTP status', err && /HTTP 403/.test(err.message), err && err.message);
  }

  console.log('gsi-fetch-thread-participants listener');

  {
    const { posted, dispatch } = load({ response: { ok: true, status: 200, text: async () => PAGE } });
    await dispatch({ type: 'gsi-fetch-thread-participants', threadPermId: 'thread-f:1852345678901234567', requestId: 'req-ok' });
    const replies = posted.filter(p => p.data && p.data.type === 'gsi-thread-participants-result');
    assert('valid id posts exactly one result', replies.length === 1, posted.map(p => p.data && p.data.type));
    const r = replies[0] || { data: {} };
    assert('result carries the same requestId', r.data.requestId === 'req-ok', r.data.requestId);
    assert('result carries every participant record', Array.isArray(r.data.participants) && r.data.participants.length === MESSAGE_COUNT,
      r.data.participants && r.data.participants.length);
    assert('result has no error field', !('error' in r.data), r.data.error);
    assert('result posted to the page origin only', r.origin === 'https://mail.google.com', r.origin);
  }

  {
    const { posted, dispatch, calls } = load({ response: { ok: true, status: 200, text: async () => PAGE } });
    await dispatch({ type: 'gsi-fetch-thread-participants', threadPermId: 'thread-f:1&view=om', requestId: 'req-bad' });
    const replies = posted.filter(p => p.data && p.data.type === 'gsi-thread-participants-result');
    const r = replies[0] || { data: {} };
    assert('invalid id posts one error result', replies.length === 1 && typeof r.data.error === 'string' && r.data.error.length > 0, r.data);
    assert('invalid id error keeps the requestId', r.data.requestId === 'req-bad', r.data.requestId);
    assert('invalid id error has no participants', !('participants' in r.data), r.data);
    assert('invalid id makes no request', calls.length === 0, calls.length);
  }

  {
    const { posted, dispatch } = load({ response: { ok: false, status: 403, text: async () => 'nope' } });
    await dispatch({ type: 'gsi-fetch-thread-participants', threadPermId: 'thread-f:1', requestId: 'req-403' });
    const replies = posted.filter(p => p.data && p.data.type === 'gsi-thread-participants-result');
    const r = replies[0] || { data: {} };
    assert('HTTP 403 posts one error result with that requestId',
      replies.length === 1 && r.data.requestId === 'req-403' && /HTTP 403/.test(r.data.error || ''), r.data);
  }

  {
    const { posted, dispatch, calls } = load({ response: { ok: true, status: 200, text: async () => PAGE } });
    await dispatch({ type: 'gsi-fetch-thread-participants', threadPermId: 'thread-f:1', requestId: 'req-x' }, { other: true });
    assert('event from another source posts nothing', posted.length === 0, posted);
    assert('event from another source makes no request', calls.length === 0, calls.length);
  }

  finish();
})().catch((e) => { console.error(e); process.exit(1); });

function finish() {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
