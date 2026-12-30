/**
 * Tests that the thread participants chip cannot push the banner strip past
 * its container (issue #81, Track C). In src/styles.css the chip must be able
 * to shrink and truncate with an ellipsis, the strip row must wrap or be
 * capped to its container, and the expand arrow must never shrink away.
 * Because the chip text may be truncated, the chip-building code in
 * src/content.js must set a title carrying the full participant text.
 * Run: node tests/people-chip-style.js
 */

const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles.css'), 'utf8');
const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`  FAIL ${name}`); }
}

// Returns the merged declaration bodies of every rule whose selector list
// contains `selector` exactly (comma-separated selectors are split).
function ruleBody(selector) {
  const re = /([^{}]+)\{([^{}]*)\}/g;
  const bodies = [];
  let m;
  while ((m = re.exec(css)) !== null) {
    const selectors = m[1].replace(/\/\*[\s\S]*?\*\//g, '').split(',').map(s => s.trim());
    if (selectors.includes(selector)) bodies.push(m[2]);
  }
  return bodies.length ? bodies.join(';') : null;
}

// Last declaration of `prop` wins, as in the cascade.
function decl(body, prop) {
  if (!body) return null;
  const re = new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*([^;]+)`, 'g');
  let m;
  let last = null;
  while ((m = re.exec(body)) !== null) last = m[1].trim();
  return last;
}

// --- .gsi-people-chip: shrinks and truncates ---
const chip = ruleBody('.gsi-people-chip');
check('.gsi-people-chip rule exists', chip !== null);
check('chip has min-width: 0', decl(chip, 'min-width') === '0');
check('chip has overflow: hidden', decl(chip, 'overflow') === 'hidden');
check('chip has text-overflow: ellipsis', decl(chip, 'text-overflow') === 'ellipsis');
check('chip has white-space: nowrap', decl(chip, 'white-space') === 'nowrap');
// Effective flex-shrink: an explicit flex-shrink wins, else the 2nd value of
// the flex shorthand (flex: none means 0 0 auto).
const flexShrink = (() => {
  const explicit = decl(chip, 'flex-shrink');
  if (explicit) return explicit;
  const flex = decl(chip, 'flex');
  if (!flex) return '1';
  if (flex === 'none') return '0';
  const parts = flex.split(/\s+/);
  return parts.length >= 2 && /^\d/.test(parts[1]) ? parts[1] : '1';
})();
check('chip is allowed to shrink (effective flex-shrink is not 0)', flexShrink !== '0' && Number(flexShrink) > 0);
check('chip uses flex: 0 1 auto', decl(chip, 'flex') === '0 1 auto');

// --- .gsi-strip-row: cannot exceed its container ---
const row = ruleBody('.gsi-strip-row');
check('.gsi-strip-row rule exists', row !== null);
const wraps = decl(row, 'flex-wrap') === 'wrap';
const capped = decl(row, 'min-width') === '0' && decl(row, 'max-width') === '100%';
check('strip row wraps (flex-wrap: wrap) or is capped (min-width: 0 and max-width: 100%)', wraps || capped);

// --- .gsi-strip-expand: never shrinks ---
const expand = ruleBody('.gsi-strip-expand');
check('.gsi-strip-expand rule exists', expand !== null);
check('expand arrow has flex-shrink: 0', decl(expand, 'flex-shrink') === '0');

// --- content.js: chip title carries the full participant text ---
const start = js.indexOf('function renderPeople(');
check('renderPeople() exists in src/content.js', start !== -1);
const rest = start === -1 ? '' : js.slice(start);
const next = rest.slice(1).search(/\n {2}(?:async\s+)?function\s/);
const renderBody = next === -1 ? rest : rest.slice(0, next + 1);
check('renderPeople sets chip.title from the full label text',
  /chip\.title\s*=\s*[^;]*\blabel\b/.test(renderBody));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
