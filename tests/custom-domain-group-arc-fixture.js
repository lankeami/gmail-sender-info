/**
 * Structural checks for tests/fixtures/custom-domain-group-arc.eml (#94):
 * a header-only copy of a real Workspace custom-domain Google Group message
 * (group@example-org.com relaying noreply@notify.cloudflare.com). Every
 * organisation-identifying value is replaced with a placeholder: the
 * recipient's organisation domain is example-org.com, the group is
 * group@example-org.com, and group ids, hashes, encrypted forwarding blobs,
 * bounce tokens and the subject are neutralised. The redaction checks never
 * spell out the original values: they allowlist the domains that may appear.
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

// Redaction: every address and domain-like token must be on an allowlisted
// domain, so a real organisation value cannot slip back in without naming it.
const ALLOWED_DOMAINS = ['example-org.com', 'notify.cloudflare.com', 'cloudflare-smtp.com', 'cloudflare.com',
  'google.com', 'googlegroups.com', 'groups.google.com', 'knowledge.workspace.google.com', 'mx.google.com', '1e100.net'];
const allowed = d => ALLOWED_DOMAINS.some(a => d === a || d.endsWith('.' + a));
const addrDomains = [...raw.matchAll(/[A-Za-z0-9._%+=-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g)].map(m => m[1].toLowerCase());
const badAddr = [...new Set(addrDomains.filter(d => !allowed(d)))];
check(badAddr.length === 0, `every address is on an allowlisted domain (${badAddr.length} not)`);
const hostTokens = [...raw.matchAll(/\b(?:d|darn|dara|header\.i|header\.from|smtp\.mailfrom|fromdomain|spfdomain|dkdomain)=@?([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)].map(m => m[1].toLowerCase());
const badHost = [...new Set(hostTokens.filter(d => !allowed(d)))];
check(badHost.length === 0, `every d= / header.from= / mailfrom= domain is allowlisted (${badHost.length} not)`);
const urlHosts = [...raw.matchAll(/https?:\/\/[^\s>]+/g)].map(m => m[0]);
check(urlHosts.every(u => /^https:\/\/(groups\.google\.com\/a\/example-org\.com\/|knowledge\.workspace\.google\.com\/)/.test(u)),
  'URLs name only the placeholder organisation');
check(first('delivered-to') === 'user@example-org.com', 'Delivered-To is the placeholder user@example-org.com');
check(/for <user@example-org\.com>/.test(raw), 'Received "for <...>" clause uses the placeholder');
check(all('x-forwarded-encrypted').length === 0, 'X-Forwarded-Encrypted blobs are dropped');
check(/^1{12}$/.test(first('x-google-group-id') || ''), 'X-Google-Group-Id is the placeholder 111111111111');
check(/h="A+=="/.test(first('x-beenthere') || ''), 'X-BeenThere group hash is neutralised');
check(first('subject') === '[Incident] Example notification', 'Subject is a neutral placeholder');
check(!/bnc[A-Za-z0-9]{20,}/i.test(raw), 'Groups bounce (SRS) tokens are neutralised');
const rt = (raw.replace(/\r?\n[ \t]+/g, '').match(/\brt=([A-Za-z0-9+/=]+);/) || [])[1];
check(!!rt && Buffer.from(rt, 'base64').toString() === '<group@example-org.com>', 'DKIM2-Signature rt= decodes to the placeholder group address');

// Structure the #94 gate relies on
check(/^group@example-org\.com$|<group@example-org\.com>/.test(first('from') || ''),
  'From is the custom-domain group address group@example-org.com');
check(/via group"/.test(first('from') || ''), 'From display name is "\'Cloudflare\' via group"');
check(first('x-original-sender') === 'noreply@notify.cloudflare.com', 'X-Original-Sender is noreply@notify.cloudflare.com');
check(/<noreply@notify\.cloudflare\.com>/.test(first('reply-to') || ''), 'Reply-To is noreply@notify.cloudflare.com');
check(!!first('x-google-group-id'), 'X-Google-Group-Id is present');

const topAr = first('authentication-results') || '';
check(all('authentication-results').length === 1, 'exactly one Authentication-Results header');
check(/dmarc=pass\b[^;]*header\.from=example-org\.com/.test(topAr), 'topmost Authentication-Results: envelope dmarc=pass for example-org.com');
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
