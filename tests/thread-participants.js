/**
 * Assertions for thread participants (issue #79, spec
 * docs/superpowers/specs/2026-12-29-thread-participants-design.md).
 * Extracts buildThreadParticipants(), groupByOrg() and classifyOrg() from
 * src/content.js at runtime so the tests exercise the shipped code.
 * Run: node tests/thread-participants.js
 *
 * Contract (pure functions, no DOM):
 *
 * buildThreadParticipants({ printView, rawMessages, userEmail })
 *   printView:   [{ from: { name, email }, to: [{ name, email }], cc: [{ name, email }], date }]
 *                One entry per message, from the print-view parser. `date` is a
 *                Date or a Date-parsable string.
 *   rawMessages: [{ id, fromEmail, date, authResults: { spf, dkim, dmarc } | null }]
 *                One entry per message fetched via view=om. `date` is the raw
 *                Date header. Only the latest 20 (by date) are used; messages
 *                left unchecked show per row as "k of n checked" (no count field).
 *   userEmail:   your address (Delivered-To).
 *   Returns {
 *     senders:    [{ email, name, label, isYou, sentCount, checks: [verdict] }],
 *     recipients: [{ email, name, label, isYou }],   // To/Cc only, never sent
 *     uniqueCount,                                   // unique addresses incl. you
 *     unparsedCount,                                 // print-view senders that could not be read
 *     ambiguousCount,                                // To/Cc lists that could not be read unambiguously
 *     recipientsUncheckedCount,                      // messages whose To/Cc labels were not recognized
 *   }
 *   Emails are lowercased. `label` is "You" for userEmail, else name || email.
 *   A raw message counts toward a sender's `checks` (getVerdict() result) only
 *   when it matches one of that sender's print-view messages by address
 *   (case-insensitive) and Date to the minute.
 *
 * groupByOrg(participants, userEmail)
 *   Returns [{ domain, isOwn, senders: [...], recipients: [...] }], one per
 *   root domain (getRootDomain()). isOwn is true for userEmail's root domain.
 *
 * classifyOrg(org, checks)
 *   checks: { acceptsMail: true|false|null, lookalikeOf: string|null,
 *             nameMismatches: [email] } (To/Cc-only domain checks; optional)
 *   Returns { state, facts: [string] } with state one of
 *   'verified' | 'failed' | 'sender-unchecked' | 'unverified-sender' |
 *   'domain-only' | 'flagged' | 'own'.
 */

const fs = require('fs');
const path = require('path');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found in src/content.js`);
  // Skip the parameter list first so destructured/default params ({ a = [] })
  // are not mistaken for the body.
  let parens = 0;
  let bodyStart = -1;
  for (let i = start + marker.length - 1; i < source.length; i++) {
    if (source[i] === '(') parens++;
    else if (source[i] === ')' && --parens === 0) { bodyStart = source.indexOf('{', i); break; }
  }
  if (bodyStart === -1) throw new Error(`Unbalanced parens extracting ${name}`);
  let depth = 0;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced braces extracting ${name}`);
}

// eval is safe here: input is this repo's own committed source.
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const tldMatch = src.match(/const MULTI_PART_TLDS = new Set\(\[[\s\S]*?\]\);/);
const consumerMatch = src.match(/const CONSUMER_MAIL_DOMAINS = new Set\(\[[\s\S]*?\]\);/);
const capMatch = src.match(/const THREAD_MESSAGE_CAP = \d+;/);
// Existing dependencies plus the functions under test. Add any helper the
// implementation introduces to this list.
const names = ['getRootDomain', 'getVerdict', 'buildThreadParticipants', 'groupByOrg', 'classifyOrg', 'normalizePrintViewDate', 'orgNeedsDomainChecks'];

let fns;
try {
  if (!tldMatch) throw new Error('MULTI_PART_TLDS not found in src/content.js');
  if (!consumerMatch) throw new Error('CONSUMER_MAIL_DOMAINS not found in src/content.js');
  if (!capMatch) throw new Error('THREAD_MESSAGE_CAP not found in src/content.js');
  fns = new Function(tldMatch[0] + '\n' + consumerMatch[0] + '\n' + capMatch[0] + '\n' + names.map(n => extractFunction(src, n)).join('\n') +
    `\nreturn { ${names.join(', ')} };`)();
} catch (err) {
  console.log(`  FAIL: load functions — ${err.message}`);
  console.log('\n0 passed, 1 failed');
  process.exit(1);
}
const { buildThreadParticipants, groupByOrg, classifyOrg, normalizePrintViewDate, orgNeedsDomainChecks } = fns;

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}
function run(name, fn) {
  try { fn(); } catch (err) { assert(`${name} (threw ${err.message})`, false); }
}

const PASS = { spf: 'pass', dkim: 'pass', dmarc: 'pass' };
const FAIL = { spf: 'fail', dkim: 'fail', dmarc: 'fail' };
const PARTIAL = { spf: 'pass', dkim: null, dmarc: null };

