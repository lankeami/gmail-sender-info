/**
 * Documentation checks for issue #90: CLAUDE.md's BCC detection and Reply-To
 * mismatch text, and README's header-block-only parsing, must say
 * that both the raw-headers path (parseRecipientHeaders()) and the HTML path
 * (page-fetch.js firstHeader()) keep the first occurrence of each recipient
 * header, so Gmail's prepended Delivered-To wins.
 * Structural facts only (identifiers, rule keywords), no phrase-level wording.
 * Run: node tests/docs-recipient-first-wins.js
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let failures = 0;
let passes = 0;
function check(cond, msg) {
  if (cond) { passes++; console.log('  PASS: ' + msg); } else { failures++; console.log('  FAIL: ' + msg); }
}

const claude = read('CLAUDE.md');

check(claude.includes('docs-recipient-first-wins.js'), 'CLAUDE.md architecture tree lists tests/docs-recipient-first-wins.js');

const bcc = claude.split('\n').find(l => l.startsWith('**BCC detection:**')) || '';
check(bcc.length > 0, 'CLAUDE.md has a **BCC detection:** paragraph');
check(/first[- ]occurrence/i.test(bcc), 'BCC detection text states first-occurrence-wins');
check(/raw[- ]headers? path|raw path/i.test(bcc) && /HTML path/.test(bcc) && /both (the )?(raw|paths)/i.test(bcc),
  'BCC detection text applies first-occurrence-wins to both the raw and HTML paths');
check(bcc.includes('parseRecipientHeaders()') && bcc.includes('firstHeader()'),
  'BCC detection text names parseRecipientHeaders() (raw) and firstHeader() (HTML)');
check(/prepend/i.test(bcc) && /Delivered-To/.test(bcc),
  'BCC detection text says the Gmail-prepended Delivered-To wins');
check(!/first occurrence wins\), mirroring `parseRecipientHeaders\(\)`/.test(bcc),
  'BCC detection text no longer claims HTML-path first-wins only by mirroring parseRecipientHeaders()');

const replyTo = claude.split('\n').find(l => l.startsWith('**Reply-To mismatch detection:**')) || '';
check(replyTo.length > 0, 'CLAUDE.md has a **Reply-To mismatch detection:** paragraph');
check(/first[- ]occurrence/i.test(replyTo) && /both (the )?(raw|paths)/i.test(replyTo),
  'Reply-To mismatch text states first-occurrence-wins on both paths');
check(replyTo.includes('parseRecipientHeaders()') && replyTo.includes('firstHeader()'),
  'Reply-To mismatch text names parseRecipientHeaders() (raw) and firstHeader() (HTML)');

const readme = read('README.md');
const hbo = readme.split('\n').find(l => l.startsWith('**Header-block-only parsing:**')) || '';
check(hbo.length > 0, 'README has a **Header-block-only parsing:** paragraph');
check(/first occurrence/i.test(hbo) && /both/i.test(hbo),
  'README header-block-only parsing states both paths keep the first occurrence');
check(/prepend/i.test(hbo) && /Delivered-To/.test(hbo),
  'README header-block-only parsing says the Gmail-prepended Delivered-To wins');
check(!/mirroring/i.test(bcc + replyTo + hbo),
  'No doc paragraph claims one path mirrors the other parser');

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
