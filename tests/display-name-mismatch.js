/**
 * Assertions for display-name mismatch detection (issue #79, thread participants).
 * displayNameMismatch(name, email) flags a display name that contains an email
 * address or a `something.tld` domain whose root domain differs from the actual
 * address's root domain. A plain personal name is never flagged.
 *
 * Returns null when there is no mismatch, otherwise
 * { claimedDomain, actualDomain } (both root domains, lowercase).
 *
 * Extracts the helpers from src/content.js at runtime so the tests exercise
 * the shipped code. Run: node tests/display-name-mismatch.js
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
  if (end === -1) throw new Error(`Unterminated ${name}`);
  return source.slice(start, end + 3);
}

// eval is safe here: input is this repo's own committed source.
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
let displayNameMismatch;
try {
  displayNameMismatch = new Function(
    [extractConst(src, 'MULTI_PART_TLDS'), extractFunction(src, 'getRootDomain'), extractFunction(src, 'displayNameMismatch')].join('\n') +
    '\nreturn displayNameMismatch;'
  )();
} catch (err) {
  console.log(`  FAIL: could not load displayNameMismatch from src/content.js — ${err.message}`);
  console.log('\n0 passed, 1 failed');
  process.exit(1);
}

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

function flags(name, email, claimed, actual) {
  const r = displayNameMismatch(name, email);
  assert(`flags ${JSON.stringify(name)} <${email}>`,
    r && r.claimedDomain === claimed && r.actualDomain === actual, r);
}

function clean(name, email) {
  const r = displayNameMismatch(name, email);
  assert(`does not flag ${JSON.stringify(name)} <${email}>`, r === null, r);
}

console.log('address in name');
flags('ceo@company.com', 'x@evil.com', 'company.com', 'evil.com');
flags('"ceo@company.com"', 'x@evil.com', 'company.com', 'evil.com');
flags('John Smith (john@acme.com)', 'john@acme-mail.net', 'acme.com', 'acme-mail.net');
flags('billing@mail.paypal.com', 'service@paypa1.io', 'paypal.com', 'paypa1.io');
flags('CEO@Company.COM', 'x@Evil.com', 'company.com', 'evil.com');
clean('john@acme.com', 'john@acme.com');
clean('John Smith (john@acme.com)', 'john.smith@mail.acme.com');
clean('CEO@Company.COM', 'ceo@company.com');

console.log('domain in name');
flags('PayPal Support paypal.com', 'a@evil.io', 'paypal.com', 'evil.io');
flags('Accounts | secure.chase.com', 'alerts@chase-secure.net', 'chase.com', 'chase-secure.net');
flags('acme.co.uk billing', 'x@other.co.uk', 'acme.co.uk', 'other.co.uk');
flags('Microsoft.com Team', 'no-reply@ms-support.xyz', 'microsoft.com', 'ms-support.xyz');
clean('Support | mail.paypal.com', 'noreply@paypal.com');
clean('Jane at acme.co.uk', 'jane@sub.acme.co.uk');
clean('GitHub (github.com)', 'noreply@github.com');

console.log('plain personal names untouched');
clean('Jane Doe', 'jane@evil.com');
clean('Dr. Jane Doe', 'jane@evil.com');
clean("O'Brien, Pat", 'pat@evil.com');
clean('Pat Smith Jr.', 'pat@evil.com');
clean('A.J. Smith', 'aj@evil.com');
clean('J.R.R. Tolkien', 'jrr@evil.com');
clean('Mary-Kate Olsen', 'mk@evil.com');
clean('St. Louis Office', 'office@evil.com');
clean('José Álvarez', 'jose@evil.com');
clean('Acme Inc.', 'hello@evil.com');
clean('john.smith', 'john@acme.com');
clean('jane.doe', 'jane@acme.com');
clean('Jane.Doe (Finance)', 'jane@acme.com');
clean('mary.ann.lee', 'mary@acme.com');

console.log('missing input');
clean('', 'x@evil.com');
clean(null, 'x@evil.com');
clean(undefined, 'x@evil.com');
clean('ceo@company.com', '');
clean('ceo@company.com', null);
clean('ceo@company.com', 'not-an-address');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
