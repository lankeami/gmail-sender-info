/**
 * Documentation checks for the Workspace custom-domain Google Group ARC path
 * (issue #94). Structural facts only (identifiers, file names, header tags),
 * no phrase-level wording, so copy edits do not break the suite.
 * Run: node tests/docs-custom-domain-group-arc.js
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
const claudeLines = claude.split('\n');

// Architecture tree: each #94 file listed exactly once
const treeLines = claudeLines.filter(l => /^[│ ]*[├└]── /.test(l));
for (const f of ['custom-domain-group-arc.js', 'custom-domain-group-arc-fixture.js', 'custom-domain-group-arc.eml', 'docs-custom-domain-group-arc.js']) {
  const n = treeLines.filter(l => l.includes('── ' + f + ' ')).length;
  check(n === 1, `CLAUDE.md architecture tree lists ${f} exactly once (found ${n})`);
}

// original-sender-gating.js entry no longer says a custom-domain Group always scores the envelope
const gatingLine = treeLines.find(l => l.includes('── original-sender-gating.js')) || '';
check(!/custom-domain Group scores the envelope/.test(gatingLine) || /\bARC\b/.test(gatingLine),
  'CLAUDE.md original-sender-gating.js entry reflects the Google ARC path');

// original-sender-strip-gating.js entry: the cap applies only without ARC proof,
// and it lists the ARC-proof cases (b3/b4) and the real-fixture runs (g/g2)
const stripLine = treeLines.find(l => l.includes('── original-sender-strip-gating.js')) || '';
check(/\bARC\b/.test(stripLine), 'CLAUDE.md original-sender-strip-gating.js entry mentions the Google ARC path');
check(/\(b3\)/.test(stripLine) && /\(b4\)/.test(stripLine), 'CLAUDE.md original-sender-strip-gating.js entry lists the (b3)/(b4) ARC cases');
check(/\(g\)/.test(stripLine) && /\(g2\)/.test(stripLine), 'CLAUDE.md original-sender-strip-gating.js entry lists the (g)/(g2) fixture runs');

// Review hardening: AAR cross-check, instance cap and shared header lookup
check(/ARC-Authentication-Results/.test(read('CLAUDE.md').split('\n').find(l => l.includes("type: 'gsi-analyze-email'")) || '')
  && /ARC_MAX_INSTANCE/.test(claude) && /headerValues\(\)/.test(claude),
  'CLAUDE.md documents the ARC-Authentication-Results cross-check, ARC_MAX_INSTANCE and headerValues()');
check(/ARC-Authentication-Results` with `i=N`/.test(readme), 'README requires Google\'s ARC-Authentication-Results with i=N');
check(/extractTransitive/.test(claude), 'CLAUDE.md lists the shared extractTransitive helper');

// Message Protocol: listForwarded description names the ARC path
const protoLine = claudeLines.find(l => l.includes("type: 'gsi-analyze-email'")) || '';
check(/parseGoogleArcProof\(\)/.test(protoLine), 'Message Protocol listForwarded names parseGoogleArcProof()');
check(/arc=pass/.test(protoLine) && /fromdomain/.test(protoLine), 'Message Protocol listForwarded describes arc=pass ... fromdomain=D');
check(/ARC-Seal/.test(protoLine) && /d=google\.com/.test(protoLine), 'Message Protocol listForwarded requires the ARC-Seal i=N signed d=google.com');
check(!/custom-domain Groups fail closed\./.test(protoLine), 'Message Protocol no longer says custom-domain Groups always fail closed');

// Via badge row
const viaRow = claudeLines.find(l => /^\|\s*Via badge\s*\|/.test(l)) || '';
check(/\bARC\b/.test(viaRow) && /custom-domain/i.test(viaRow), 'Via badge row covers custom-domain Groups via Google ARC');

// Original-sender verdict cap
const capLine = claudeLines.find(l => l.startsWith('**Original-sender verdict cap')) || '';
check(/\bARC\b/.test(capLine) && /#94|parseGoogleArcProof/.test(capLine), 'Original-sender verdict cap section covers the ARC path (#94)');

// README: Mailing List / Google Groups section
const groupsStart = readme.search(/^#{2,3} .*Mailing List \/ Google Groups/m);
const afterGroups = groupsStart >= 0 ? readme.slice(groupsStart) : '';
const nextHeading = afterGroups.slice(1).search(/\n#{2,3} /);
const groupsSection = nextHeading >= 0 ? afterGroups.slice(0, nextHeading + 1) : afterGroups;
check(/arc=pass/.test(groupsSection), 'README Groups section describes arc=pass');
check(/ARC-Seal/.test(groupsSection) && /d=google\.com/.test(groupsSection), 'README Groups section requires a d=google.com ARC-Seal');
check(/X-Google-Group-Id/.test(groupsSection) && /fromdomain/.test(groupsSection), 'README Groups section names X-Google-Group-Id and fromdomain');
check(!/Groups on a custom domain cannot be told apart/.test(groupsSection), 'README no longer says custom-domain Groups always fail closed');

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
