/**
 * getRootDomain exists in both src/content.js and src/background.js. Both must
 * return the same root, including <generic SLD>.<cc> suffixes missing from
 * MULTI_PART_TLDS (com.my, com.co, gob.mx), so the banner's root domain, BIMI
 * root lookups and thread-participant grouping never disagree (issue #79).
 * Run: node tests/root-domain-parity.js
 */
const fs = require('fs');
const path = require('path');

function extract(src, re) {
  const m = src.match(re);
  if (!m) throw new Error(`not found: ${re}`);
  return m[0];
}
function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`function ${name} not found`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('unbalanced');
}
function load(file) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
  const parts = [extract(src, /const MULTI_PART_TLDS = new Set\(\[[\s\S]*?\]\);/)];
  const generic = src.match(/const GENERIC_SLDS = new Set\(\[[\s\S]*?\]\);/);
  if (generic) parts.push(generic[0]);
  parts.push(extractFn(src, 'getRootDomain'));
  return new Function(`${parts.join('\n')}\nreturn getRootDomain;`)();
}

let passed = 0;
let failed = 0;
const contentRoot = load('content.js');
const bgRoot = load('background.js');
const cases = {
  'maybank.com.my': 'maybank.com.my',
  'online.maybank.com.my': 'maybank.com.my',
  'paypal.com.co': 'paypal.com.co',
  'www.sat.gob.mx': 'sat.gob.mx',
  'mail.example.co.uk': 'example.co.uk',
  'a.b.example.com': 'example.com',
  'example.io': 'example.io',
  'sub.example.ai': 'example.ai',
  // Edge and negative cases: a change to GENERIC_SLDS or the 2-letter rule must be deliberate.
  'com.my': 'com.my',                 // bare two-label input is returned as is
  'mail.co.com': 'co.com',            // generic label under a non-2-letter TLD is a normal root
  'x.go.com': 'go.com',
  'www.example.org.uk': 'example.org.uk',
  // Accepted trade-off: a domain registered directly at a generic label under a
  // 2-letter ccTLD (co.de is not a public suffix) is treated as a suffix, so
  // mail.co.de is its own root. Fail-safe: two orgs never share a root.
  'mail.co.de': 'mail.co.de',
  'a.mail.co.de': 'mail.co.de',
};
for (const [domain, expected] of Object.entries(cases)) {
  const c = contentRoot(domain);
  const b = bgRoot(domain);
  const ok = c === expected && b === expected;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}: ${domain} → ${expected} (content=${c}, background=${b})`);
  ok ? passed++ : failed++;
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
