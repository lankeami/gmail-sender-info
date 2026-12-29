/**
 * Assertions for findLookalike(domain, references) (issue #79).
 * Extracts the helpers from src/content.js at runtime so the tests exercise
 * the shipped code. Run: node tests/lookalike.js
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

function extractConst(source, name) {
  const start = source.indexOf(`const ${name} =`);
  if (start === -1) throw new Error(`${name} not found`);
  const end = source.indexOf(']);', start);
  return source.slice(start, end + 3);
}

// eval is safe here: input is this repo's own committed source.
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const names = ['getRootDomain', 'punycodeDecodeLabel', 'lookalikeSkeleton', 'labelEditDistance', 'splitRegistrableDomain', 'findLookalike'];
const { findLookalike, punycodeDecodeLabel, labelEditDistance } = new Function(
  extractConst(src, 'MULTI_PART_TLDS') + '\n' +
  names.map(n => extractFunction(src, n)).join('\n') +
  `\nreturn { ${names.join(', ')} };`
)();

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}
const look = (d, refs) => findLookalike(d, refs);
const of = (d, refs) => (look(d, refs) || {}).lookalikeOf;

console.log('helpers');
assert('punycode decodes xn--pple-43d to Cyrillic-a apple', punycodeDecodeLabel('xn--pple-43d') === 'аpple', punycodeDecodeLabel('xn--pple-43d'));
assert('invalid punycode → null', punycodeDecodeLabel('xn--!!!') === null);
assert('edit distance kitten/sitting = 3', labelEditDistance('kitten', 'sitting') === 3);

console.log('exact matches are never flagged');
assert('same domain', look('example.com', ['example.com']) === null);
assert('case-insensitive same domain', look('Example.COM', ['example.com']) === null);
assert('subdomain of a reference (same root)', look('mail.example.com', ['example.com']) === null);
assert('same root via multi-part TLD', look('a.example.co.uk', ['b.example.co.uk']) === null);
assert('no references', look('example.com', []) === null);
assert('missing domain', look('', ['example.com']) === null);
assert('unrelated domain', look('zebrafish.org', ['example.com']) === null);

console.log('hyphen removal');
assert('guidepoint-security.com vs guidepointsecurity.com', of('guidepoint-security.com', ['guidepointsecurity.com']) === 'guidepointsecurity.com');
assert('guidepoint-security.co vs guidepointsecurity.com', of('guidepoint-security.co', ['guidepointsecurity.com']) === 'guidepointsecurity.com');
assert('hyphen added on the reference side', of('paypalbilling.com', ['paypal-billing.com']) === 'paypal-billing.com');

console.log('TLD swap');
assert('.co vs .com', of('example.co', ['example.com']) === 'example.com');
assert('.net vs .com', of('stripe.net', ['stripe.com']) === 'stripe.com');
assert('.co.uk vs .com', of('example.co.uk', ['example.com']) === 'example.com');

console.log('edit distance');
assert('1 edit on a 5+ label', of('exarnple.com', ['example.com']) === 'example.com');
assert('2 edits on a 5+ label', of('exampel.com', ['example.com']) === 'example.com');
assert('2 edits flagged: micorsoft', of('micorsoft.com', ['microsoft.com']) === 'microsoft.com');
assert('3 edits on a 5+ label not flagged', look('exmpxlz.com', ['example.com']) === null);
assert('1 edit on a short label flagged', of('ibn.com', ['ibm.com']) === 'ibm.com');
assert('2 edits on a short label not flagged', look('abc.com', ['xyc.com']) === null);
assert('4-char label, 2 edits not flagged', look('abcd.com', ['abxy.com']) === null);
assert('rn vs m caught by edit distance', of('rnicrosoft.com', ['microsoft.com']) === 'microsoft.com');

console.log('punycode skeleton');
assert('Cyrillic а in apple', of('xn--pple-43d.com', ['apple.com']) === 'apple.com');
assert('Cyrillic о and е in google', of('xn--gogl-y4d4c.com', ['google.com']) === 'google.com');
const allCyr = 'xn--l-7sbq6ba.com'; // \u0430\u0440\u0440l\u0435: all Cyrillic except l, beyond edit distance
assert('mostly-Cyrillic apple via skeleton', of(allCyr, ['apple.com']) === 'apple.com', { decoded: punycodeDecodeLabel('xn--l-7sbq6ba') });
assert('skeleton 0→o and 1→l', of('xn--g00g1-3we.com', ['google.com']) === 'google.com');
assert('unrelated punycode not flagged', look('xn--mnchen-3ya.de', ['example.com']) === null);

console.log('return shape and reference order');
const r = look('example.co', ['other.com', 'example.com']);
assert('returns { lookalikeOf } with the matching reference', r && r.lookalikeOf === 'example.com' && Object.keys(r).length === 1, r);
assert('reference given as root of a subdomain', of('example.co', ['mail.example.com']) === 'example.com');
assert('ignores falsy references', of('example.co', [null, '', 'example.com']) === 'example.com');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
