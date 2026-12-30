/**
 * Assertions for findLookalike(domain, references) (issue #79, thread participants).
 * Extracts findLookalike from src/content.js at runtime, plus every helper
 * function and UPPER_CASE constant it (transitively) references, so the tests
 * exercise the shipped code without fixing helper names.
 * Run: node tests/lookalike.js
 *
 * Contract (docs/superpowers/specs/2026-12-29-thread-participants-design.md):
 * - Compares the registrable label and the public suffix separately.
 * - Flags a different domain when any hold:
 *     label edit distance <= 2 (both labels 5+ chars); no edit-distance match for shorter labels
 *     labels equal once hyphens are removed
 *     same label, different TLD
 *     punycode (xn--) label whose confusables skeleton equals a reference label
 * - Returns { lookalikeOf: <reference> } or null. Exact matches are never flagged.
 */

const fs = require('fs');
const path = require('path');

function extractBalanced(source, start, open, close) {
  let depth = 0;
  for (let i = source.indexOf(open, start); i < source.length; i++) {
    if (source[i] === open) depth++;
    else if (source[i] === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  throw new Error('Unbalanced source');
}

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  if (start === -1) return null;
  return source.slice(start, extractBalanced(source, start, '{', '}'));
}

function extractConst(source, name) {
  const m = new RegExp(`const ${name}\\s*=\\s*`).exec(source);
  if (!m) return null;
  // Read up to the terminating semicolon at bracket depth 0.
  let depth = 0;
  for (let i = m.index + m[0].length; i < source.length; i++) {
    const c = source[i];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ';' && depth === 0) return source.slice(m.index, i + 1);
  }
  throw new Error(`Unterminated const ${name}`);
}

// eval is safe here: input is this repo's own committed source.
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

function loadFindLookalike() {
  const pieces = new Map();
  const queue = ['findLookalike'];
  while (queue.length) {
    const name = queue.shift();
    if (pieces.has(name)) continue;
    const code = extractFunction(src, name) || (/^[A-Z][A-Z0-9_]+$/.test(name) ? extractConst(src, name) : null);
    if (!code) {
      if (name === 'findLookalike') throw new Error('findLookalike not found in src/content.js');
      continue; // builtin or method call, not a top-level helper
    }
    pieces.set(name, code);
    for (const [, id] of code.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) if (!pieces.has(id)) queue.push(id);
    for (const [, id] of code.matchAll(/\b([A-Z][A-Z0-9_]{2,})\b/g)) if (!pieces.has(id)) queue.push(id);
  }
  const ordered = [...pieces.entries()].sort(([a], [b]) => (/^[A-Z]/.test(b) ? 1 : 0) - (/^[A-Z]/.test(a) ? 1 : 0));
  return new Function(ordered.map(([, c]) => c).join('\n') + '\nreturn findLookalike;')();
}

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

let findLookalike;
try {
  findLookalike = loadFindLookalike();
} catch (e) {
  console.log(`  FAIL: load findLookalike — ${e.message}`);
  console.log(`\n0 passed, 1 failed`);
  process.exit(1);
}

function flags(domain, refs, expected) {
  let r;
  try { r = findLookalike(domain, refs); } catch (e) { r = { error: e.message }; }
  assert(`${domain} vs [${refs.join(', ')}] → ${expected}`, r && r.lookalikeOf === expected, r);
}
function clean(domain, refs) {
  let r;
  try { r = findLookalike(domain, refs); } catch (e) { r = { error: e.message }; }
  assert(`${domain} vs [${refs.join(', ')}] → null`, r === null, r);
}

console.log('exact match never flagged');
clean('example.com', ['example.com']);
clean('Example.COM', ['example.com']);
clean('example.com', ['EXAMPLE.com']);
clean('mail.example.com', ['example.com']);
clean('example.co.uk', ['example.co.uk']);
clean('guidepointsecurity.com', ['guidepointsecurity.com', 'acme.org']);

console.log('unrelated / empty');
clean('acme.org', ['example.com']);
clean('example.com', []);
clean('google.com', ['goober.com']); // label edit distance 3

console.log('hyphen removal');
flags('guidepoint-security.com', ['guidepointsecurity.com'], 'guidepointsecurity.com');
flags('guidepointsecurity.com', ['guidepoint-security.com'], 'guidepoint-security.com');
flags('a-c-m-e-corp-international.com', ['acmecorpinternational.com'], 'acmecorpinternational.com');

console.log('TLD swap');
flags('guidepointsecurity.co', ['guidepointsecurity.com'], 'guidepointsecurity.com');
flags('example.net', ['example.com'], 'example.com');
flags('example.co.uk', ['example.com'], 'example.com');
flags('ibm.co', ['ibm.com'], 'ibm.com');
flags('guidepoint-security.co', ['guidepointsecurity.com'], 'guidepointsecurity.com'); // issue example