const ME = 'me@acme.com';
const p = (name, email) => ({ name, email });
// Print-view date for minute m on 2026-12-21 (UTC).
const pvDate = (m) => new Date(Date.UTC(2026, 11, 21, 10, m, 0));
// Raw Date header for the same minute, with seconds.
const rawDate = (m, s = 42) =>
  `Mon, 21 Dec 2026 10:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} +0000`;

// Intro thread: alice@acme.com (colleague) introduces bob@globex.com to
// carol@initech.co.uk; carol replies; dave@umbrella.org is Cc only.
const introPrintView = [
  { from: p('Alice A', 'Alice@Acme.com'), to: [p('Bob B', 'bob@globex.com'), p('Carol C', 'carol@initech.co.uk')],
    cc: [p('Me', ME)], date: pvDate(0) },
  { from: p('Carol C', 'carol@mail.initech.co.uk'), to: [p('Alice A', 'alice@acme.com')],
    cc: [p('Bob B', 'bob@globex.com'), p('Dave D', 'dave@umbrella.org'), p('Me', 'ME@acme.com')], date: pvDate(5) },
  { from: p('Bob B', 'bob@globex.com'), to: [p('Carol C', 'carol@mail.initech.co.uk')],
    cc: [p('Alice A', 'alice@acme.com')], date: pvDate(9) },
];
const introRaw = [
  { id: 'm1', fromEmail: 'alice@acme.com', date: rawDate(0), authResults: PASS },
  { id: 'm2', fromEmail: 'CAROL@mail.initech.co.uk', date: rawDate(5, 3), authResults: PASS },
];

console.log('buildThreadParticipants: sender vs To/Cc-only split');
run('split', () => {
  const r = buildThreadParticipants({ printView: introPrintView, rawMessages: introRaw, userEmail: ME });
  const senderEmails = r.senders.map(s => s.email).sort();
  const recipientEmails = r.recipients.map(s => s.email).sort();
  assert('senders are everyone who sent a message (lowercased)',
    JSON.stringify(senderEmails) === JSON.stringify(['alice@acme.com', 'bob@globex.com', 'carol@mail.initech.co.uk']), senderEmails);
  assert('recipients are To/Cc-only people',
    JSON.stringify(recipientEmails) === JSON.stringify(['carol@initech.co.uk', 'dave@umbrella.org', ME]), recipientEmails);
  assert('someone who was on To and later sent is a sender, not a recipient',
    !r.recipients.some(x => x.email === 'bob@globex.com'));
  assert('duplicate addresses (case-insensitive) appear once',
    r.recipients.filter(x => x.email === ME).length === 1 && r.senders.filter(x => x.email === 'alice@acme.com').length === 1);
  assert('uniqueCount counts unique addresses including you', r.uniqueCount === 6, r.uniqueCount);
  const bob = r.senders.find(s => s.email === 'bob@globex.com');
  assert('sentCount counts print-view messages', bob && bob.sentCount === 1, bob);
  const alice = r.senders.find(s => s.email === 'alice@acme.com');
  assert('sender label is the display name', alice && alice.label === 'Alice A', alice);
});

console.log('buildThreadParticipants: you labeled "You"');
run('you', () => {
  const r = buildThreadParticipants({ printView: introPrintView, rawMessages: introRaw, userEmail: 'Me@Acme.com' });
  const me = r.recipients.find(x => x.email === ME);
  assert('you (case-insensitive) are labeled "You"', me && me.label === 'You' && me.isYou === true, me);
  assert('nobody else is labeled "You"',
    [...r.senders, ...r.recipients].filter(x => x.label === 'You').length === 1);
  const pv = [
    { from: p('Me', ME), to: [p('Bob B', 'bob@globex.com')], cc: [], date: pvDate(1) },
    { from: p('Bob B', 'bob@globex.com'), to: [p('Me', ME)], cc: [], date: pvDate(2) },
  ];
  const r2 = buildThreadParticipants({ printView: pv, rawMessages: [], userEmail: ME });
  const meSender = r2.senders.find(x => x.email === ME);
  assert('you as a sender are labeled "You"', meSender && meSender.label === 'You' && meSender.isYou === true, meSender);
  const bob = r2.recipients.find(x => x.email === 'bob@globex.com') || r2.senders.find(x => x.email === 'bob@globex.com');
  assert('a person without a display name falls back to the address',
    buildThreadParticipants({ printView: [{ from: p('', 'x@y.com'), to: [], cc: [], date: pvDate(1) }], rawMessages: [], userEmail: ME })
      .senders[0].label === 'x@y.com');
  assert('other people keep their names', bob && bob.label === 'Bob B', bob);
});

