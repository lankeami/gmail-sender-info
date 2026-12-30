/**
 * Assertions for the thread cache (issue #79, spec
 * docs/superpowers/specs/2026-12-29-thread-participants-design.md, "Caching").
 * Run: node tests/thread-cache.js
 *
 * Contract:
 * - SecurityCache accepts { maxSize, ttlMs }; defaults stay 20 entries / 5 min.
 * - content.js keeps a separate `threadCache = new SecurityCache({ maxSize: 10 })`.
 * - threadCacheKey(ids) hashes the sorted, de-duplicated ID list, so order
 *   and duplicates do not change the key.
 * - setThreadRows(cache, ids, rows) stores computed rows only (whitelisted
 *   fields, never raw headers or auth results); getThreadRows(cache, ids)
 *   returns them, or undefined after 5 min.
 * - Neither helper touches securityCache.
 */

const fs = require('fs');
const path = require('path');

const SecurityCache = require(path.join(__dirname, '..', 'src', 'security-cache.js'));
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found in src/content.js`);
  let parens = 0;
  let bodyStart = -1;
  for (let i = start + marker.length - 1; i < source.length; i++) {
    if (source[i] === '(') parens++;
    else if (source[i] === ')' && --parens === 0) { bodyStart = source.indexOf('{', i); break; }
  }
  let depth = 0;
  for (let i = bodyStart; i < source.length; i++) {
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

console.log('SecurityCache options');
{
  let now = 0;
  const small = new SecurityCache({ now: () => now, maxSize: 10 });
  for (let i = 0; i < 12; i++) small.set('k' + i, i);
  assert('maxSize 10 caps entries at 10', small.size() === 10, small.size());
  assert('oldest evicted first', small.get('k0') === undefined && small.get('k1') === undefined && small.get('k2') === 2);

  const def = new SecurityCache({ now: () => now });
  for (let i = 0; i < 25; i++) def.set('k' + i, i);
  assert('default cap stays 20', def.size() === 20, def.size());

  now = 0;
  const shortTtl = new SecurityCache({ now: () => now, ttlMs: 1000 });
  shortTtl.set('a', 1);
  now = 999;
  assert('custom ttl keeps value before expiry', shortTtl.get('a') === 1);
  now = 1000;
  assert('custom ttl expires value', shortTtl.get('a') === undefined);

  // 0 (or any falsy value) is not a valid cap or lifetime: it falls back to
  // the defaults rather than making a cache that holds nothing.
  now = 0;
  const zeroSize = new SecurityCache({ now: () => now, maxSize: 0 });
  for (let i = 0; i < 25; i++) zeroSize.set('k' + i, i);
  assert('maxSize 0 falls back to the default cap of 20', zeroSize.size() === 20, zeroSize.size());
  const zeroTtl = new SecurityCache({ now: () => now, ttlMs: 0 });
  zeroTtl.set('a', 1);
  now = 5 * 60 * 1000 - 1;
  assert('ttlMs 0 falls back to the default 5 min (value kept just before)', zeroTtl.get('a') === 1);
  now = 5 * 60 * 1000;
  assert('ttlMs 0 falls back to the default 5 min (value expires at 5 min)', zeroTtl.get('a') === undefined);
}

// The shipped threadCache / securityCache declarations, built with the real
// SecurityCache so the checks below test capacity by behavior, not formatting.
function shippedCache(name) {
  const m = src.match(new RegExp(`const\\s+${name}\\s*=\\s*(new\\s+SecurityCache\\([^;]*\\));`));
  if (!m) throw new Error(`${name} declaration not found in src/content.js`);
  return new Function('SecurityCache', `return ${m[1]};`)(SecurityCache);
}

const helpers = new Function(`
  ${extractFunction(src, 'threadCacheKey')}
  ${extractFunction(src, 'setThreadRows')}
  ${extractFunction(src, 'getThreadRows')}
  ${extractFunction(src, 'buildAiThreadContext')}
  return { threadCacheKey, setThreadRows, getThreadRows, buildAiThreadContext };
