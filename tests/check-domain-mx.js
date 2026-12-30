/**
 * Tests checkDomainMx(domain) and the { action: 'checkDomain', domain } message
 * in src/background.js (thread participants, issue #79).
 *
 *   MX answer                    -> true
 *   null MX ("0 .")              -> false
 *   NXDOMAIN (Status 3)          -> false
 *   no MX, A record exists       -> true   (RFC 5321 implicit MX)
 *   no MX, no A                  -> false
 *   error / timeout / SERVFAIL   -> null   (never flagged)
 *
 * Loads src/background.js into a vm sandbox with a mocked fetch that returns
 * canned dns.google JSON answers keyed by query type.
 * Run: node tests/check-domain-mx.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  PASS: ${name}`); }
  else { failed++; console.log(`  FAIL: ${name}`); }
}

const MX = 15;
const A = 1;
const CNAME = 5;

// responses: { MX: <dns json | Error | 'http500'>, A: ... }
function load(responses) {
  const calls = [];
  const listeners = [];
  const sandbox = {
    chrome: {
      storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {}, clear: async () => {} } },
      runtime: { onInstalled: { addListener() {} }, onMessage: { addListener(fn) { listeners.push(fn); } } },
    },
    fetch: async (url) => {
      calls.push(String(url));
      const type = new URL(String(url)).searchParams.get('type');
      const r = responses[type];
      if (r instanceof Error) throw r;
      if (r === 'http500') return { ok: false, status: 500, json: async () => ({}) };
      if (r === undefined) return { ok: true, json: async () => ({ Status: 0 }) };
      return { ok: true, json: async () => r };
    },
    console, URL, URLSearchParams, Promise, encodeURIComponent,
    setTimeout, clearTimeout, AbortController,
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf8'), sandbox);
  return { sandbox, calls, listeners };
}

async function mx(responses, domain = 'example.com') {
  const { sandbox, calls } = load(responses);
  if (typeof sandbox.checkDomainMx !== 'function') throw new Error('checkDomainMx is not defined in src/background.js');
  const result = await sandbox.checkDomainMx(domain);
  return { result, calls };
}

const ans = (...records) => ({ Status: 0, Answer: records.map(([type, data]) => ({ type, data })) });

(async () => {
  // MX present
  let r = await mx({ MX: ans([MX, '10 mx1.example.com.'], [MX, '20 mx2.example.com.']) });
  check('MX answer -> true', r.result === true);
  check('queries dns.google over https with type=MX', r.calls.some((u) => u.startsWith('https://dns.google/resolve?') && /[?&]type=MX\b/.test(u)));
  check('query name is the domain', r.calls.some((u) => new URL(u).searchParams.get('name') === 'example.com'));
  check('only dns.google is contacted', r.calls.every((u) => new URL(u).host === 'dns.google'));
  check('MX/A queries disable EDNS Client Subnet (no client IP prefix to the sender\'s nameserver)',
    r.calls.length > 0 && r.calls.every((u) => new URL(u).searchParams.get('edns_client_subnet') === '0.0.0.0/0'));

  // Null MX (RFC 7505)
  r = await mx({ MX: ans([MX, '0 .']), A: ans([A, '93.184.216.34']) });
  check('null MX "0 ." -> false (even when an A record exists)', r.result === false);

  r = await mx({ MX: ans([MX, '0 .'], [MX, '10 mx.example.com.']) });
  check('a real MX alongside "0 ." -> true', r.result === true);

  // NXDOMAIN
  r = await mx({ MX: { Status: 3 }, A: { Status: 3 } });
  check('NXDOMAIN (Status 3) -> false', r.result === false);

  // No MX, A fallback
  r = await mx({ MX: { Status: 0 }, A: ans([A, '93.184.216.34']) });
  check('no MX + A record -> true', r.result === true);
  check('A fallback queries type=A', r.calls.some((u) => /[?&]type=A\b/.test(u)));

  r = await mx({ MX: ans([CNAME, 'alias.example.net.']), A: ans([CNAME, 'alias.example.net.'], [A, '1.2.3.4']) });
  check('CNAME-only MX answer falls back to A -> true', r.result === true);

  r = await mx({ MX: { Status: 0 }, A: { Status: 0 } });
  check('no MX + no A -> false', r.result === false);

  // Errors -> null (never flagged)
  r = await mx({ MX: new TypeError('Failed to fetch') });
  check('network error -> null', r.result === null);

  const abort = new Error('The operation was aborted.');
  abort.name = 'AbortError';
  r = await mx({ MX: abort });
  check('timeout (AbortError) -> null', r.result === null);

  r = await mx({ MX: 'http500' });
  check('HTTP 500 -> null', r.result === null);

  r = await mx({ MX: { Status: 2 } });
  check('SERVFAIL (Status 2) -> null', r.result === null);

  r = await mx({ MX: { Status: 0 }, A: new TypeError('Failed to fetch') });
  check('no MX + A lookup error -> null', r.result === null);

  // Message protocol: { action: 'checkDomain', domain } -> { domain, acceptsMail }
  const { listeners } = load({ MX: ans([MX, '10 mx.example.org.']) });
  let response;
  const done = new Promise((resolve) => {
    let keptOpen = false;
    for (const fn of listeners) {
      const ret = fn({ action: 'checkDomain', domain: 'example.org' }, {}, (res) => { response = res; resolve(); });
      if (ret === true) keptOpen = true;
    }
    check('checkDomain listener returns true (async sendResponse)', keptOpen);
    setTimeout(resolve, 1000);
  });
  await done;
  check('checkDomain responds { domain, acceptsMail: true }',
    !!response && response.domain === 'example.org' && response.acceptsMail === true);

  // --- Message-level behavior: caching, root normalization, guards ---
  function send(env, msg) {
    return new Promise((resolve) => {
      let out;
      for (const fn of env.listeners) fn(msg, {}, (res) => { out = res; resolve(out); });
      setTimeout(() => resolve(out), 1000);
    });
  }
  function withStore(responses, store = {}) {
    const env = load(responses);
    env.store = store;
    env.sandbox.chrome.storage.local.get = async (k) => (k in store ? { [k]: store[k] } : {});
    env.sandbox.chrome.storage.local.set = async (obj) => { Object.assign(store, obj); };
    env.sandbox.chrome.storage.local.remove = async (k) => { delete store[k]; };
    return env;
  }

  let env = withStore({ MX: ans([MX, '10 mx.example.com.']) });
  let res = await send(env, { action: 'checkDomain', domain: 'Mail.Sub.Example.COM' });
  check('subdomain is normalized to its root domain before lookup',
    env.calls.length > 0 && env.calls.every((u) => new URL(u).searchParams.get('name') === 'example.com'));
  check('response domain is the root domain', res && res.domain === 'example.com' && res.acceptsMail === true);
  check('result cached under gsi_mx:<root>',
    env.store['gsi_mx:example.com'] && env.store['gsi_mx:example.com'].data === true && typeof env.store['gsi_mx:example.com'].ts === 'number');

  const callsBefore = env.calls.length;
  res = await send(env, { action: 'checkDomain', domain: 'example.com' });
  check('cached result answers without another fetch', env.calls.length === callsBefore && res.acceptsMail === true);

  env = withStore({ MX: ans([MX, '10 mx.example.com.']) }, { 'gsi_mx:example.com': { data: false, ts: Date.now() - 25 * 60 * 60 * 1000 } });
  res = await send(env, { action: 'checkDomain', domain: 'example.com' });
  check('entry older than 24h is refetched', env.calls.length > 0 && res.acceptsMail === true);

  // Malformed cache entries (no numeric ts) are a miss: refetched from DNS and
  // replaced, never served (review round 1).
  for (const [label, entry] of [['missing ts', { data: false }], ['string ts', { data: false, ts: 'x' }], ['null ts', { data: false, ts: null }]]) {
    env = withStore({ MX: ans([MX, '10 mx.example.com.']) }, { 'gsi_mx:example.com': entry });
    res = await send(env, { action: 'checkDomain', domain: 'example.com' });
    check(`malformed entry (${label}) is refetched from DNS`, env.calls.length > 0 && res && res.acceptsMail === true);
    const stored = env.store['gsi_mx:example.com'];
    check(`malformed entry (${label}) is replaced with a fresh one`,
      !!stored && stored.data === true && typeof stored.ts === 'number');
  }

  env = withStore({ MX: { Status: 3 }, A: { Status: 3 } });
  res = await send(env, { action: 'checkDomain', domain: 'nope.example' });
  check('false result is cached', res.acceptsMail === false && env.store['gsi_mx:nope.example'].data === false);

  env = withStore({ MX: new TypeError('Failed to fetch') });
  res = await send(env, { action: 'checkDomain', domain: 'example.com' });
  check('null (error) result is not cached', res.acceptsMail === null && !('gsi_mx:example.com' in env.store));

  env = withStore({ MX: ans([MX, '10 mx.example.com.']) });
  res = await send(env, { action: 'checkDomain', domain: 'sub.example.com', ownDomain: 'example.com' });
  check('own domain is never looked up', env.calls.length === 0 && res.acceptsMail === null && res.skipped === 'own');

  const label64 = 'a'.repeat(64);
  const name254 = [ 'a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(58), 'com' ].join('.'); // 254 chars
  if (name254.length !== 254) throw new Error('name254 fixture is ' + name254.length + ' chars');
  for (const bad of ['', 'not a domain', 'localhost', 'a/b.com', 'x@y.com', null,
    '-a.com', 'a-.com', 'mail.-a.com', `${label64}.com`, name254, 'a..com', 123]) {
    env = withStore({ MX: ans([MX, '10 mx.example.com.']) });
    res = await send(env, { action: 'checkDomain', domain: bad });
    check(`invalid domain ${JSON.stringify(bad)} -> error, no fetch`, env.calls.length === 0 && res && res.error);
  }

  // normalizeDomain accepts these (review round 1).
  env = withStore({ MX: ans([MX, '10 mx.example.com.']) });
  res = await send(env, { action: 'checkDomain', domain: 'Example.COM.' });
  check('trailing dot and case are normalized: "Example.COM." looks up example.com',
    res && res.domain === 'example.com' && env.calls.length > 0 && env.calls.every((u) => new URL(u).searchParams.get('name') === 'example.com'));

  env = withStore({ MX: ans([MX, '10 mx.example.com.']) });
  res = await send(env, { action: 'checkDomain', domain: 'xn--pple-43d.com' });
  check('punycode domain is accepted and looked up',
    res && res.domain === 'xn--pple-43d.com' && env.calls.some((u) => new URL(u).searchParams.get('name') === 'xn--pple-43d.com'));

  const label63 = 'a'.repeat(63);
  env = withStore({ MX: ans([MX, '10 mx.example.com.']) });
  res = await send(env, { action: 'checkDomain', domain: `${label63}.com` });
  check('a 63-character label is accepted (limit is inclusive)', res && !res.error && res.domain === `${label63}.com`);

  const name253 = [ 'a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(57), 'com' ].join('.');
  env = withStore({ MX: ans([MX, '10 mx.example.com.']) });
  res = await send(env, { action: 'checkDomain', domain: name253 });
  check('a 253-character name is accepted (limit is inclusive)', name253.length === 253 && res && !res.error);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(`  FAIL: ${e.message}`); console.log(`\n${passed} passed, ${failed + 1} failed`); process.exit(1); });
