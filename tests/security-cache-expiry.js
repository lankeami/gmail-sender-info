/**
 * Tests for SecurityCache: a bounded, TTL-aware in-memory cache used by
 * the content script for auth-results lookups (messageId → authResults).
 *
 * The helper lives in src/security-cache.js and is exercised here with a
 * stubbed Date.now so time-dependent behaviour is deterministic.
 *
 * Run: node tests/security-cache-expiry.js
 */

const path = require('path');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  PASS: ${name}`); }
  else { failed++; console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); }
}

const SecurityCache = require(path.join(__dirname, '..', 'src', 'security-cache.js'));

function makeCache(startMs) {
  let now = startMs || 0;
  const cache = new SecurityCache({ now: () => now });
  return {
    cache,
    setNow(ms) { now = ms; },
  };
}

console.log('get returns value within 5 minutes');
{
  const { cache: c, setNow } = makeCache(0);
  c.set('msg1', { spf: 'pass' });
  check('get returns set value immediately', JSON.stringify(c.get('msg1')) === JSON.stringify({ spf: 'pass' }));

  // 4 minutes 59 seconds later
  setNow(4 * 60 * 1000 + 59 * 1000);
  check('get returns value at 4m59s', c.get('msg1') !== undefined);
  check('value is correct at 4m59s', c.get('msg1').spf === 'pass');
}

console.log('get returns undefined after 5 minutes');
{
  const { cache: c, setNow } = makeCache(0);
  c.set('msg1', { spf: 'pass' });

  // Exactly 5 minutes
  setNow(5 * 60 * 1000);
  check('get returns undefined at exactly 5 minutes', c.get('msg1') === undefined);

  // Well past 5 minutes
  setNow(10 * 60 * 1000);
  check('get returns undefined well past expiry', c.get('msg1') === undefined);
}

console.log('expired entries are removed on read');
{
  const { cache: c, setNow } = makeCache(0);
  c.set('msg1', { spf: 'pass' });
  c.set('msg2', { dkim: 'pass' });

  setNow(5 * 60 * 1000);
  c.get('msg1'); // should remove msg1
  check('expired entry removed on read', c.size() === 1);
  check('non-read expired entry still present in map until accessed', c.size() === 1);

  c.get('msg2'); // should also remove msg2
  check('second expired entry removed on its read', c.size() === 0);
}

console.log('expired entries are swept on write');
{
  const { cache: c, setNow } = makeCache(0);
  c.set('msg1', { spf: 'pass' });
  c.set('msg2', { dkim: 'pass' });

  setNow(5 * 60 * 1000);
  // Write a new entry — expired entries should be swept
  c.set('msg3', { dmarc: 'pass' });
  check('expired entries swept on write', c.size() === 1);
  check('new entry survives after sweep', c.get('msg3') !== undefined);
  check('new entry has correct value', c.get('msg3').dmarc === 'pass');
  check('old expired msg1 gone after sweep', c.get('msg1') === undefined);
  check('old expired msg2 gone after sweep', c.get('msg2') === undefined);
}

console.log('inserting a 21st entry evicts the oldest');
{
  const { cache: c, setNow } = makeCache(0);

  // Insert 20 entries, each 1ms apart so insertion order is distinct
  for (let i = 1; i <= 20; i++) {
    setNow(i);
    c.set(`msg${i}`, { idx: i });
  }
  check('20 entries fit', c.size() === 20);
  check('oldest entry (msg1) exists before overflow', c.get('msg1') !== undefined);

  // Insert the 21st
  setNow(21);
  c.set('msg21', { idx: 21 });
  check('size stays at 20 after inserting 21st', c.size() === 20);
  check('oldest entry (msg1) evicted', c.get('msg1') === undefined);
  check('second oldest (msg2) survives', c.get('msg2') !== undefined && c.get('msg2').idx === 2);
  check('newest entry (msg21) survives', c.get('msg21') !== undefined && c.get('msg21').idx === 21);
}

console.log('eviction targets the oldest by insertion time, not access time');
{
  const { cache: c, setNow } = makeCache(0);

  for (let i = 1; i <= 20; i++) {
    setNow(i);
    c.set(`msg${i}`, { idx: i });
  }

  // Access msg1 (the oldest) — should NOT make it "newest"
  setNow(25);
  c.get('msg1');

  // Insert msg21 — should still evict msg1 (oldest insertion)
  setNow(30);
  c.set('msg21', { idx: 21 });
  check('oldest by insertion evicted despite recent access', c.get('msg1') === undefined);
  check('msg2 survives (second oldest insertion)', c.get('msg2') !== undefined);
}

console.log('overwriting an existing key updates the value and timestamp');
{
  const { cache: c, setNow } = makeCache(0);

  setNow(1);
  c.set('msg1', { spf: 'pass' });
  setNow(2);
  c.set('msg1', { spf: 'fail' });

  check('overwrite updates value', c.get('msg1').spf === 'fail');

  // Advance to 5 min after the update (not the original insert)
  setNow(2 + 5 * 60 * 1000 - 1);
  check('overwritten entry alive just before new expiry', c.get('msg1') !== undefined);

  setNow(2 + 5 * 60 * 1000);
  check('overwritten entry expires based on update time', c.get('msg1') === undefined);
}

console.log('overwriting does not inflate size');
{
  const { cache: c } = makeCache(0);
  c.set('msg1', { a: 1 });
  c.set('msg1', { a: 2 });
  c.set('msg1', { a: 3 });
  check('size is 1 after repeated overwrites', c.size() === 1);
}

console.log('mixed expiry and eviction');
{
  const { cache: c, setNow } = makeCache(0);

  // Insert 15 entries at t=0
  for (let i = 1; i <= 15; i++) {
    c.set(`old${i}`, { i });
  }

  // Advance 5 min — all 15 are now expired
  setNow(5 * 60 * 1000);

  // Insert 10 new entries
  for (let i = 1; i <= 10; i++) {
    c.set(`new${i}`, { i });
  }

  check('expired entries swept, only new entries remain', c.size() === 10);
  check('old entry gone', c.get('old1') === undefined);
  check('new entry present', c.get('new5') !== undefined);
}

console.log('delete removes an entry');
{
  const { cache: c } = makeCache(0);
  c.set('msg1', { a: 1 });
  c.set('msg2', { a: 2 });
  check('has msg1 before delete', c.get('msg1') !== undefined);
  c.delete('msg1');
  check('msg1 gone after delete', c.get('msg1') === undefined);
  check('msg2 unaffected', c.get('msg2') !== undefined);
  check('size decremented', c.size() === 1);
}

console.log('delete of non-existent key is a no-op');
{
  const { cache: c } = makeCache(0);
  c.set('msg1', { a: 1 });
  c.delete('nope');
  check('size unchanged after deleting non-existent key', c.size() === 1);
}

console.log('extension wiring');
{
  const fs = require('fs');
  const root = path.join(__dirname, '..');
  const content = fs.readFileSync(path.join(root, 'src', 'content.js'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  check('content.js builds securityCache from SecurityCache',
    /const securityCache = new SecurityCache\(/.test(content));
  check('content.js has no plain Map securityCache', !/securityCache = new Map\(/.test(content));
  const gmailScript = manifest.content_scripts.find(cs => cs.js.includes('src/content.js'));
  const js = gmailScript ? gmailScript.js : [];
  check('manifest loads security-cache.js before content.js',
    js.indexOf('src/security-cache.js') !== -1 && js.indexOf('src/security-cache.js') < js.indexOf('src/content.js'), js);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
