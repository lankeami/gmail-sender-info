/**
 * Structural checks for tests/fixtures/custom-domain-group-arc.eml (#94):
 * a header-only copy of a real Workspace custom-domain Google Group message
 * (tech-accounts@bollandbranch.com relaying noreply@notify.cloudflare.com),
 * with the personal Delivered-To address redacted.
 *
 * Run: node tests/custom-domain-group-arc-fixture.js
 */
const fs = require('fs');
const path = require('path');

let failures = 0;
function check(cond, msg) {
  if (cond) { console.log('  ok   ' + msg); }
  else { failures++; console.log('  FAIL ' + msg); }
}

const fixturesDir = path.join(__dirname, 'fixtures');
const file = path.join(fixturesDir, 'custom-domain-group-arc.eml');

check(fs.existsSync(file), 'tests/fixtures/custom-domain-group-arc.eml exists');
if (!fs.existsSync(file)) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}

check(fs.readdirSync(fixturesDir).every(n => !n.endsWith('.js')),
  'tests/fixtures/ holds no .js file (CI runs tests/*.js only, fixtures are data)');

const raw = fs.readFileSync(file, 'utf8');
const text = raw.replace(/\r\n/g, '\n');
const blank = text.search(/\n\n/);
const headerBlock = blank === -1 ? text : text.slice(0, blank);
const afterHeaders = blank === -1 ? '' : text.slice(blank + 2);

check(afterHeaders.trim() === '', 'fixture is headers only: nothing after the first empty line');

// Unfold headers into [name, value] pairs, in order.
const headers = [];
for (const line of headerBlock.split('\n')) {
  if (/^[ \t]/.test(line) && headers.length) headers[headers.length - 1][1] += ' ' + line.trim();
  else {
    const m = line.match(/^([!-9;-~]+):\s*(.*)$/);
    check(!!m, `header line parses: ${line.slice(0, 40)}`);
    if (m) headers.push([m[1].toLowerCase(), m[2]]);
  }
}
const all = name => headers.filter(h => h[0] === name).map(h => h[1]);
const first = name => all(name)[0];

// Redaction
check(!/jay@bollandbranch\.com/i.test(raw), 'personal Delivered-To address is redacted everywhere');
check(first('delivered-to') === 'user@example-org.com', 'Delivered-To is the placeholder user@example-org.com');
check(/for <user@example-org\.com>/.test(raw), 'Received "for <...>" clause uses the placeholder');

// Structure the #94 gate relies on
check(/^tech-accounts@bollandbranch\.com$|<tech-accounts@bollandbranch\.com>/.test(first('from') || ''),
  'From is the custom-domain group address tech-accounts@bollandbranch.com');
check(/via tech-accounts/.test(first('from') || ''), 'From display name is "\'Cloudflare\' via tech-accounts"');
check(first('x-original-sender') === 'noreply@notify.cloudflare.com', 'X-Original-Sender is noreply@notify.cloudflare.com');
check(/<noreply@notify\.cloudflare\.com>/.test(first('reply-to') || ''), 'Reply-To is noreply@notify.cloudflare.com');
check(!!first('x-google-group-id'), 'X-Google-Group-Id is present');

const topAr = first('authentication-results') || '';
check(all('authentication-results').length === 1, 'exactly one Authentication-Results header');
check(/dmarc=pass\b[^;]*header\.from=bollandbranch\.com/.test(topAr), 'topmost Authentication-Results: envelope dmarc=pass for bollandbranch.com');
check(/arc=pass \(i=2 [^)]*dmarc=pass fromdomain=notify\.cloudflare\.com\)/.test(topAr),
  'topmost Authentication-Results: arc=pass (i=2 ... dmarc=pass fromdomain=notify.cloudflare.com)');

for (const i of [1, 2, 3]) {
  const seal = all('arc-seal').find(v => new RegExp(`(^|;)\\s*i=${i}\\s*;`).test(v));
  check(!!seal, `ARC-Seal i=${i} present`);
  check(!!seal && /(^|;)\s*d=google\.com\s*;/.test(seal), `ARC-Seal i=${i} is signed d=google.com`);
  check(all('arc-message-signature').some(v => new RegExp(`^i=${i};`).test(v)), `ARC-Message-Signature i=${i} present`);
  check(all('arc-authentication-results').some(v => new RegExp(`^i=${i};`).test(v)), `ARC-Authentication-Results i=${i} present`);
}

console.log(`\n${failures} failure(s)`);
process.exit(failures ? 1 : 0);
