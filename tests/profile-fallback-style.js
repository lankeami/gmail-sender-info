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

// The fallback IS the .gsi-profile-link, so hover must target the link itself;
// a descendant selector (.gsi-profile-link:hover .gsi-profile-fallback) never matches.
const hover = ruleBody('#gsi-banner .gsi-profile-link.gsi-profile-fallback:hover');
check('hover rule targets the fallback link itself', hover !== null);
check('no dead descendant hover selector',
  ruleBody('#gsi-banner .gsi-profile-link:hover .gsi-profile-fallback') === null);
check('no dead svg rule (glyph is a text span)',
  ruleBody('#gsi-banner .gsi-profile-fallback svg') === null);
check('hover border color matches .gsi-profile-img hover',
  decl(hover, 'border-color') === decl(ruleBody('#gsi-banner .gsi-profile-link:hover .gsi-profile-img'), 'border-color'));

const icon = ruleBody('#gsi-banner .gsi-profile-fallback-icon');
check('glyph rule exists', icon !== null);
check('glyph has an explicit font-size', /^\d+px$/.test(decl(icon, 'font-size') || ''));
check('glyph line-height is 1 (centered in the 20px circle)', decl(icon, 'line-height') === '1');

// Gmail's mask avatar has a transparent silhouette and relies on a #ccc
// background behind it (as on Gmail's own img.ajn); without it the figure is invisible.
const fbImg = ruleBody('#gsi-banner .gsi-profile-fallback-img');
check('placeholder img rule exists', fbImg !== null);
check('placeholder img has Gmail #ccc background behind the mask', /^#ccc(ccc)?$/i.test(decl(fbImg, 'background-color') || ''));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