console.log('buildThreadParticipants: raw messages matched by address + minute');
run('matching', () => {
  const r = buildThreadParticipants({ printView: introPrintView, rawMessages: introRaw, userEmail: ME });
  const carol = r.senders.find(s => s.email === 'carol@mail.initech.co.uk');
  assert('raw message with different seconds and case matches its print-view message',
    carol && carol.checks.length === 1 && carol.checks[0] === 'trusted', carol);
  const bob = r.senders.find(s => s.email === 'bob@globex.com');
  assert('sender with no fetched message has no checks', bob && bob.checks.length === 0, bob);
  const twoFromBob = [...introPrintView,
    { from: p('Bob B', 'bob@globex.com'), to: [p('Carol C', 'carol@mail.initech.co.uk')], cc: [], date: pvDate(20) }];
  const r2 = buildThreadParticipants({
    printView: twoFromBob,
    rawMessages: [{ id: 'x', fromEmail: 'bob@globex.com', date: rawDate(45), authResults: PASS }],
    userEmail: ME,
  });
  const bob2 = r2.senders.find(s => s.email === 'bob@globex.com');
  assert('raw message far from every one of a sender\'s 2+ unmatched messages is not counted (ambiguous)',
    bob2 && bob2.checks.length === 0, bob2);
  const r3 = buildThreadParticipants({
    printView: introPrintView,
    rawMessages: [{ id: 'y', fromEmail: 'alice@acme.com', date: rawDate(9), authResults: PASS }],
    userEmail: ME,
  });
  const bob3 = r3.senders.find(s => s.email === 'bob@globex.com');
  assert('raw message matching another sender\'s minute is not counted for the wrong address',
    bob3 && bob3.checks.length === 0, bob3);

  // Delivery across a minute boundary: Date 10:15:58, print view shows 10:16.
  const edge = buildThreadParticipants({
    printView: [{ from: p('Bob B', 'bob@globex.com'), to: [p('Me', ME)], cc: [], date: pvDate(16) },
      { from: p('Bob B', 'bob@globex.com'), to: [p('Me', ME)], cc: [], date: pvDate(40) }],
    rawMessages: [{ id: 'e', fromEmail: 'bob@globex.com', date: rawDate(15, 58), authResults: PASS }],
    userEmail: ME,
  });
  const bobEdge = edge.senders.find(s => s.email === 'bob@globex.com');
  assert('raw Date one minute before the print-view time still matches (small window)',
    bobEdge && bobEdge.checks.length === 1, bobEdge);
  // Closest message wins inside the window.
  const close = buildThreadParticipants({
    printView: [{ from: p('Bob B', 'bob@globex.com'), to: [p('Me', ME)], cc: [], date: pvDate(10) },
      { from: p('Bob B', 'bob@globex.com'), to: [p('Me', ME)], cc: [], date: pvDate(11) }],
    rawMessages: [{ id: 'c1', fromEmail: 'bob@globex.com', date: rawDate(11, 5), authResults: PASS },
      { id: 'c2', fromEmail: 'bob@globex.com', date: rawDate(10, 5), authResults: FAIL }],
    userEmail: ME,
  });
  const bobClose = close.senders.find(s => s.email === 'bob@globex.com');
  assert('two raw messages a minute apart each match one print-view message',
    bobClose && bobClose.checks.length === 2, bobClose);
  // Browser timezone differs from Gmail's display timezone: hours off.
  const skew = buildThreadParticipants({
    printView: introPrintView,
    rawMessages: [{ id: 's', fromEmail: 'bob@globex.com', date: 'Mon, 21 Dec 2026 15:09:42 +0000', authResults: PASS }],
    userEmail: ME,
  });
  const bobSkew = skew.senders.find(s => s.email === 'bob@globex.com');
  assert('one unmatched print-view message for the address: matched by address alone',
    bobSkew && bobSkew.checks.length === 1 && bobSkew.checks[0] === 'trusted', bobSkew);
  const r4 = buildThreadParticipants({
    printView: introPrintView,
    rawMessages: [{ id: 'z', fromEmail: 'carol@mail.initech.co.uk', date: rawDate(5), authResults: FAIL }],
    userEmail: ME,
  });
  const carol4 = r4.senders.find(s => s.email === 'carol@mail.initech.co.uk');
  assert('check uses getVerdict() (fail → dangerous)', carol4 && carol4.checks[0] === 'dangerous', carol4);
  const r5 = buildThreadParticipants({
    printView: introPrintView,
    rawMessages: [{ id: 'n', fromEmail: 'carol@mail.initech.co.uk', date: rawDate(5), authResults: null }],
    userEmail: ME,
  });
  const carol5 = r5.senders.find(s => s.email === 'carol@mail.initech.co.uk');
  assert('missing auth results → caution', carol5 && carol5.checks[0] === 'caution', carol5);
});