`)();
const { threadCacheKey, setThreadRows, getThreadRows, buildAiThreadContext } = helpers;

console.log('threadCache capacity (behavior)');
{
  const cache = shippedCache('threadCache');
  const idSets = Array.from({ length: 11 }, (_, i) => ['t' + i + 'a', 't' + i + 'b']);
  idSets.forEach((ids, i) => setThreadRows(cache, ids, [{ domain: 'org' + i + '.test', isOwn: false, senders: [], recipients: [], state: 'verified' }]));
  assert('threadCache: 11th thread evicts the first', getThreadRows(cache, idSets[0]) === undefined);
  assert('threadCache: second thread still cached', Array.isArray(getThreadRows(cache, idSets[1])));
  assert('threadCache: latest thread cached', Array.isArray(getThreadRows(cache, idSets[10])));
  assert('threadCache holds 10 entries', cache.size() === 10, cache.size());

  const sec = shippedCache('securityCache');
  for (let i = 0; i < 25; i++) sec.set('k' + i, i);
  assert('securityCache is still the default 20-entry cache', sec.size() === 20, sec.size());
}

console.log('threadCacheKey');
{
  const a = threadCacheKey(['m3', 'm1', 'm2']);
  const b = threadCacheKey(['m1', 'm2', 'm3', 'm2']);
  assert('order and duplicates do not change the key', a === b, [a, b]);
  assert('key is a string', typeof a === 'string' && a.length > 0);
  assert('different ID lists give different keys', a !== threadCacheKey(['m1', 'm2']));
  assert('a new message changes the key', a !== threadCacheKey(['m1', 'm2', 'm3', 'm4']));
  assert('key does not embed raw IDs', !a.includes('m1'));
  assert('empty list gives null', threadCacheKey([]) === null && threadCacheKey(null) === null);
}

console.log('setThreadRows / getThreadRows');
{
  let now = 0;
  const cache = new SecurityCache({ now: () => now, maxSize: 10 });
  const rows = [{
    domain: 'acme.com',
    state: 'verified',
    facts: ['DMARC pass'],
    isOwn: false,
    rawHeaders: 'Authentication-Results: spf=pass',
    authResults: { spf: 'pass' },
    senders: [{ email: 'a@acme.com', name: 'A', label: 'A', isYou: false, sentCount: 2, checks: ['trusted'], rawHeaders: 'x', authResults: { spf: 'pass' } }],
    recipients: [{ email: 'b@acme.com', name: 'B', label: 'B', isYou: false, rawHeaderBlock: 'y' }],
  }];
  setThreadRows(cache, ['m2', 'm1'], rows);
  const got = getThreadRows(cache, ['m1', 'm2']);
  assert('rows come back by the same ID set', Array.isArray(got) && got.length === 1);
  assert('computed fields kept', got[0].domain === 'acme.com' && got[0].state === 'verified'
    && got[0].facts[0] === 'DMARC pass' && got[0].senders[0].sentCount === 2
    && got[0].senders[0].checks[0] === 'trusted' && got[0].recipients[0].email === 'b@acme.com');
  const flaggedRows = [
    { domain: 'nomail.test', state: 'flagged', facts: ["doesn't accept mail"], isOwn: false, senders: [], recipients: [],
      checks: { acceptsMail: false, lookalikeOf: 'acme.com', nameMismatches: ['x@nomail.test'], extra: 'dropped' } },
    { domain: 'Unreadable sender', state: 'unverified-sender', facts: ['1 message'], isOwn: false, senders: [], recipients: [], unreadable: true },
  ];
  const fcache = new SecurityCache({ now: () => now, maxSize: 10 });
  setThreadRows(fcache, ['f1'], flaggedRows);
  const cachedFlagged = getThreadRows(fcache, ['f1']);
  assert('checks survive the cache (structured copy)', cachedFlagged[0].checks
    && cachedFlagged[0].checks.acceptsMail === false && cachedFlagged[0].checks.lookalikeOf === 'acme.com'
    && cachedFlagged[0].checks.nameMismatches[0] === 'x@nomail.test' && !('extra' in cachedFlagged[0].checks), cachedFlagged[0]);
  assert('rows without checks cache checks as null', got[0].checks === null, got[0]);
  setThreadRows(fcache, ['y1'], [{ domain: 'acme.com', state: 'own', facts: [], isOwn: true, recipients: [],
    senders: [{ email: 'me@acme.com', name: 'Me', label: 'You', isYou: true, sentCount: 2, checks: [], confirmedSent: 2 }] }]);
  assert('confirmedSent survives the cache', getThreadRows(fcache, ['y1'])[0].senders[0].confirmedSent === 2);
  assert('unreadable flag survives the cache', cachedFlagged[1].unreadable === true && got[0].unreadable === false, cachedFlagged[1]);
  flaggedRows[0].checks.nameMismatches.push('mutated');
  assert('cached checks are copies', getThreadRows(fcache, ['f1'])[0].checks.nameMismatches.length === 1);
  const ctxFromCache = buildAiThreadContext(cachedFlagged, []);
  const f = ctxFromCache && ctxFromCache.flagged[0];
  assert('AI thread context built from cached rows keeps the flags',
    f && f.noMail === true && f.lookalikeOf === 'acme.com' && f.nameMismatch === true, ctxFromCache);
  const json = JSON.stringify(got);
  assert('no raw headers or auth results stored', !/rawHeaders|authResults|rawHeaderBlock|Authentication-Results/.test(json), json);
  rows[0].facts.push('mutated');
  assert('stored rows are copies', getThreadRows(cache, ['m1', 'm2'])[0].facts.length === 1);
  assert('other ID sets miss', getThreadRows(cache, ['m1']) === undefined);
  assert('only one entry per thread, not per message', cache.size() === 1, cache.size());
  now = 5 * 60 * 1000;
  assert('rows expire after 5 min', getThreadRows(cache, ['m1', 'm2']) === undefined);
  assert('empty ID list is ignored', (setThreadRows(cache, [], rows), cache.size() === 0));
}

console.log('helpers never touch securityCache');
{
  for (const name of ['threadCacheKey', 'setThreadRows', 'getThreadRows']) {
    assert(`${name} does not reference securityCache`, !extractFunction(src, name).includes('securityCache'));
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
