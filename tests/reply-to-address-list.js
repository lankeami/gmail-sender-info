/**
 * Assertions for issue #92: the Reply-To mismatch check looks at every address
 * in every Reply-To line, not only the first <...> of each line. RFC 5322
 * allows several addresses in one Reply-To, and many clients reply to all of
 * them, so `<billing@sender.com>, <pay@evil.example>` must be flagged. A value
 * that holds an address the parser cannot read cleanly (an unclosed quote or
 * angle bracket, a comment, an `@` no parsed address accounts for, an address
 * before a group colon) fails closed (flagged). A value with no address at
 * all routes no reply and is not flagged. Covers detectReplyToMismatch(),
 * detectAnyReplyToMismatch() and computeRecipientChecks() on the raw path and
 * on the HTML path (authData from the real page-fetch.js handler).
 * Run: node tests/reply-to-address-list.js
 */

const fs = require('fs');
const path = require('path');
const { extractFunction } = require('./helpers/extract-function');
const { runPageFetchHandler, htmlPage } = require('./helpers/page-fetch-handler');

const contentSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

const NAMES = ['rawHeaderBlockOf', 'parseAuthResults', 'parseOriginalAuthDmarc', 'parseGoogleArcProof', 'resolveAuthResults', 'parseMailingListHeaders',
  'parseRecipientHeaders', 'parseAddressList', 'detectBccStatus', 'detectReplyToMismatch', 'detectAnyReplyToMismatch',
  'computeRecipientChecks', 'addressDomain'];
const tldMatch = contentSrc.match(/const MULTI_PART_TLDS = new Set\(\[[\s\S]*?\]\);/);
if (!tldMatch) throw new Error('MULTI_PART_TLDS not found');
const relayMatch = contentSrc.match(/const GOOGLE_GROUPS_RELAY_DOMAIN = [^;]+;/);
const fns = new Function(
  `${relayMatch ? relayMatch[0] : ''}\n${tldMatch[0]}\n${extractFunction(contentSrc, 'getRootDomain', 'src/content.js')}\n`
  + `${NAMES.map(n => extractFunction(contentSrc, n, 'src/content.js')).join('\n')}\nreturn { ${NAMES.join(', ')} };`
)();

const SENDER = 'billing@sender.com';
const AR = 'Authentication-Results: mx.google.com; spf=pass smtp.mailfrom=sender.com; dkim=pass header.i=@sender.com; dmarc=pass (p=REJECT) header.from=sender.com';

function headerBlock(replyToLines, extra = []) {
  return [
    'Delivered-To: me@acme.example',
    AR,
    `From: Billing <${SENDER}>`,
    'To: me@acme.example',
    'Subject: Invoice',
    'Date: Mon, 21 Dec 2026 10:00:00 -0800',
  ].concat(extra, replyToLines.map(v => `Reply-To: ${v}`)).join('\r\n');
}

const escapeHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** replyToMismatch from computeRecipientChecks() on both paths. */
async function bothPaths(replyToLines, extra, sender = SENDER) {
  const block = headerBlock(replyToLines, extra);
  const raw = fns.computeRecipientChecks({ headers: block }, sender).replyToMismatch;
  const msg = await runPageFetchHandler(htmlPage(escapeHtml(block)));
  const html = fns.computeRecipientChecks({ authData: msg && msg.authData }, sender).replyToMismatch;
  return [['raw path', raw], ['HTML path', html]];
}

const any = (value, orig = null) => fns.detectAnyReplyToMismatch({ replyToAll: [value] }, SENDER, orig);

