/**
 * Documentation checks for thread participants (issue #79, spec
 * docs/superpowers/specs/2026-12-29-thread-participants-design.md, step 8).
 * Verifies the spec and sketch are in the branch, CLAUDE.md documents the
 * people chip / org list / INTRO line and lists every test file, and README
 * plus docs/privacy-policy.html say recipient root domains are looked up at
 * dns.google (MX) and that the print view is fetched.
 * Run: node tests/docs-thread-participants.js
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let failures = 0;
let passes = 0;
function check(cond, msg) {
  if (cond) { passes++; } else { failures++; console.error('FAIL: ' + msg); }
}

// Spec + sketch checked into this branch
const specDir = 'docs/superpowers/specs';
check(fs.existsSync(path.join(root, specDir, '2026-12-29-thread-participants-design.md')), 'spec markdown is in docs/superpowers/specs');
const sketch = path.join(root, specDir, '2026-12-29-thread-participants-sketch.png');
check(fs.existsSync(sketch) && fs.statSync(sketch).size > 0, 'sketch png is in docs/superpowers/specs');
if (fs.existsSync(sketch)) {
  const sig = fs.readFileSync(sketch).subarray(0, 8);
  check(sig.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'sketch is a real PNG');
}

// CLAUDE.md
const claude = read('CLAUDE.md');
for (const cls of ['.gsi-people-chip', '.gsi-people-chip-ok', '.gsi-people-chip-warn', '.gsi-people-chip-fail',
  '.gsi-people-chip-loading', '.gsi-people-list', '.gsi-people-row', '.gsi-people-status', '.gsi-people-domain',
  '.gsi-people-names', '.gsi-people-facts', '.gsi-intro-tag']) {
  check(claude.includes('`' + cls), `CLAUDE.md documents ${cls}`);
}
for (const state of ['verified', 'failed', 'sender-unchecked', 'unverified-sender', 'domain-only', 'flagged', 'own']) {
  check(claude.includes('`' + state + '`'), `CLAUDE.md documents row state ${state}`);
}
for (const fn of ['checkThreadParticipants', 'getThreadMessageIds', 'fetchThreadParticipants', 'buildThreadParticipants',
  'groupByOrg', 'classifyOrg', 'findLookalike', 'displayNameMismatch', 'threadCache', 'checkDomainMx',
  'checkExpandedMessages', 'peopleWarning', 'verifiedSenders']) {
  check(claude.includes(fn), `CLAUDE.md mentions ${fn}`);
}
check(/action:\s*'checkDomain'/.test(claude), "CLAUDE.md Message Protocol documents { action: 'checkDomain' }");
check(/gsi-fetch-thread-participants/.test(claude), 'CLAUDE.md Message Protocol documents gsi-fetch-thread-participants');
check(/view=pt/.test(claude), 'CLAUDE.md mentions the print view (view=pt)');
check(/thread:\s*\{\s*verifiedSenders/.test(claude), 'CLAUDE.md gsi-analyze-email shape includes thread context');
for (const f of fs.readdirSync(path.join(root, 'tests')).filter(n => n.endsWith('.js'))) {
  check(claude.includes(f), `CLAUDE.md architecture tree lists tests/${f}`);
}

// README
const readme = read('README.md');
check(/recipient root domains?/i.test(readme) && /MX/.test(readme), 'README says recipient root domains get MX lookups');
check(/view=pt/.test(readme), 'README External Services lists the Gmail print view');
check(/### \d+\. Thread Participants/.test(readme), 'README has a Thread Participants evaluation section');
check(/lookalike/i.test(readme) && /display name/i.test(readme), 'README explains lookalike and display-name checks');
check(/no new permissions/i.test(readme) || /existing `?https:\/\/dns\.google/i.test(readme), 'README says no new permission is needed');

// Privacy policy
const privacy = read('docs/privacy-policy.html');
check(/recipient/i.test(privacy) && /MX/.test(privacy), 'privacy policy says recipient domains get MX lookups');
check(/never sent|are not sent|not sent/i.test(privacy) && /address/i.test(privacy), 'privacy policy says addresses are not sent');
check(/print view/i.test(privacy), 'privacy policy mentions the Gmail print view fetch');

console.log(`${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
