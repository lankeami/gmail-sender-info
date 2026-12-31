/**
 * Assertions for RFC 5322 address-list parsing (issue #79, thread participants).
 * Extracts parseAddressList() from src/content.js at runtime, so the tests
 * exercise the shipped code rather than a hand-maintained copy.
 *
 * Contract:
 *   parseAddressList(value) -> Array<{ name: string, email: string }>
 *   - `email` is lowercased and trimmed; `name` is the decoded display name
 *     with surrounding quotes removed, or '' when there is none.
 *   - Commas inside quoted display names do not split addresses.
 *   - RFC 2047 encoded words (=?charset?B?...?= / =?charset?Q?...?=) in
 *     display names are decoded (UTF-8).
 *   - Group syntax (`Team: a@x.com, b@y.com;`) yields the members; an empty
 *     group (`undisclosed-recipients:;`) yields nothing.
 *   - Bare addresses and `<addr>` without a name are accepted.
 *   - Duplicates (case-insensitive by email) are removed, keeping the first
 *     occurrence's position and the first non-empty name.
 *   - Tokens without a valid local@domain are dropped; null/undefined/'' -> [].
 *
 * parseAddressList must be self-contained (helpers nested inside it) so it can
 * be extracted on its own, like the other content.js pure functions.
 * Run: node tests/address-list.js
 */

const fs = require('fs');
const path = require('path');

function extractFunction(filePath, name) {
  const source = fs.readFileSync(filePath, 'utf8');
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found in ${filePath}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced braces extracting ${name} from ${filePath}`);
}

let passed = 0;
let failed = 0;

function assert(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  PASS: ${name}`);
    passed++;
  } else {
    console.log(`  FAIL: ${name}`);
    console.log(`    expected: ${e}`);
    console.log(`    actual:   ${a}`);
    failed++;
  }
}

// eval is safe here: input is this repo's own committed source, read from
// disk in a local test harness — never remote or user-supplied data.
let parseAddressList;
try {
  parseAddressList = eval('(' + extractFunction(path.join(__dirname, '..', 'src', 'content.js'), 'parseAddressList') + ')');
} catch (err) {
  console.log(`  FAIL: parseAddressList is extractable from src/content.js — ${err.message}`);
  console.log('\n0 passed, 1 failed');
  process.exit(1);
}

const A = (name, email) => ({ name, email });

console.log('\n=== Empty / invalid input ===');
assert('null -> []', parseAddressList(null), []);
assert('undefined -> []', parseAddressList(undefined), []);
assert('empty string -> []', parseAddressList(''), []);
assert('whitespace only -> []', parseAddressList('   '), []);
assert('token without @ is dropped', parseAddressList('not an address'), []);
assert('invalid token dropped, valid kept',
  parseAddressList('garbage, bob@example.com'), [A('', 'bob@example.com')]);

console.log('\n=== Bare addresses ===');
assert('single bare address', parseAddressList('alice@example.com'), [A('', 'alice@example.com')]);
assert('bare address is lowercased and trimmed',
  parseAddressList('  Alice@Example.COM  '), [A('', 'alice@example.com')]);
assert('angle-bracket address without name', parseAddressList('<bob@example.com>'), [A('', 'bob@example.com')]);
assert('multiple bare addresses',
  parseAddressList('a@x.com, b@y.org,c@z.net'),
  [A('', 'a@x.com'), A('', 'b@y.org'), A('', 'c@z.net')]);

console.log('\n=== Display names ===');
assert('unquoted display name',
  parseAddressList('Alice Smith <alice@example.com>'), [A('Alice Smith', 'alice@example.com')]);
assert('quoted display name has quotes stripped',
  parseAddressList('"Alice Smith" <alice@example.com>'), [A('Alice Smith', 'alice@example.com')]);
assert('quoted name with comma does not split',
  parseAddressList('"Smith, Alice" <alice@example.com>'), [A('Smith, Alice', 'alice@example.com')]);
assert('quoted names with commas in a list',
  parseAddressList('"Smith, Alice" <alice@example.com>, "Doe, John" <john@corp.com>'),
  [A('Smith, Alice', 'alice@example.com'), A('Doe, John', 'john@corp.com')]);
assert('escaped quote inside quoted name',
  parseAddressList('"Bob \\"The Builder\\" Jones" <bob@example.com>'),
  [A('Bob "The Builder" Jones', 'bob@example.com')]);
assert('quoted name containing @ and angle brackets uses the real address',
  parseAddressList('"ceo@company.com <ceo@company.com>" <x@evil.com>'),
  [A('ceo@company.com <ceo@company.com>', 'x@evil.com')]);
assert('mixed named and bare addresses',
  parseAddressList('Alice <alice@example.com>, bob@example.com, "Carol, C" <carol@example.org>'),
  [A('Alice', 'alice@example.com'), A('', 'bob@example.com'), A('Carol, C', 'carol@example.org')]);
