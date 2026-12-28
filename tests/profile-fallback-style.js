/**
 * Tests the .gsi-profile-fallback styling in src/styles.css: the generic
 * avatar glyph shown when the sender has no real Gmail photo. It must match
 * .gsi-profile-img's 20x20 round footprint, use a grey glyph, and get the
 * same blue hover border inside .gsi-profile-link.
 * Run: node tests/profile-fallback-style.js
 */

const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles.css'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`  FAIL ${name}`); }
}

// Returns the declaration body of the first rule whose selector list
// contains `selector` exactly (comma-separated selectors are split).
function ruleBody(selector) {
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css)) !== null) {
    const selectors = m[1].split(',').map(s => s.replace(/\/\*[\s\S]*?\*\//g, '').trim());
    if (selectors.includes(selector)) return m[2];
  }
  return null;
}

function decl(body, prop) {
  if (!body) return null;
  const m = body.match(new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*([^;]+)`));
  return m ? m[1].trim() : null;
}

const base = ruleBody('#gsi-banner .gsi-profile-fallback');
check('#gsi-banner .gsi-profile-fallback rule exists', base !== null);
check('width is 20px', decl(base, 'width') === '20px');
check('height is 20px', decl(base, 'height') === '20px');
check('round (border-radius 50%)', decl(base, 'border-radius') === '50%');
check('does not shrink in the strip', decl(base, 'flex-shrink') === '0');
check('border matches .gsi-profile-img', decl(base, 'border') === decl(ruleBody('#gsi-banner .gsi-profile-img'), 'border'));
check('glyph is grey (#5f6368)', /#5f6368/i.test(decl(base, 'color') || ''));
check('glyph is centered', decl(base, 'align-items') === 'center' && decl(base, 'justify-content') === 'center');

const hover = ruleBody('#gsi-banner .gsi-profile-link:hover .gsi-profile-fallback');
check('hover rule exists under .gsi-profile-link', hover !== null);
check('hover border color matches .gsi-profile-img hover',
  decl(hover, 'border-color') === decl(ruleBody('#gsi-banner .gsi-profile-link:hover .gsi-profile-img'), 'border-color'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
