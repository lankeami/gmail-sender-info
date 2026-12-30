/**
 * getRootDomain exists in both src/content.js and src/background.js. Both must
 * return the same root, including public <SLD>.<cc> suffixes in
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
  parts.push(extractFn(src, 'getRootDomain'));
  return new Function(`${parts.join('\n')}\nreturn { getRootDomain, MULTI_PART_TLDS };`)();
}

let passed = 0;
let failed = 0;
const contentMod = load('content.js');
const bgMod = load('background.js');
const contentRoot = contentMod.getRootDomain;
const bgRoot = bgMod.getRootDomain;
{
  const a = [...contentMod.MULTI_PART_TLDS].sort().join(',');
  const b = [...bgMod.MULTI_PART_TLDS].sort().join(',');
  const ok = a === b;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}: MULTI_PART_TLDS identical in content.js and background.js`);
  ok ? passed++ : failed++;
}
const cases = {
  'maybank.com.my': 'maybank.com.my',
  'online.maybank.com.my': 'maybank.com.my',
  'paypal.com.co': 'paypal.com.co',
  'www.sat.gob.mx': 'sat.gob.mx',
  'mail.example.co.uk': 'example.co.uk',
  'a.b.example.com': 'example.com',
  'example.io': 'example.io',
  'sub.example.ai': 'example.ai',
  // Edge and negative cases: a change to the public-suffix list must be deliberate.
  'com.my': 'com.my',                 // bare two-label input is returned as is
  'mail.co.com': 'co.com',            // generic label under a non-2-letter TLD is a normal root
  'x.go.com': 'go.com',
  'www.example.org.uk': 'example.org.uk',
  // Review round 1 (security): only known public second-level suffixes get a
  // 3-label root. A registrable pair such as go.tv, co.io, co.nu or co.de must
  // collapse to 2 labels, or its owner could mint one "root" per recipient
  // (victim42.go.tv) and get a per-recipient MX query on their nameserver.
  'mail.co.de': 'co.de',
  'a.mail.co.de': 'co.de',
  'victim42.go.tv': 'go.tv',
  'victim43.go.tv': 'go.tv',
  'x.co.io': 'co.io',
  'y.co.nu': 'co.nu',
  'z.ne.tv': 'ne.tv',
  // Known public suffixes still get a 3-label root.
  'shop.example.com.co': 'example.com.co',
  'mail.bank.co.id': 'bank.co.id',
  'portal.example.gov.in': 'example.gov.in',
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