assert('folded header value (CRLF + whitespace) is unfolded',
  parseAddressList('Alice <alice@example.com>,\r\n\tBob <bob@example.com>'),
  [A('Alice', 'alice@example.com'), A('Bob', 'bob@example.com')]);

console.log('\n=== Encoded words (RFC 2047) ===');
assert('base64 UTF-8 encoded name',
  parseAddressList('=?UTF-8?B?SsO8cmdlbiBNw7xsbGVy?= <juergen@example.de>'),
  [A('Jürgen Müller', 'juergen@example.de')]);
assert('Q-encoded UTF-8 name with underscores as spaces',
  parseAddressList('=?utf-8?Q?Fran=C3=A7ois_Dupont?= <francois@example.fr>'),
  [A('François Dupont', 'francois@example.fr')]);
assert('adjacent encoded words join without the whitespace between them',
  parseAddressList('=?UTF-8?Q?Jos=C3=A9?= =?UTF-8?Q?_Garc=C3=ADa?= <jose@example.es>'),
  [A('José García', 'jose@example.es')]);
assert('encoded word inside quotes is decoded',
  parseAddressList('"=?UTF-8?B?U23DtnJncw==?=" <s@example.se>'),
  [A('Smörgs', 's@example.se')]);
assert('encoded name containing a comma does not split',
  parseAddressList('=?UTF-8?Q?M=C3=BCller=2C_Anna?= <anna@example.de>, bob@example.com'),
  [A('Müller, Anna', 'anna@example.de'), A('', 'bob@example.com')]);
assert('plain text around an encoded word is kept',
  parseAddressList('Dr. =?UTF-8?Q?J=C3=BCrgen?= Weber <jw@example.de>'),
  [A('Dr. Jürgen Weber', 'jw@example.de')]);

console.log('\n=== Group syntax ===');
assert('group yields its members',
  parseAddressList('Team: a@x.com, Bob <b@y.com>;'),
  [A('', 'a@x.com'), A('Bob', 'b@y.com')]);
assert('empty group yields nothing', parseAddressList('undisclosed-recipients:;'), []);
assert('group followed by a regular address',
  parseAddressList('Team: a@x.com, b@y.com;, carol@z.com'),
  [A('', 'a@x.com'), A('', 'b@y.com'), A('', 'carol@z.com')]);
assert('address before a group',
  parseAddressList('carol@z.com, Friends: "Smith, Al" <al@x.com>;'),
  [A('', 'carol@z.com'), A('Smith, Al', 'al@x.com')]);
assert('colon inside a quoted name is not a group',
  parseAddressList('"Re: Sales" <sales@example.com>'), [A('Re: Sales', 'sales@example.com')]);

console.log('\n=== Duplicates ===');
assert('exact duplicate removed',
  parseAddressList('a@x.com, a@x.com'), [A('', 'a@x.com')]);
assert('case-insensitive duplicate removed, first position kept',
  parseAddressList('Alice <alice@example.com>, bob@example.com, ALICE@EXAMPLE.COM'),
  [A('Alice', 'alice@example.com'), A('', 'bob@example.com')]);
assert('duplicate keeps first non-empty name',
  parseAddressList('alice@example.com, Alice Smith <alice@example.com>'),
  [A('Alice Smith', 'alice@example.com')]);
assert('duplicate across group and top level removed',
  parseAddressList('Team: a@x.com;, A <a@x.com>'), [A('A', 'a@x.com')]);

console.log('\n=== report.unreadable (fail-closed signal for Reply-To, #92) ===');
// Each trigger sets report.unreadable; the returned list is the same with or
// without a report object.
const UNREADABLE = [
  ['unclosed quote', '"Collector <a@x.com>, <b@y.com>'],
  ['unclosed angle bracket', '<a@x.com>, <b@y.com'],
  ['comment', 'a@x.com (Billing)'],
  ['rejected token that contains @', 'a@x.com, b@y.com extra'],
  ['two angle addresses in one token', 'Name <a@x.com> <b@y.com>'],
  ['unquoted @ beside an angle address', 'b@y.com <a@x.com>'],
  ['@ before a top-level colon', 'b@y.com: a@x.com;'],
  ['< before a top-level colon', '<b@y.com>: a@x.com;'],
];
for (const [label, value] of UNREADABLE) {
  const report = {};
  const withReport = parseAddressList(value, report);
  assert(`${label}: report.unreadable is true`, report.unreadable, true);
  assert(`${label}: list unchanged without report`, parseAddressList(value), withReport);
}
const READABLE = [
  ['group name', 'Team: a@x.com, b@y.com;'],
  ['empty group', 'undisclosed-recipients:;'],
  ['bare display name', 'Billing Team'],
  ['quoted name equal to its own address', '"a@x.com" <a@x.com>'],
  ['parens inside a quoted name', '"Doe (Jr)" <a@x.com>'],
  ['quoted name with a comma', '"Doe, John" <a@x.com>, b@y.com'],
];
for (const [label, value] of READABLE) {
  const report = {};
  parseAddressList(value, report);
  assert(`${label}: report.unreadable stays unset`, report.unreadable, undefined);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
