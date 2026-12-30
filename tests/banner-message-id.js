/**
 * Assertions for getMessageId() in src/content.js (issue #81, track B).
 * Extracts the function at runtime so the tests exercise the shipped code.
 * Run: node tests/banner-message-id.js
 *
 * Contract:
 *
 * getMessageId(envelopeEmail?)
 *   1. Start from the .gD[email] element the strip uses (the one matching
 *      envelopeEmail, else the first .gD[email]), walk up to its message
 *      container and return that container's data-legacy-message-id.
 *   2. Otherwise return the LAST expanded [data-legacy-message-id], never
 *      the first.
 *   Returns { id, source } or null.
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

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
  if (bodyStart === -1) throw new Error(`Unbalanced parens extracting ${name}`);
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

const fnSrc = extractFunction(src, 'getMessageId');

function load(html, hash = '#inbox/FMfcgzQZTxyz123456') {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    url: `https://mail.google.com/mail/u/0/${hash}`,
  });
  const { window } = dom;
  const getMessageId = new Function('document', 'window', 'CSS', `${fnSrc}; return getMessageId;`)(
    window.document, window, window.CSS || { escape: s => String(s).replace(/["\\]/g, '\\$&') });
  return getMessageId;
}

console.log('getMessageId');

// Thread: first expanded message is the user's own sent mail (no .gD in the
// strip's sense: Gmail renders "me"), latest is from an external sender.
const thread = `
  <h2 class="hP" data-legacy-thread-id="aaa0001">Subject</h2>
  <div class="gs">
    <div class="adn" data-legacy-message-id="aaa0001">
      <span class="gD" name="me">me</span>
      <div class="a3s">my sent mail</div>
    </div>
  </div>
  <div class="gs">
    <div class="adn" data-legacy-message-id="ccc0003">
      <div class="gE"><span class="gD" email="news@external.com" name="External">External</span></div>
      <div class="a3s">latest</div>
    </div>
  </div>`;

{
  const r = load(thread)('news@external.com');
  assert('own sent mail first: id owns the strip .gD[email] (with envelope)', r && r.id === 'ccc0003', r);
}
{
  const r = load(thread)();
  assert('own sent mail first: id owns the first .gD[email] (no envelope)', r && r.id === 'ccc0003', r);
}

// Own sent mail also carries a .gD[email]; strip envelope is the external sender.
{
  const html = `
    <div class="adn" data-legacy-message-id="aaa0001">
      <span class="gD" email="me@mine.com">me</span>
    </div>
    <div class="adn" data-legacy-message-id="bbb0002">
      <span class="gD" email="news@external.com">External</span>
    </div>`;
  const r = load(html)('news@external.com');
  assert('envelope selects the matching .gD[email] container', r && r.id === 'bbb0002', r);
}

// Fallback: no .gD[email] inside any message container.
{
  const html = `
    <span class="gD" email="news@external.com">outside</span>
    <div class="adn" data-legacy-message-id="aaa0001"></div>
    <div class="adn" data-legacy-message-id="bbb0002"></div>
    <div class="adn" data-legacy-message-id="ccc0003"></div>`;
  const r = load(html)('news@external.com');
  assert('fallback returns the last expanded message, not the first', r && r.id === 'ccc0003', r);
}
{
  const html = `
    <div class="adn" data-legacy-message-id="aaa0001"></div>
    <div class="adn" data-legacy-message-id="bbb0002"></div>`;
  const r = load(html)();
  assert('fallback with no .gD at all returns the last expanded message', r && r.id === 'bbb0002', r);
}

// Single-message view: unchanged.
{
  const html = `
    <div class="adn" data-legacy-message-id="1234abcd5678">
      <span class="gD" email="a@b.com">A</span>
    </div>`;
  const r = load(html)('a@b.com');
  assert('single message view returns its id', r && r.id === '1234abcd5678', r);
  const r2 = load(html)();
  assert('single message view without envelope returns its id', r2 && r2.id === '1234abcd5678', r2);
}

// data-message-id fallback still works when there is no legacy id.
{
  const html = `
    <div data-message-id="#msg-f:1234567890123">
      <span class="gD" email="a@b.com">A</span>
    </div>`;
  const r = load(html)('a@b.com');
  assert('data-message-id decimal converts to hex', r && r.id === BigInt('1234567890123').toString(16), r);
}

// Nothing in the DOM: URL hash, then null.
{
  const r = load('')();
  assert('hash fallback when no ids in DOM', r && r.source === 'hash', r);
  const r2 = load('', '#inbox')();
  assert('null when nothing resolves', r2 === null, r2);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