console.log('buildThreadParticipants: latest-20 cap with older count');
run('cap', () => {
  const pv = [];
  const raw = [];
  for (let m = 0; m < 25; m++) {
    pv.push({ from: p('Bob B', 'bob@globex.com'), to: [p('Me', ME)], cc: [], date: pvDate(m) });
    // Oldest 5 fail, latest 20 pass. Shuffled order: cap must sort by date.
    raw.push({ id: `id${m}`, fromEmail: 'bob@globex.com', date: rawDate(m), authResults: m < 5 ? FAIL : PASS });
  }
  raw.reverse();
  const r = buildThreadParticipants({ printView: pv, rawMessages: raw, userEmail: ME });
  const bob = r.senders.find(s => s.email === 'bob@globex.com');
  assert('no olderCount field (unchecked messages show per row instead)', !('olderCount' in r), r.olderCount);
  assert('only the latest 20 raw messages are checked', bob && bob.checks.length === 20, bob && bob.checks.length);
  assert('the dropped messages are the oldest ones', bob && bob.checks.every(c => c === 'trusted'), bob && bob.checks);
  assert('sentCount still covers every print-view message', bob && bob.sentCount === 25, bob && bob.sentCount);
  const small = buildThreadParticipants({ printView: introPrintView, rawMessages: introRaw, userEmail: ME });
  assert('no olderCount field under the cap', !('olderCount' in small), small.olderCount);
});

console.log('groupByOrg: grouping by root domain');
run('group', () => {
  const r = buildThreadParticipants({ printView: introPrintView, rawMessages: introRaw, userEmail: ME });
  const orgs = groupByOrg(r, ME);
  const domains = orgs.map(o => o.domain).sort();
  assert('one org per root domain',
    JSON.stringify(domains) === JSON.stringify(['acme.com', 'globex.com', 'initech.co.uk', 'umbrella.org']), domains);
  const initech = orgs.find(o => o.domain === 'initech.co.uk');
  assert('subdomain sender and root-domain recipient share an org (multi-part TLD)',
    initech && initech.senders.length === 1 && initech.senders[0].email === 'carol@mail.initech.co.uk' &&
    initech.recipients.length === 1 && initech.recipients[0].email === 'carol@initech.co.uk', initech);
  const acme = orgs.find(o => o.domain === 'acme.com');
  assert('your root domain is marked isOwn', acme && acme.isOwn === true, acme);
  assert('other orgs are not isOwn', orgs.filter(o => o.isOwn).length === 1);
  assert('acme holds Alice as sender and you as recipient',
    acme && acme.senders.map(s => s.email).join() === 'alice@acme.com' && acme.recipients.map(s => s.email).join() === ME, acme);
  const umbrella = orgs.find(o => o.domain === 'umbrella.org');
  assert('To/Cc-only org has no senders', umbrella && umbrella.senders.length === 0 && umbrella.recipients.length === 1, umbrella);
});

console.log('classifyOrg: row states');
const sender = (email, checks, sentCount = checks.length) => ({ email, name: '', label: email, isYou: false, sentCount, checks });
const rcpt = (email) => ({ email, name: '', label: email, isYou: false });
const org = (domain, senders, recipients = [], isOwn = false) => ({ domain, isOwn, senders, recipients });
const facts = (res) => (res && res.facts || []).join(' | ');

run('verified', () => {
  const res = classifyOrg(org('globex.com', [sender('bob@globex.com', ['trusted', 'trusted'])]), {});
  assert('every checked message trusted → verified', res.state === 'verified', res);
  assert('verified facts mention DMARC pass', /DMARC pass/.test(facts(res)), res);
  const partial = classifyOrg(org('globex.com', [sender('bob@globex.com', ['trusted', 'trusted', 'trusted'], 5)]), {});
  // A collapsed, never-checked message could be a spoof from the same address:
  // a partly checked org is not plain green 'verified'.
  assert('some unchecked messages → sender-unchecked, not verified', partial.state === 'sender-unchecked', partial);
  assert('facts say "3 of 5 checked"', /3 of 5 checked/.test(facts(partial)), partial);
  const two = classifyOrg(org('globex.com', [sender('bob@globex.com', ['trusted']), sender('eve@globex.com', [], 2)]), {});
  assert('an unchecked sender keeps the org out of verified', two.state === 'sender-unchecked', two);
  assert('partial org facts say "1 of 3 checked"', /1 of 3 checked/.test(facts(two)), two);
});

run('failed', () => {
  const res = classifyOrg(org('globex.com', [sender('bob@globex.com', ['trusted', 'dangerous'])]), {});
  assert('any dangerous message → failed', res.state === 'failed', res);
  const mixed = classifyOrg(org('globex.com', [sender('bob@globex.com', ['caution']), sender('eve@globex.com', ['dangerous'])]), {});
  assert('failed outranks unverified-sender', mixed.state === 'failed', mixed);
});

run('sender-unchecked', () => {
  const res = classifyOrg(org('globex.com', [sender('bob@globex.com', [], 3)]), {});
  assert('sent messages but none checked → sender-unchecked', res.state === 'sender-unchecked', res);
  assert('facts say "sent 3 · open a message to verify"', /sent 3 · open a message to verify/.test(facts(res)), res);
  const withRcpt = classifyOrg(org('globex.com', [sender('bob@globex.com', [], 1)], [rcpt('ann@globex.com')]), { acceptsMail: true });
  assert('an org with an unchecked sender is never domain-only', withRcpt.state === 'sender-unchecked', withRcpt);
});