(async () => {
  console.log('1. Second address in one Reply-To line is off-domain');
  for (const [label, m] of await bothPaths(['<billing@sender.com>, <pay@evil.example>'])) {
    assert(`${label}: flagged`, !!m, m);
    assert(`${label}: replyToDomain is evil.example`, m && m.replyToDomain === 'evil.example', m);
    assert(`${label}: replyToEmail is pay@evil.example`, m && m.replyToEmail === 'pay@evil.example', m);
    assert(`${label}: senderDomain is sender.com`, m && m.senderDomain === 'sender.com', m);
  }

  console.log('2. Single-value fallback (no replyToAll)');
  {
    const m = fns.detectAnyReplyToMismatch({ replyTo: '<billing@sender.com>, <pay@evil.example>' }, SENDER, null);
    assert('flagged with evil.example', m && m.replyToDomain === 'evil.example', m);
    const m2 = fns.detectReplyToMismatch('<billing@sender.com>, <pay@evil.example>', SENDER, null);
    assert('detectReplyToMismatch alone flags the second address', m2 && m2.replyToEmail === 'pay@evil.example', m2);
  }

  console.log('3. Quoted display name containing a comma');
  for (const [label, m] of await bothPaths(['"Doe, John" <a@sender.com>, <x@evil.example>'])) {
    assert(`${label}: flagged with x@evil.example`, m && m.replyToEmail === 'x@evil.example', m);
  }
  assert('quoted comma, all same domain: not flagged', any('"Doe, John" <a@sender.com>, "Roe, Jane" <b@sender.com>') === null);

  console.log('4. RFC 2047 encoded-word display name');
  assert('encoded name, same domain: not flagged', any('=?UTF-8?B?SsO8cmdlbiwgQmlsbGluZw==?= <billing@sender.com>') === null);
  {
    const m = any('=?UTF-8?Q?J=C3=BCrgen?= <billing@sender.com>, =?UTF-8?B?Q29sbGVjdG9y?= <pay@evil.example>');
    assert('encoded names, second off-domain: flagged', m && m.replyToEmail === 'pay@evil.example', m);
  }

  console.log('5. Bare addresses separated by commas');
  for (const [label, m] of await bothPaths(['billing@sender.com, pay@evil.example'])) {
    assert(`${label}: flagged with a clean domain`, m && m.replyToDomain === 'evil.example' && m.replyToEmail === 'pay@evil.example', m);
  }

  console.log('6. All addresses on the sender\'s root domain');
  for (const [label, m] of await bothPaths(['<billing@sender.com>, help@sender.com, "Support" <s@mail.sender.com>'])) {
    assert(`${label}: not flagged`, m === null, m);
  }
  assert('single same-domain address: not flagged', any('Billing <billing@sender.com>') === null);
  assert('display name equal to its own address: not flagged', any('"billing@sender.com" <billing@sender.com>') === null);
  assert('repeated same address: not flagged', any('billing@sender.com, billing@sender.com') === null);
  assert('single off-domain address still flagged', (any('<pay@evil.example>') || {}).replyToDomain === 'evil.example');

  console.log('7. Original sender excuses a domain only when listForwarded');
  {
    const m = any('<billing@sender.com>, <alice@orig.example>', 'alice@orig.example');
    assert('gated original sender excuses its own domain', m === null, m);
    const m2 = any('<alice@orig.example>, <pay@evil.example>', 'alice@orig.example');
    assert('gated original sender does not excuse another domain', m2 && m2.replyToDomain === 'evil.example', m2);
    // Forged X-Original-Sender without list-forwarding evidence: not excused.
    for (const [label, m3] of await bothPaths(['<billing@sender.com>, <alice@orig.example>'], ['X-Original-Sender: alice@orig.example'])) {
      assert(`${label}: forged X-Original-Sender does not excuse the second address`, m3 && m3.replyToDomain === 'orig.example', m3);
    }
  }

  console.log('8. Unreadable lists fail closed');
  const unreadable = (m) => !!m && m.unreadable === true && m.replyToDomain === '(unreadable)'
    && m.replyToEmail === '(unreadable)' && m.senderDomain === 'sender.com';
  {
    const m = any('<billing@sender.com>, pay@evil.example (Collector)');
    assert('an @ no parsed address accounts for is unreadable', unreadable(m), m);
    const m2 = any('"Collector <billing@sender.com>, <pay@evil.example>');
    assert('unclosed quote with addresses is unreadable', unreadable(m2), m2);
    const m3 = any('billing@sender.com (pay@evil.example)');
    assert('address hidden in a comment is unreadable', unreadable(m3), m3);
    // An unparsed token that starts with a parsed address must not be
    // accounted for by it (no comment, no quote: only the token is bad).
    const m4 = any('<billing@sender.com>, billing@sender.com.evil.example extra');
    assert('suffix of a parsed address cannot hide an unparsed one', unreadable(m4), m4);
    // Quote characters inside RFC 5322 comments are ordinary text: a pair of
    // (") comments must not swallow the address between them.
    const m5 = any('<billing@sender.com>, (") pay@evil.example (")');
    assert('(") comments cannot hide an address between them', unreadable(m5), m5);
    const m6 = any('<billing@sender.com>, billing@sender.com ("), pay@evil.example (")');
    assert('(") comments around a repeated parsed address cannot hide another', unreadable(m6), m6);
    const m7 = any('Billing <billing@sender.com> pay@evil.example');
    assert('an unquoted @ outside the angle address is unreadable', unreadable(m7), m7);
    const m8 = any('<billing@sender.com, pay@evil.example>');
    assert('two addresses inside one angle pair are unreadable', unreadable(m8), m8);
    for (const [label, m9] of await bothPaths(['<billing@sender.com>, pay@evil.example (Collector)'])) {
      assert(`${label}: unparseable second address is unreadable`, unreadable(m9), m9);
    }
    for (const [label, m10] of await bothPaths(['<billing@sender.com>, (") pay@evil.example (")'])) {
      assert(`${label}: (") comment pair is unreadable`, unreadable(m10), m10);
    }
    // A gated original sender excuses its domain only for addresses the parser
    // read; it cannot clear an unreadable list (#92 review).
    const m11 = any('<alice@orig.example>, billing@sender.com (x)', 'alice@orig.example');
    assert('gated original sender does not clear an unreadable list', unreadable(m11), m11);
    const m12 = any('<billing@sender.com>, "Alice <alice@orig.example>', 'alice@orig.example');
    assert('gated original sender does not clear an unclosed quote', unreadable(m12), m12);
  }

  console.log('9. A Reply-To with no address at all routes no reply: not flagged');
  {
    assert('undisclosed-recipients:; is not flagged', any('undisclosed-recipients:;') === null, any('undisclosed-recipients:;'));
    assert('a bare display name is not flagged', any('Billing Team') === null, any('Billing Team'));
    for (const [label, m] of await bothPaths(['undisclosed-recipients:;'])) {
      assert(`${label}: undisclosed-recipients:; is not flagged`, m === null, m);
    }
    for (const [label, m] of await bothPaths(['Billing Team'])) {
      assert(`${label}: a bare display name is not flagged`, m === null, m);
    }
  }

  console.log('10. An address before a group colon is not dropped');
  {
    const cases = [
      '<pay@evil.example>:',
      '<billing@sender.com>, <pay@evil.example>:',
      'pay@evil.example:billing@sender.com;',
    ];
    for (const value of cases) {
      assert(`${value} is unreadable`, unreadable(any(value)), any(value));
      for (const [label, m2] of await bothPaths([value])) {
        assert(`${label}: ${value} is unreadable`, unreadable(m2), m2);
      }
    }
    assert('a plain group name is still skipped', any('Team: billing@sender.com;') === null, any('Team: billing@sender.com;'));
  }

  console.log('11. Group with an off-domain member');
  for (const [label, m] of await bothPaths(['Team: billing@sender.com, pay@evil.example;'])) {
    assert(`${label}: flagged with pay@evil.example`, m && m.replyToEmail === 'pay@evil.example', m);
  }

  console.log('12. Unclosed angle bracket');
  for (const [label, m] of await bothPaths(['<billing@sender.com>, <pay@evil.example'])) {
    // The unclosed `<` still yields pay@evil.example, the first off-domain
    // address, so the mismatch names it rather than the unreadable sentinel.
    assert(`${label}: flagged with pay@evil.example`, !!m && m.replyToEmail === 'pay@evil.example'
      && m.replyToDomain === 'evil.example' && m.unreadable === undefined, m);
  }

  console.log('13. rawValue is whitespace-collapsed and capped at 120 characters');
  {
    const m = any('"Collector  \t <billing@sender.com>,   <pay@evil.example>');
    assert('rawValue collapses whitespace', !!m && m.rawValue === '"Collector <billing@sender.com>, <pay@evil.example>', m);
    const long = '"' + 'x'.repeat(200) + ' <billing@sender.com>';
    const m2 = any(long);
    assert('long rawValue is unreadable', !!m2 && m2.unreadable === true, m2);
    assert('long rawValue is 120 chars plus U+2026', !!m2 && m2.rawValue.length === 121 && m2.rawValue.endsWith('\u2026')
      && m2.rawValue.slice(0, 120) === long.slice(0, 120), m2 && m2.rawValue);
  }

  console.log('14. rawValue replaces bidi, format and control characters (#92 review)');
  {
    const hidden = ['\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069',
      '\u200B', '\u200C', '\u200D', '\u200E', '\u200F', '\u0007', '\u007F'];
    for (const ch of hidden) {
      const m = any(`<billing@sender.com>, ${ch}elpmaxe.live@yap (x)`);
      const code = 'U+' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
      assert(`${code}: still unreadable`, !!m && m.unreadable === true, m);
      assert(`${code}: removed from rawValue`, !!m && !m.rawValue.includes(ch), m && m.rawValue);
      assert(`${code}: shown as U+FFFD`, !!m && m.rawValue === '<billing@sender.com>, \uFFFDelpmaxe.live@yap (x)', m && m.rawValue);
    }
    const m2 = any('"Collector \u202E <billing@sender.com>');
    assert('plain text around a stripped character is kept', !!m2 && m2.rawValue === '"Collector \uFFFD <billing@sender.com>', m2 && m2.rawValue);
  }

  console.log('15. Parentheses: quoted names stay clean, comments fail closed (#92 review)');
  {
    assert('parens inside a quoted display name: not flagged', any('"Doe (Jr)" <a@sender.com>') === null, any('"Doe (Jr)" <a@sender.com>'));
    assert('parens and a comma inside a quoted name: not flagged',
      any('"Doe, (Billing)" <a@sender.com>, b@sender.com') === null, any('"Doe, (Billing)" <a@sender.com>, b@sender.com'));
    // A paren inside the angle address is not a valid address: unreadable.
    assert('parens inside the angle address: unreadable', unreadable(any('Doe <a(b)@sender.com>')), any('Doe <a(b)@sender.com>'));
    // Deliberate tradeoff: any RFC 5322 comment fails closed, even around a
    // same-domain address, since a comment can hide text the parser drops.
    for (const [label, m] of await bothPaths(['billing@sender.com (Billing Dept)'])) {
      assert(`${label}: same-domain address with a comment is unreadable (fail closed)`, unreadable(m), m);
    }
    for (const [label, m] of await bothPaths(['"Doe (Jr)" <a@sender.com>'])) {
      assert(`${label}: parens inside a quoted display name are not flagged`, m === null, m);
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