console.log('edit distance, labels of 5+ chars (<= 2)');
flags('examp1e.com', ['example.com'], 'example.com');            // 1 substitution
flags('exampel.com', ['example.com'], 'example.com');            // transposition = 2
flags('axxle.com', ['apple.com'], 'apple.com');                  // 2 substitutions, 5 chars
flags('guidepointsecuirty.com', ['guidepointsecurity.com'], 'guidepointsecurity.com');
clean('axxxe.com', ['apple.com']);                               // 3 substitutions

console.log('real consumer mail providers are never lookalikes of each other');
clean('ymail.com', ['gmail.com']);
clean('gmail.com', ['ymail.com']);
clean('yahoo.co.uk', ['yahoo.com']);
clean('hotmail.co.uk', ['hotmail.com']);
clean('me.com', ['mac.com']);
clean('gmx.net', ['gmx.com']);
flags('gmai1.com', ['gmail.com'], 'gmail.com');                  // not a real provider
flags('gmail.co', ['gmail.com'], 'gmail.com');                   // TLD swap off a provider
flags('ymai1.com', ['ymail.com', 'gmail.com'], 'ymail.com');

console.log('labels shorter than 5 chars: no edit-distance matches');
clean('ibn.com', ['ibm.com']);                                   // short labels: no edit-distance match
clean('acne.com', ['acme.com']);
clean('ups.com', ['usps.com']);                                  // unrelated short brands
flags('appl.com', ['apple.com'], 'apple.com');                   // one deletion from a 5+ char brand still flagged
flags('xbox1.com', ['xbox.com'], 'xbox.com');                    // one insertion into a short brand → 5 chars: 1 edit
clean('abcd.com', ['abcxyz.com']);                               // longer label but 3+ edits
clean('xbox12.com', ['xbox.com']);                               // boundary: shorter label 4 chars, distance 2 → clean (≤1 rule)
clean('apples.com', ['appl.com']);                               // boundary: reverse direction, distance 2 → clean
flags('ibm.co', ['ibm.com'], 'ibm.com');                         // short label: TLD swap still flagged
flags('i-bm.com', ['ibm.com'], 'ibm.com');                       // short label: hyphen still flagged
flags('rnsn.com', ['msn.com'], 'msn.com');                       // short label: skeleton (rn→m) still flagged

clean('icn.com', ['ibm.com']);                                   // distance 2, short label
clean('abcd.com', ['wxyz.com']);

console.log('punycode skeleton (confusables map)');
flags('xn--pple-43d.com', ['apple.com'], 'apple.com');           // Cyrillic а + pple
flags('xn--l-7sbq6ba.com', ['apple.com'], 'apple.com');          // Cyrillic а р р е
flags('xn--mple-43d3a6i.com', ['example.com'], 'example.com');   // Cyrillic е х а
flags('xn--rnicrsft-rbhb.com', ['microsoft.com'], 'microsoft.com'); // rn→m + Cyrillic о
flags('xn--g00gl-3we.com', ['google.com'], 'google.com');        // 0→o + Cyrillic е
clean('xn--r8jz45g.com', ['apple.com']);                         // non-confusable IDN

console.log('confusables skeleton on non-punycode labels');
flags('g00g1e.com', ['google.com'], 'google.com');               // ASCII 0→o, 1→l (3 edits)
flags('rnicr0s0ft.com', ['microsoft.com'], 'microsoft.com');     // rn→m + 0→o (4 edits)
flags('аррlе.com', ['apple.com'], 'apple.com'); // raw-Unicode Cyrillic а р р е (4 edits)
flags('g00g1e.com', ['xn--ggle-55da.com'], 'xn--ggle-55da.com');  // reference is punycode (Cyrillic оо)

console.log('country second-level suffixes missing from MULTI_PART_TLDS');
flags('maybannk.com.my', ['maybank.com.my'], 'maybank.com.my');  // must not collapse to com.my
clean('maybank.com.my', ['maybank.com.my']);
clean('online.maybank.com.my', ['maybank.com.my']);              // same org via subdomain
flags('paypal.com.co', ['paypal.com'], 'paypal.com');            // TLD swap across a country SLD
clean('acme.com.my', ['globex.com.my']);                         // unrelated orgs under com.my

console.log('multiple references: returns the matching one');
flags('examp1e.com', ['acme.org', 'example.com'], 'example.com');
flags('acme.net', ['example.com', 'acme.org'], 'acme.org');
clean('example.com', ['example.com', 'examp1e.com']);           // exact match wins: never flagged

console.log('input edge cases');
clean('', ['example.com']);
clean('a.example.co.uk', ['b.example.co.uk']);                    // same root via multi-part TLD
flags('example.co', ['mail.example.com'], 'example.com');         // reference given as a subdomain
flags('example.co', [null, '', 'example.com'], 'example.com');   // falsy references ignored
flags('micorsoft.com', ['microsoft.com'], 'microsoft.com');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