run('unverified-sender', () => {
  const res = classifyOrg(org('globex.com', [sender('bob@globex.com', ['trusted', 'caution'])]), {});
  assert('a caution message → unverified-sender', res.state === 'unverified-sender', res);
});

run('domain-only', () => {
  const res = classifyOrg(org('umbrella.org', [], [rcpt('dave@umbrella.org')]),
    { acceptsMail: true, lookalikeOf: null, nameMismatches: [] });
  assert('To/Cc only with clean checks → domain-only', res.state === 'domain-only', res);
  assert('facts say "CC only"', /CC only/.test(facts(res)), res);
  const unknown = classifyOrg(org('umbrella.org', [], [rcpt('dave@umbrella.org')]), { acceptsMail: null });
  assert('MX lookup error (null) is never flagged', unknown.state === 'domain-only', unknown);
  const noChecks = classifyOrg(org('umbrella.org', [], [rcpt('dave@umbrella.org')]));
  assert('missing checks object → domain-only', noChecks.state === 'domain-only', noChecks);
});

run('flagged', () => {
  const look = classifyOrg(org('guidepoint-security.co', [], [rcpt('x@guidepoint-security.co')]),
    { acceptsMail: true, lookalikeOf: 'guidepointsecurity.com', nameMismatches: [] });
  assert('lookalike → flagged', look.state === 'flagged', look);
  assert('facts say "looks like guidepointsecurity.com"', /looks like guidepointsecurity\.com/.test(facts(look)), look);
  const noMx = classifyOrg(org('nomail.example', [], [rcpt('x@nomail.example')]), { acceptsMail: false });
  assert('no MX (acceptsMail false) → flagged', noMx.state === 'flagged', noMx);
  assert('facts say "doesn\'t accept mail"', /doesn't accept mail/.test(facts(noMx)), noMx);
  const name = classifyOrg(org('evil.com', [], [rcpt('x@evil.com')]),
    { acceptsMail: true, lookalikeOf: null, nameMismatches: ['x@evil.com'] });
  assert('display-name mismatch → flagged', name.state === 'flagged', name);
  assert('facts say "name doesn\'t match address"', /name doesn't match address/.test(facts(name)), name);
});

run('own', () => {
  const res = classifyOrg(org('acme.com', [sender('alice@acme.com', ['trusted'])], [rcpt(ME)], true), {});
  assert('your root domain → own', res.state === 'own', res);
  assert('facts say "your org"', /your org/.test(facts(res)), res);
  const ownOnly = classifyOrg(org('acme.com', [], [rcpt(ME)], true), { acceptsMail: false });
  assert('own domain is never flagged by domain checks', ownOnly.state === 'own', ownOnly);
  // A message claiming your own domain with incomplete auth is a BEC vector:
  // it must not hide behind a green "your org" check.
  const spoofOwn = classifyOrg(org('acme.com', [sender('ceo@acme.com', ['caution'])], [rcpt(ME)], true), {});
  assert('own domain with a caution sender → unverified-sender', spoofOwn.state === 'unverified-sender', spoofOwn);
  assert('own caution facts say "your org" and "auth incomplete"',
    /your org/.test(facts(spoofOwn)) && /auth incomplete/.test(facts(spoofOwn)), spoofOwn);
  // A collapsed, unchecked own-domain message could be a spoof too: same
  // partial-check rule as other orgs, so no reassuring check mark.
  const partialOwn = classifyOrg(org('acme.com', [sender('ceo@acme.com', ['trusted'], 3)], [rcpt(ME)], true), {});
  assert('own domain with unchecked colleague messages → sender-unchecked', partialOwn.state === 'sender-unchecked', partialOwn);
  assert('partial own facts say "your org" and "1 of 3 checked"',
    /your org/.test(facts(partialOwn)) && /1 of 3 checked/.test(facts(partialOwn)), partialOwn);
  const noneOwn = classifyOrg(org('acme.com', [sender('ceo@acme.com', [], 2)], [rcpt(ME)], true), {});
  assert('own domain with no checked colleague message → sender-unchecked', noneOwn.state === 'sender-unchecked', noneOwn);
  assert('unchecked own facts say "your org" and "0 of 2 checked"',
    /your org/.test(facts(noneOwn)) && /0 of 2 checked/.test(facts(noneOwn)), noneOwn);
  // Your own messages must be checked or confirmed sent (isSentByMeHeaders):
  // a collapsed message from your address could be a spoof.
  const you = { email: ME, name: 'Me', label: 'You', isYou: true, sentCount: 2, checks: [], confirmedSent: 0 };
  const mine = classifyOrg(org('acme.com', [you, sender('alice@acme.com', ['trusted'])], [], true), {});
  assert('unchecked messages from your address make the own row sender-unchecked', mine.state === 'sender-unchecked', mine);
  const youSent = { ...you, confirmedSent: 2 };
  const mineSent = classifyOrg(org('acme.com', [youSent, sender('alice@acme.com', ['trusted'])], [], true), {});
  assert('messages confirmed as sent by you keep the row own', mineSent.state === 'own', mineSent);
});

console.log('end to end: intro thread');
run('e2e', () => {
  const r = buildThreadParticipants({ printView: introPrintView, rawMessages: introRaw, userEmail: ME });
  const states = {};
  for (const o of groupByOrg(r, ME)) states[o.domain] = classifyOrg(o, { acceptsMail: true, lookalikeOf: null, nameMismatches: [] }).state;
  assert('acme.com → own', states['acme.com'] === 'own', states);
  assert('initech.co.uk → verified', states['initech.co.uk'] === 'verified', states);
  assert('globex.com → sender-unchecked', states['globex.com'] === 'sender-unchecked', states);
  assert('umbrella.org → domain-only', states['umbrella.org'] === 'domain-only', states);
});

console.log('unparsed print-view senders fail closed');
run('unparsed', () => {
  const pv = [...introPrintView, { from: null, unparsed: true, date: 'Mon, 28 Dec 2026 13:00:00 +0000', to: [{ name: 'Zed', email: 'zed@zeta.com' }], cc: [] }];
  const r = buildThreadParticipants({ printView: pv, rawMessages: introRaw, userEmail: ME });
  assert('unparsedCount counts messages with no readable sender', r.unparsedCount === 1, r.unparsedCount);
  assert('their To/Cc still become participants', r.recipients.some(x => x.email === 'zed@zeta.com'), r.recipients);
  const clean = buildThreadParticipants({ printView: introPrintView, rawMessages: introRaw, userEmail: ME });
  assert('unparsedCount is 0 when every sender parsed', clean.unparsedCount === 0, clean.unparsedCount);
  const amb = [...introPrintView.slice(0, 1).map(m => ({ ...m, ambiguous: true })), ...introPrintView.slice(1)];
  const ra = buildThreadParticipants({ printView: amb, rawMessages: introRaw, userEmail: ME });
  assert('ambiguousCount counts messages whose To/Cc could not be read unambiguously', ra.ambiguousCount === 1, ra.ambiguousCount);
  assert('ambiguousCount is 0 otherwise', clean.ambiguousCount === 0, clean.ambiguousCount);
  const loc = introPrintView.map(m => ({ ...m, to: [], cc: [], recipientsUnchecked: true }));
  const rl = buildThreadParticipants({ printView: loc, rawMessages: introRaw, userEmail: ME });
  assert('recipientsUncheckedCount counts messages with unrecognized To/Cc labels', rl.recipientsUncheckedCount === 3, rl.recipientsUncheckedCount);
  assert('unrecognized labels are not counted as ambiguous', rl.ambiguousCount === 0, rl.ambiguousCount);
});


console.log('normalizePrintViewDate makes print-view dates parseable');
run('normalizePrintViewDate', () => {
  const want = new Date(2026, 11, 28, 10, 15).getTime();
  const cases = {
    'Mon, Dec 28, 2026 at 10:15 AM': want,
    'Mon, Dec 28, 2026, 10:15 AM (2 days ago)': want,
    'Mon, Dec 28, 2026 at 10:15 AM': want,
    'Mon, Dec 28, 2026 at 10:15 AM (2 days ago)': want,
    'Mon, Dec 28, 2026 at 10:15 AM': want,
  };
  for (const [input, expected] of Object.entries(cases)) {
    const out = normalizePrintViewDate(input);
    assert(`${JSON.stringify(input)} parses to 10:15 local`, Date.parse(out) === expected, out);
    assert(`${JSON.stringify(input)} has no nbsp / U+202F left`, !/[  ]/.test(out), out);
  }
  assert('empty string -> empty string', normalizePrintViewDate('') === '', normalizePrintViewDate(''));
  assert('undefined -> empty string', normalizePrintViewDate(undefined) === '', normalizePrintViewDate(undefined));
  assert('null -> empty string', normalizePrintViewDate(null) === '', normalizePrintViewDate(null));
});

console.log('your own sent messages (no Authentication-Results)');
run('own-sent', () => {
  const pv = [...introPrintView, { from: p('Me', ME), to: [p('Bob B', 'bob@globex.com')], cc: [], date: pvDate(12) }];
  const raw = [...introRaw, { id: 'm9', fromEmail: ME, date: rawDate(12), authResults: null, sentByMe: true }];
  const r = buildThreadParticipants({ printView: pv, rawMessages: raw, userEmail: ME });
  const me = r.senders.find(s => s.isYou);
  assert('a message you sent with no auth results adds no caution check', me && !(me.checks || []).includes('caution'), me);
  const own = groupByOrg(r, ME).find(o => o.isOwn);
  const res = classifyOrg(own, {});
  assert('own org stays "own" (not auth incomplete) when you replied', res.state === 'own', res);

  const spoof = [...introRaw, { id: 'm9', fromEmail: ME, date: rawDate(12), authResults: FAIL }];
  const rs = buildThreadParticipants({ printView: pv, rawMessages: spoof, userEmail: ME });
  const ownSpoof = classifyOrg(groupByOrg(rs, ME).find(o => o.isOwn), {});
  assert('a message "from you" that arrives with failing auth is still checked and fails', ownSpoof.state === 'failed', ownSpoof);

  // Your own messages must be accounted for too: an unchecked (collapsed)
  // message from your address could be a spoof.
  const pv2 = [...pv, { from: p('Me', ME), to: [p('Bob B', 'bob@globex.com')], cc: [], date: pvDate(15) }];
  const rPartial = buildThreadParticipants({ printView: pv2, rawMessages: raw, userEmail: ME });
  const ownPartial = classifyOrg(groupByOrg(rPartial, ME).find(o => o.isOwn), {});
  assert('own org with an unchecked message from your address is sender-unchecked, not own',
    ownPartial.state === 'sender-unchecked' && /1 of 2|2 of 3/.test(ownPartial.facts.join(' ')), ownPartial);
  const meP = rPartial.senders.find(s => s.isYou);
  assert('confirmed-sent messages are counted on the sender', meP && meP.confirmedSent === 1, meP);

  // A raw message with a readable From but no Date still counts (caution)
  const undated = [...introRaw, { id: 'm7', fromEmail: 'bob@globex.com', date: '', authResults: null }];
  const rUndated = buildThreadParticipants({ printView: introPrintView, rawMessages: undated, userEmail: ME });
  const bob = rUndated.senders.find(s => s.email === 'bob@globex.com');
  assert('undated raw message matched by address when unambiguous → caution', bob && bob.checks.includes('caution'), bob);

  const unknown = [...introRaw, { id: 'm9', fromEmail: ME, date: rawDate(12), authResults: null }];
  const ru = buildThreadParticipants({ printView: pv, rawMessages: unknown, userEmail: ME });
  const ownUnknown = classifyOrg(groupByOrg(ru, ME).find(o => o.isOwn), {});
  assert('a message from your address with no auth results that is NOT confirmed sent stays caution (fail closed)',
    ownUnknown.state === 'unverified-sender', ownUnknown);
});

console.log('consumer mail account: your provider is not "your org"');
run('consumer-own', () => {
  const GME = 'jay@gmail.com';
  const pv = [
    { from: p('Jay', GME), to: [p('Bob B', 'bob@globex.com')], cc: [p('ceo@company.com', 'attacker@gmail.com')], date: pvDate(1) },
  ];
  const raw = [{ id: 'g1', fromEmail: GME, date: rawDate(1), authResults: null, sentByMe: true }];
  const r = buildThreadParticipants({ printView: pv, rawMessages: raw, userEmail: GME });
  const orgs = groupByOrg(r, GME);
  const gmail = orgs.find(o => o.domain === 'gmail.com');
  assert('gmail.com account: gmail.com org is not isOwn', gmail && gmail.isOwn === false, gmail);
  assert('gmail.com org still holds you and the CC stranger', gmail &&
    gmail.senders.map(s => s.email).join() === GME && gmail.recipients.map(x => x.email).join() === 'attacker@gmail.com', gmail);
  assert('gmail.com org gets To/Cc domain checks (name mismatch can run)', orgNeedsDomainChecks(gmail) === true, gmail);
  const flagged = classifyOrg(gmail, { acceptsMail: null, lookalikeOf: null, nameMismatches: ['attacker@gmail.com'] });
  assert('CC whose display name is another address is flagged, not "own"', flagged.state === 'flagged', flagged);
  assert('flagged facts say the name does not match', /name doesn't match address/.test(facts(flagged)), flagged);
  assert('no "your org" fact on a consumer provider row', !/your org/.test(facts(flagged)), flagged);
  const clean = classifyOrg(gmail, { acceptsMail: null, lookalikeOf: null, nameMismatches: [] });
  assert('clean consumer row is not labelled "your org"', !/your org/.test(facts(clean)) && clean.state !== 'flagged', clean);

  const onlyMe = groupByOrg(buildThreadParticipants({
    printView: [{ from: p('Jay', GME), to: [p('Bob B', 'bob@globex.com')], cc: [], date: pvDate(1) }],
    rawMessages: raw, userEmail: GME,
  }), GME).find(o => o.domain === 'gmail.com');
  const onlyMeRes = classifyOrg(onlyMe, {});
  assert('row with only your confirmed-sent messages is not sender-unchecked', onlyMeRes.state === 'own', onlyMeRes);

  const unconfirmed = groupByOrg(buildThreadParticipants({
    printView: [{ from: p('Jay', GME), to: [p('Bob B', 'bob@globex.com')], cc: [], date: pvDate(1) }],
    rawMessages: [], userEmail: GME,
  }), GME).find(o => o.domain === 'gmail.com');
  const unconfirmedRes = classifyOrg(unconfirmed, {});
  assert('unchecked message from your consumer address is sender-unchecked', unconfirmedRes.state === 'sender-unchecked', unconfirmedRes);

  // A corporate account keeps its own-org row and skips domain checks there.
  const corp = groupByOrg(buildThreadParticipants({ printView: introPrintView, rawMessages: introRaw, userEmail: ME }), ME);
  assert('corporate own org: no domain checks', orgNeedsDomainChecks(corp.find(o => o.isOwn)) === false);
  assert('org with another sender: no domain checks', orgNeedsDomainChecks(corp.find(o => o.domain === 'globex.com')) === false);
  assert('To/Cc-only org: domain checks', orgNeedsDomainChecks(corp.find(o => o.domain === 'umbrella.org')) === true);
});


console.log('undated raw records: ambiguity and the raw cap');
run('undated-ambiguous', () => {
  const pv = [
    { from: p('Bob B', 'bob@globex.com'), to: [p('Me', ME)], cc: [], date: pvDate(1) },
    { from: p('Bob B', 'bob@globex.com'), to: [p('Me', ME)], cc: [], date: pvDate(5) },
  ];
  const raw = [{ id: 'u1', fromEmail: 'bob@globex.com', date: '', authResults: PASS }];
  const r = buildThreadParticipants({ printView: pv, rawMessages: raw, userEmail: ME });
  const bob = r.senders.find(s => s.email === 'bob@globex.com');
  assert('undated record is not credited when the sender has 2 unmatched messages', bob && bob.checks.length === 0, bob);
  const res = classifyOrg(groupByOrg(r, ME).find(o => o.domain === 'globex.com'), {});
  assert('that org stays sender-unchecked', res.state === 'sender-unchecked', res);

  // 20 dated records fill THREAD_MESSAGE_CAP; the undated one sorts last and is dropped.
  const pvCap = [];
  const rawCap = [];
  for (let m = 0; m < 20; m++) {
    pvCap.push({ from: p('Alice', 'alice@acme.com'), to: [p('Bob B', 'bob@globex.com')], cc: [], date: pvDate(m) });
    rawCap.push({ id: `a${m}`, fromEmail: 'alice@acme.com', date: rawDate(m), authResults: PASS });
  }
  pvCap.push({ from: p('Bob B', 'bob@globex.com'), to: [p('Alice', 'alice@acme.com')], cc: [], date: pvDate(30) });
  rawCap.push({ id: 'u2', fromEmail: 'bob@globex.com', date: '', authResults: FAIL });
  const rc = buildThreadParticipants({ printView: pvCap, rawMessages: rawCap, userEmail: ME });
  const bobCap = rc.senders.find(s => s.email === 'bob@globex.com');
  assert('undated record past THREAD_MESSAGE_CAP adds no check', bobCap && bobCap.checks.length === 0, bobCap);
  const globexCap = classifyOrg(groupByOrg(rc, ME).find(o => o.domain === 'globex.com'), {});
  assert('undated record past THREAD_MESSAGE_CAP leaves its org sender-unchecked', globexCap.state === 'sender-unchecked', globexCap);
  const alice = rc.senders.find(s => s.email === 'alice@acme.com');
  assert('the 20 dated records are all credited', alice && alice.checks.length === 20, alice && alice.checks.length);
});

// One shared cap for the thread lists: message ids, raw messages and MX
// lookups in content.js; the AI prompt lists in page-fetch.js (MAIN world,
// so it keeps its own constant that points back at THREAD_MESSAGE_CAP).
{
  const capDefs = src.match(/const THREAD_MESSAGE_CAP = (\d+);/g) || [];
  assert('content.js defines THREAD_MESSAGE_CAP once', capDefs.length === 1, capDefs);
  assert('THREAD_MESSAGE_CAP is 20', /const THREAD_MESSAGE_CAP = 20;/.test(src));
  for (const fn of ['getThreadMessageIds', 'buildThreadParticipants', 'checkThreadParticipants']) {
    const body = extractFunction(src, fn);
    assert(`${fn} uses THREAD_MESSAGE_CAP`, /THREAD_MESSAGE_CAP/.test(body));
    assert(`${fn} has no separate cap of 20`, !/(?:CAP|cap)\s*=\s*20\b/.test(body));
  }
  const pf = fs.readFileSync(path.join(__dirname, '..', 'src', 'page-fetch.js'), 'utf8');
  const prompt = extractFunction(pf, 'buildAiUserPrompt');
  assert('buildAiUserPrompt thread lists use a named cap that references THREAD_MESSAGE_CAP',
    /const THREAD_LIST_CAP = 20;[^\n]*THREAD_MESSAGE_CAP/.test(prompt)
    && /verified\.slice\(0, THREAD_LIST_CAP\)/.test(prompt) && /flagged\.slice\(0, THREAD_LIST_CAP\)/.test(prompt));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
