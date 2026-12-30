/**
 * Documentation checks for the live-Gmail fixes (issue #81).
 * Structural facts only (identifiers, file names, rule keywords), no
 * phrase-level wording, so copy edits do not break the suite.
 * Run: node tests/docs-live-gmail-fixes.js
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
const readme = read('README.md');

// Architecture tree lists the issue #81 tests
for (const f of ['print-view-trusted-types.js', 'banner-message-id.js', 'people-chip-style.js', 'docs-live-gmail-fixes.js']) {
  check(claude.includes(f), `CLAUDE.md architecture tree lists tests/${f}`);
}

// Trusted Types rule for MAIN-world HTML parsing
check(/Trusted Types/.test(claude) && claude.includes('gsi-print-view') && claude.includes('trustedTypes.createPolicy'),
  'CLAUDE.md has a Trusted Types rule naming the gsi-print-view policy and trustedTypes.createPolicy');
check(/MAIN[- ]world HTML parsing/i.test(claude), 'CLAUDE.md states the rule for MAIN-world HTML parsing');

// Banner message id resolution
const midSections = [];
for (let i = claude.indexOf('getMessageId('); i >= 0; i = claude.indexOf('getMessageId(', i + 1)) {
  midSections.push(claude.slice(i, i + 1200));
}
const midSection = midSections.find(t => /\.gD\[email\]/.test(t) && /exactly one/i.test(t) && /data-legacy-message-id/.test(t)) || '';
check(/\.gD\[email\]/.test(midSection) && /exactly one/i.test(midSection) && /case-insensitive/i.test(midSection) && /Caution/.test(midSection),
  'CLAUDE.md documents getMessageId(): case-insensitive .gD[email] container, fallback only with exactly one message, else Caution');
check(/data-legacy-message-id/.test(midSection), 'CLAUDE.md getMessageId docs name data-legacy-message-id');

// gsi-analyze-email protocol names the withheld-body flag
const analyzeLine = claude.split('\n').find(l => l.includes("type: 'gsi-analyze-email'")) || '';
check(/isEmptyBody, bodyUnavailable/.test(analyzeLine), 'CLAUDE.md gsi-analyze-email protocol lists bodyUnavailable');

// People chip shrink/ellipsis/title
check(/gsi-people-chip[^\n]*text-overflow: ellipsis[^\n]*title/.test(claude), 'CLAUDE.md documents chip ellipsis and title');

// README: participant fetching and verdict sourcing
check(/Trusted Types/.test(readme) && readme.includes('gsi-print-view'), 'README explains the gsi-print-view Trusted Types policy for the print view');
check(/latest expanded/i.test(readme) && /Use Caution/.test(readme), 'README says which message the verdict is read from (latest expanded sender, else Use Caution)');

// CHANGELOG keeps its history: the changelog hook prepends, never rewrites
const changelog = read('CHANGELOG.md');
check(changelog.startsWith('# Changelog\n'), 'CHANGELOG.md starts with the # Changelog heading');
check(changelog.includes('(#79)') && changelog.includes('(#75)'), 'CHANGELOG.md still holds entries older than #81 (#79, #75)');
check(changelog.includes('(#81)'), 'CHANGELOG.md records the #81 commits');

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
