/**
 * Documentation checks for the original-sender strip gate and verdict cap
 * (issue #87). Structural facts only (identifiers, file names, the cap's
 * fixed tooltip text), no phrase-level wording, so copy edits do not break
 * the suite.
 * Run: node tests/docs-original-sender-strip.js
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

const CAP_TEXT = 'Relay trusted, sender unverified';

const claude = read('CLAUDE.md');
const readme = read('README.md');
const claudeLines = claude.split('\n');

// Architecture tree lists the issue #87 tests
for (const f of ['original-sender-strip-gating.js', 'docs-original-sender-strip.js']) {
  check(claude.includes('tests/' + f) || claude.includes('── ' + f), `CLAUDE.md architecture tree lists tests/${f}`);
}

// Banner Layout: the strip swap to X-Original-Sender is gated on listForwarded
const viaRow = claudeLines.find(l => /^\|\s*Via badge\s*\|/.test(l)) || '';
check(/listForwarded/.test(viaRow), 'CLAUDE.md Via badge row names the listForwarded gate');

const fallbackRow = claudeLines.find(l => /^\|\s*Profile fallback\s*\|/.test(l)) || '';
check(/original-sender/i.test(fallbackRow) && /listForwarded/.test(fallbackRow),
  'CLAUDE.md Profile fallback row says the original-sender path runs only when listForwarded');

// Unverified claim stays visible when the strip does not swap
check(claudeLines.some(l => /X-Original-Sender|claimedOriginalSender/.test(l) && /listForwarded/.test(l) && /unverified/i.test(l) && /strip/i.test(l)),
  'CLAUDE.md documents the unverified original-sender claim label on the strip when not listForwarded');

// Verdict cap
const capLines = claudeLines.filter(l => l.includes(CAP_TEXT));
check(capLines.length > 0, `CLAUDE.md names the "${CAP_TEXT}" verdict cap`);
check(capLines.some(l => /caution/i.test(l) && /listForwarded/.test(l)),
  'CLAUDE.md verdict cap line says trusted is capped at caution when not listForwarded');
check(capLines.some(l => /reviewVerdicts/.test(l)) || claudeLines.some(l => /reviewVerdicts/.test(l) && /original[- ]sender/i.test(l)),
  'CLAUDE.md says reviewVerdicts() sees the capped verdict');

// README: sender safety evaluation (Mailing List / Google Groups section)
const groupsStart = readme.search(/^#{2,3} .*Mailing List \/ Google Groups/m); // the heading, not the table-of-contents link
const afterGroups = groupsStart >= 0 ? readme.slice(groupsStart) : '';
const nextHeading = afterGroups.slice(1).search(/\n#{2,3} /);
const groupsSection = nextHeading >= 0 ? afterGroups.slice(0, nextHeading + 1) : afterGroups;
check(groupsSection.length > 0, 'README has the Mailing List / Google Groups section');

const stripParas = groupsSection.split(/\n\s*\n/).filter(p => !/^\*\*AI scoring/.test(p.trim()));
check(stripParas.some(p => /list-forwarded|listForwarded/i.test(p) && /logo/i.test(p) && /domain/i.test(p)),
  'README says the banner swaps to the original sender domain/logo only for list-forwarded mail');
check(stripParas.some(p => /X-Original-Sender/.test(p) && /unverified/i.test(p)),
  'README says a non-list-forwarded X-Original-Sender claim is shown as unverified');
check(groupsSection.includes(CAP_TEXT) && /Caution/.test(groupsSection),
  `README documents the "${CAP_TEXT}" cap at Caution`);

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
