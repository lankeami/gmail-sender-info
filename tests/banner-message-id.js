/**
 * Assertions for getMessageId() in src/content.js (issue #81, track B).
 * Extracts the function at runtime so the tests exercise the shipped code.
 * Run: node tests/banner-message-id.js
 *
 * Contract:
 *
 * getMessageId(envelopeEmail)
 *   The banner's auth lookup must use the message the strip describes.
 *   1. Find the .gD[email] matching the strip's envelope sender, walk up to
 *      its message container and return that container's
 *      data-legacy-message-id.
 *   2. With no matching .gD[email], return the LAST expanded
 *      [data-legacy-message-id] (the latest message), never the first.
 *   3. A single-message view keeps current behavior (its only legacy id, or
 *      the data-message-id decimal converted to hex when no legacy id exists).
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

// jsdom has no CSS.escape; a minimal stand-in is enough for email addresses.
const CSSStub = { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };

const fnSource = extractFunction(src, 'getMessageId');

function load(html, hash = '') {
  const { window } = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    url: `https://mail.google.com/mail/u/0/${hash}`,
  });
  const factory = new Function('document', 'window', 'CSS', `${fnSource}\nreturn getMessageId;`);
  return factory(window.document, window, CSSStub);
}

// Gmail renders each expanded message as div.adn carrying both ids, with the
// sender header (.gE > .gD[email]) inside it.
function message({ legacy, decimal, email, name }) {
  return `
    <div class="adn ads" data-message-id="#msg-f:${decimal}" data-legacy-message-id="${legacy}">
      <div class="gs">
        <div class="gE iv gt">
          <span class="gD" email="${email}" name="${name}">${name}</span>
        </div>
        <div class="a3s ii">Body from ${name}</div>
      </div>
    </div>`;
}

const ME = 'me@mycorp.example';
const EXT = 'alice@partner.example';

const OWN_FIRST = message({ legacy: '18c0000000000001', decimal: '1785000000000000001', email: ME, name: 'Me' });
const EXT_LATEST = message({ legacy: '18c0000000000003', decimal: '1785000000000000003', email: EXT, name: 'Alice' });
const MIDDLE = message({ legacy: '18c0000000000002', decimal: '1785000000000000002', email: 'bob@other.example', name: 'Bob' });

const thread = (...msgs) => `
  <h2 class="hP" data-legacy-thread-id="18c0000000000001">Subject</h2>
  <div role="list">${msgs.join('\n')}</div>`;

console.log('getMessageId — thread whose first message is the user\'s own sent mail');
{
  const getMessageId = load(thread(OWN_FIRST, EXT_LATEST));
  const r = getMessageId(EXT);
  assert('resolves the external sender\'s message id', r && r.id === '18c0000000000003', r);
  assert('does not return the user\'s own first message', !r || r.id !== '18c0000000000001', r);
}

console.log('getMessageId — envelope sender is a middle message');
{
  const getMessageId = load(thread(OWN_FIRST, MIDDLE, EXT_LATEST));
  const r = getMessageId('bob@other.example');
  assert('resolves the message owning the matching .gD[email]', r && r.id === '18c0000000000002', r);
}

console.log('getMessageId — no matching .gD[email] falls back to the last expanded message');
{
  const getMessageId = load(thread(OWN_FIRST, MIDDLE, EXT_LATEST));
  const r = getMessageId('nobody@unknown.example');
  assert('returns the last expanded message id', r && r.id === '18c0000000000003', r);
  assert('never returns the first message id', !r || r.id !== '18c0000000000001', r);
}

console.log('getMessageId — thread with no .gD[email] at all');
{
  const getMessageId = load(thread(
    '<div class="adn ads" data-legacy-message-id="18c00000000000aa"></div>',
    '<div class="adn ads" data-legacy-message-id="18c00000000000bb"></div>',
  ));
  const r = getMessageId(EXT);
  assert('returns the last expanded message id', r && r.id === '18c00000000000bb', r);
}

console.log('getMessageId — single-message view keeps current behavior');
{
  const getMessageId = load(thread(EXT_LATEST));
  const withArg = getMessageId(EXT);
  assert('matching sender returns its legacy id', withArg && withArg.id === '18c0000000000003', withArg);
  const noArg = getMessageId();
  assert('no argument still returns the only legacy id', noArg && noArg.id === '18c0000000000003', noArg);
}
{
  // No legacy id: the data-message-id decimal is converted to hex.
  const getMessageId = load(`
    <div class="adn ads" data-message-id="#msg-f:1785000000000000003">
      <div class="gE"><span class="gD" email="${EXT}">Alice</span></div>
    </div>`);
  const r = getMessageId(EXT);
  const expected = BigInt('1785000000000000003').toString(16);
  assert('data-message-id decimal is converted to hex', r && r.id === expected, r);
}
{
  const getMessageId = load('<div>nothing here</div>', '#inbox/FMfcgzQXJWhatever1234');
  const r = getMessageId(EXT);
  assert('URL hash is the last resort', r && r.id === 'FMfcgzQXJWhatever1234' && r.source === 'hash', r);
}

console.log('getMessageId — own sent mail first, rendered without an email attribute');
{
  const html = `
    <h2 class="hP" data-legacy-thread-id="aaa0001">Subject</h2>
    <div class="gs"><div class="adn" data-legacy-message-id="aaa0001">
      <span class="gD" name="me">me</span><div class="a3s">my sent mail</div>
    </div></div>
    <div class="gs"><div class="adn" data-legacy-message-id="ccc0003">
      <div class="gE"><span class="gD" email="news@external.com" name="External">External</span></div>
    </div></div>`;
  const withEnv = load(html)('news@external.com');
  assert('with envelope: id owns the strip .gD[email]', withEnv && withEnv.id === 'ccc0003', withEnv);
  const noEnv = load(html)();
  assert('no envelope: id owns the first .gD[email]', noEnv && noEnv.id === 'ccc0003', noEnv);
}
{
  // A matching .gD[email] outside any message container falls back to the last.
  const html = `
    <span class="gD" email="news@external.com">outside</span>
    <div class="adn" data-legacy-message-id="aaa0001"></div>
    <div class="adn" data-legacy-message-id="ccc0003"></div>`;
  const r = load(html)('news@external.com');
  assert('sender outside a container falls back to the last expanded message', r && r.id === 'ccc0003', r);
}
{
  const r = load('<div>nothing here</div>', '#inbox')(EXT);
  assert('null when nothing resolves', r === null, r);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
