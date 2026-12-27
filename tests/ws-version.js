/**
 * Tests that the lockfile resolves every `ws` (pulled in by jsdom for tests) to
 * 8.23.0 or later (GHSA-37g9-w4hg-h9qr), and that `ws` stays dev-only and is
 * never a direct dependency of the extension.
 * Run: node tests/ws-version.js
 */

const fs = require('fs');
const path = require('path');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  PASS: ${name}`); }
  else { failed++; console.log(`  FAIL: ${name}`); }
}

function atLeast(version, min) {
  const [core, pre] = version.split('-');
  const a = core.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i];
  }
  // A prerelease sorts before its release (8.23.0-beta < 8.23.0).
  return !pre;
}

console.log('atLeast semver comparison');
check('8.23.0 >= 8.23.0', atLeast('8.23.0', '8.23.0'));
check('8.23.4 >= 8.23.0', atLeast('8.23.4', '8.23.0'));
check('8.22.2 < 8.23.0', !atLeast('8.22.2', '8.23.0'));
check('8.23.0-beta.1 < 8.23.0', !atLeast('8.23.0-beta.1', '8.23.0'));
check('8.24.0-beta.1 >= 8.23.0', atLeast('8.24.0-beta.1', '8.23.0'));

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));

const wsEntries = Object.entries(lock.packages || {})
  .filter(([key]) => key === 'node_modules/ws' || key.endsWith('/node_modules/ws'));

console.log('ws lockfile version');
check('lockfile contains at least one ws entry', wsEntries.length > 0);
for (const [key, entry] of wsEntries) {
  check(`${key} is ${entry.version} (>= 8.23.0)`, atLeast(entry.version, '8.23.0'));
  check(`${key} is dev-only`, entry.dev === true);
}

console.log('ws override in package.json');
const override = pkg.overrides && pkg.overrides.ws;
check('overrides.ws is present', typeof override === 'string');
// Must keep jsdom's major (^8) while flooring at the fixed release.
check(`overrides.ws is ^8.23.x or higher within major 8 (got ${override})`,
  typeof override === 'string' && /^\^8\.(\d+)\.\d+$/.test(override) &&
  atLeast(override.slice(1), '8.23.0'));
for (const [key, entry] of wsEntries) {
  check(`${key} stays on major 8`, Number(entry.version.split('.')[0]) === 8);
}

console.log('ws is not a direct dependency');
check('ws not in dependencies', !(pkg.dependencies && pkg.dependencies.ws));
check('ws not in devDependencies', !(pkg.devDependencies && pkg.devDependencies.ws));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
