/**
 * Tests that extractEmailData() finds the sender without building a CSS
 * selector from the envelope email (findSenderEl compares attributes in JS,
 * case-insensitively), so a hostile address cannot alter a selector.
 * Extracts extractEmailData() from src/content.js at runtime (same pattern as
 * the other tests) and runs it against a stubbed document.
 * Run: node tests/extract-email-data-selector.js
 */

const fs = require('fs');
const path = require('path');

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

// extractEmailData() never interpolates the envelope email into a CSS
// selector (issue #81): findSenderEl() compares each .gD[email] attribute in
// JS, case-insensitively, so a hostile address cannot alter a selector and a
// differently-cased attribute still matches.
const selectors = [];
function el(email, inMessage) {
  return {
    getAttribute: (n) => (n === 'email' ? email : null),
    closest: (sel) => (inMessage && /data-legacy-message-id|data-message-id|\.adn|\.gs/.test(sel) ? fakeMsg : null),
    textContent: 'Name of ' + email,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}
const fakeMsg = { querySelector: () => null, querySelectorAll: () => [], getAttribute: () => null };
let senders = [];
const document = {
  querySelector(sel) { selectors.push(sel); return sel === '.gD[email]' ? (senders[0] || null) : null; },
  querySelectorAll(sel) { selectors.push(sel); return sel === '.gD[email]' ? senders : []; },
  body: {},
};

const src = path.join(__dirname, '..', 'src', 'content.js');
// eval is safe here: input is this repo's own committed source.
const MESSAGE_CONTAINER_SEL = (fs.readFileSync(src, 'utf8').match(/const MESSAGE_CONTAINER_SEL = '([^']+)';/) || [])[1];
if (!MESSAGE_CONTAINER_SEL) throw new Error('MESSAGE_CONTAINER_SEL not found in src/content.js');
const normEmail = eval('(' + extractFunction(src, 'normEmail') + ')');
const senderAddr = eval('(' + extractFunction(src, 'senderAddr') + ')');
const findSenderEl = eval('(' + extractFunction(src, 'findSenderEl') + ')');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  PASS: ${name}`); }
  else { failed++; console.log(`  FAIL: ${name}`); }
}

check('extractEmailData resolves the sender via resolveSenderEl/findSenderEl, not a selector built from the envelope',
  /resolveSenderEl\(envelopeEmail\)/.test(extractFunction(src, 'extractEmailData'))
  && /findSenderEl\(want\)/.test(extractFunction(src, 'resolveSenderEl'))
  && !/\.gD\[email="\$\{/.test(extractFunction(src, 'extractEmailData')));

// 1. Case-insensitive match
senders = [el('Other@x.com', true), el('Alice@Example.COM', true)];
selectors.length = 0;
const hit = findSenderEl('alice@example.com');
check('differently-cased email attribute still matches', !!hit && hit.getAttribute('email') === 'Alice@Example.COM');
check('only static selectors were queried', selectors.every(s => s === '.gD[email]'));

// 2. Hostile address: no selector built from it, no match, no throw
selectors.length = 0;
let threw = false;
let res;
try { res = findSenderEl('x"] , body [data-x="'); } catch (_) { threw = true; }
check('hostile address does not throw and matches nothing', !threw && res === null);
check('hostile address never reaches a selector', selectors.every(s => s === '.gD[email]'));

// 3. No envelope: null
check('empty envelope returns null', findSenderEl('') === null && findSenderEl(undefined) === null);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
