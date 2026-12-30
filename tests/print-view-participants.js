/**
 * Assertions for the Gmail print-view participant parser (issue #79).
 *
 * Gmail's print view (`?view=pt&search=all&permthid=<thread-perm-id>`) renders
 * every message in a thread as a `table.message`: a sender row (name, address,
 * date), then `To:` / `Cc:` header rows, then a body cell. The parser must read
 * ONLY the header rows of each `table.message` and never the body cell, so
 * quoted or attacker-written "From:/To:/Cc:" lines in a body cannot add people
 * to the participant list.
 *
 * Contract under test (src/page-fetch.js, MAIN world, uses DOMParser):
 *   parsePrintViewParticipants(html) -> Array<{
 *     from: { name: string, email: string },
 *     date: string,                         // Gmail's rendered date text
 *     to:   Array<{ name: string, email: string }>,
 *     cc:   Array<{ name: string, email: string }>,
 *   }>
 * Emails are lowercased. Missing To/Cc rows yield empty arrays.
 *
 * Run: node tests/print-view-participants.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const pfSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'page-fetch.js'), 'utf8');

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

/** Load page-fetch.js in a sandbox and return its parsePrintViewParticipants. */
function loadParser() {
  const { window: domWin } = new JSDOM('<!doctype html><html><body></body></html>');
  const win = {
    location: { origin: 'https://mail.google.com', pathname: '/mail/u/0/' },
    addEventListener: () => {},
    postMessage: () => {},
    DOMParser: domWin.DOMParser,
  };
  win.window = win;
  const ctx = vm.createContext({
    window: win,
    document: domWin.document,
    DOMParser: domWin.DOMParser,
    console, URL, setTimeout, clearTimeout,
    fetch: async () => ({ ok: true, text: async () => '' }),
  });
  vm.runInContext(pfSrc, ctx);
  return typeof ctx.parsePrintViewParticipants === 'function' ? ctx.parsePrintViewParticipants : null;
}

/** One `table.message`, shaped like Gmail's print view markup. */
function messageTable({ fromName, fromEmail, date, to, cc, body }) {
  const rows = [
    '<table width=100% cellpadding=0 cellspacing=0 border=0 class="message">',
    '<tr>',
    `<td><font size=-1><b>${fromName}</b> &lt;${fromEmail}&gt;</font></td>`,
    `<td align=right><font size=-1>${date}</font></td>`,
    '</tr>',
  ];
  if (to !== undefined || cc !== undefined) {
    rows.push('<tr><td colspan=2><font size=-1 class="recipient">');
    if (to !== undefined) rows.push(`<div>To: ${to}</div>`);
    if (cc !== undefined) rows.push(`<div>Cc: ${cc}</div>`);
    rows.push('</font></td></tr>');
  }
  rows.push(
    '<tr><td colspan=2>',
    '<table width=100% cellpadding=12 cellspacing=0 border=0><tr><td>',
    `<div style="overflow: hidden;"><font size=-1>${body}</font></div>`,
    '</td></tr></table>',
    '</td></tr>',
    '</table>',
  );
  return rows.join('\n');
}

function printViewPage(messages) {
  return [
    '<html><head><title>Gmail - Intro: Acme &lt;&gt; Globex</title></head><body>',
    '<div class="bodycontainer">',
    '<table width=100% cellpadding=0 cellspacing=0 border=0>',
    '<tr><td><font size=+1><b>Intro: Acme &lt;&gt; Globex</b></font><br>',
    '<font size=-1 color=#777>3 messages</font></td></tr>',
    '</table>',
    '<hr>',
    messages.map(messageTable).join('\n<hr>\n'),
    '</div>',
    '</body></html>',
  ].join('\n');
}

// Body cells carry fake header lines, including a quoted reply block, plain
// header-looking lines and a fake `table.message` nested inside the body.
const INJECTED_BODY = [
  'Thanks for the intro!<br><br>',
  'From: Mallory &lt;mallory@evil.example&gt;<br>',
  'To: Trudy &lt;trudy@evil.example&gt;<br>',
  'Cc: eve@evil.example, "Phish, Team" &lt;team@phish.example&gt;<br>',
  '<blockquote class="gmail_quote">',
  'On Mon, Dec 28, 2026 at 9:00 AM Quoted &lt;quoted@evil.example&gt; wrote:<br>',
  '<div>From: Fake Sender &lt;fake@evil.example&gt;</div>',
  '<div>To: Fake To &lt;fake-to@evil.example&gt;</div>',
  '<div>Cc: Fake Cc &lt;fake-cc@evil.example&gt;</div>',
  '</blockquote>',
  '<table class="message"><tr><td><b>Nested</b> &lt;nested@evil.example&gt;</td>',
  '<td>Tue, Dec 29, 2026 at 1:00 AM</td></tr>',
  '<tr><td colspan=2><font class="recipient"><div>To: nested-to@evil.example</div></font></td></tr></table>',
].join('\n');

const FIXTURE = printViewPage([
  {
    fromName: 'Alice Smith',
    fromEmail: 'Alice@Acme.com',
    date: 'Mon, Dec 28, 2026 at 10:15 AM',
    to: 'Bob Jones &lt;bob@globex.com&gt;',
    cc: '"Doe, Jane" &lt;jane@acme.com&gt;, carol@initech.com',
    body: 'Bob, meet Jane. Jane, meet Bob.',
  },
  {
    fromName: 'Bob Jones',
    fromEmail: 'bob@globex.com',
    date: 'Mon, Dec 28, 2026 at 11:02 AM',
    to: 'Alice Smith &lt;alice@acme.com&gt;',
    cc: undefined,
    body: INJECTED_BODY,
  },
  {
    fromName: 'Jane Doe',
    fromEmail: 'jane@acme.com',
    date: 'Mon, Dec 28, 2026 at 12:30 PM',
    to: undefined,
    cc: undefined,
    body: 'From: spoof@evil.example<br>To: spoof2@evil.example<br>Cc: spoof3@evil.example',
  },
]);

function allEmails(messages) {
  const out = [];
  for (const m of messages) {
    if (m.from && m.from.email) out.push(m.from.email);
    for (const r of m.to || []) out.push(r.email);
    for (const r of m.cc || []) out.push(r.email);
  }
  return out;
}

function emails(list) {
  return (list || []).map(r => r.email);
}

console.log('\n=== print-view participant parser ===');

const parse = loadParser();
assert('parsePrintViewParticipants is defined in src/page-fetch.js', parse !== null);

if (parse) {
  const messages = Array.from(parse(FIXTURE) || []);

  assert('one record per top-level table.message (nested body table ignored)', messages.length === 3, messages.length);

  const [m1, m2, m3] = messages;

  // Message 1: sender, To and Cc header rows
  assert('msg1 sender email (lowercased)', m1 && m1.from && m1.from.email === 'alice@acme.com', m1 && m1.from);
  assert('msg1 sender name', m1 && m1.from && m1.from.name === 'Alice Smith', m1 && m1.from);
  assert('msg1 date text', m1 && m1.date === 'Mon, Dec 28, 2026 at 10:15 AM', m1 && m1.date);
  assert('msg1 To', m1 && JSON.stringify(emails(m1.to)) === JSON.stringify(['bob@globex.com']), m1 && m1.to);
  assert('msg1 To name', m1 && m1.to && m1.to[0] && m1.to[0].name === 'Bob Jones', m1 && m1.to);
  assert('msg1 Cc (quoted name with comma, bare address)',
    m1 && JSON.stringify(emails(m1.cc)) === JSON.stringify(['jane@acme.com', 'carol@initech.com']), m1 && m1.cc);
  assert('msg1 Cc quoted name kept whole', m1 && m1.cc && m1.cc[0] && m1.cc[0].name === 'Doe, Jane', m1 && m1.cc);

  // Message 2: body has fake From/To/Cc lines, a quote block and a nested table.message
  assert('msg2 sender from header row', m2 && m2.from && m2.from.email === 'bob@globex.com', m2 && m2.from);
  assert('msg2 To from header row only', m2 && JSON.stringify(emails(m2.to)) === JSON.stringify(['alice@acme.com']), m2 && m2.to);
  assert('msg2 has no Cc row, so Cc is empty', m2 && Array.isArray(m2.cc) && m2.cc.length === 0, m2 && m2.cc);

  // Message 3: no To/Cc rows at all, body with bare fake header lines
  assert('msg3 sender', m3 && m3.from && m3.from.email === 'jane@acme.com', m3 && m3.from);
  assert('msg3 To empty', m3 && Array.isArray(m3.to) && m3.to.length === 0, m3 && m3.to);
  assert('msg3 Cc empty', m3 && Array.isArray(m3.cc) && m3.cc.length === 0, m3 && m3.cc);

  // Body injection: no address from any body cell reaches the participants
  const found = allEmails(messages);
  const leaked = found.filter(e => /evil\.example|phish\.example/.test(e));
  assert('no body-injected address appears in participants', leaked.length === 0, leaked);
  assert('participant set is exactly the header-row addresses',
    JSON.stringify([...new Set(found)].sort()) === JSON.stringify(
      ['alice@acme.com', 'bob@globex.com', 'carol@initech.com', 'jane@acme.com']),
    [...new Set(found)].sort());

  // Display names that contain address syntax must not replace the real address
  const SPOOF = printViewPage([
    {
      fromName: 'Patrick &lt;ceo@victim.com&gt;',
      fromEmail: 'attacker@evil.com',
      date: 'Tue, Dec 29, 2026 at 9:00 AM',
      to: 'Patrick &lt;ceo@victim.com&gt; &lt;to-real@evil.com&gt;',
      cc: 'Pat" &lt;cfo@victim.com&gt; &lt;cc-real@evil.com&gt;, "victim@x.com, x" &lt;cc2@evil.com&gt;',
      body: 'hi',
    },
  ]);
  const [s1] = Array.from(parse(SPOOF) || []);
  assert('sender: address in <b> display name ignored, real address used',
    s1 && s1.from && s1.from.email === 'attacker@evil.com', s1 && s1.from);
  assert('sender: display name kept as shown', s1 && s1.from && s1.from.name === 'Patrick <ceo@victim.com>', s1 && s1.from);
  assert('To: last <...> in a token is the address',
    s1 && JSON.stringify(emails(s1.to)) === JSON.stringify(['to-real@evil.com']), s1 && s1.to);
  assert('Cc: unbalanced quote and comma-in-quoted-name do not inject victim addresses',
    s1 && JSON.stringify(emails(s1.cc)) === JSON.stringify(['cc-real@evil.com', 'cc2@evil.com']), s1 && s1.cc);
  const spoofLeak = allEmails(s1 ? [s1] : []).filter(e => /victim/.test(e));
  assert('no victim address from a display name reaches participants', spoofLeak.length === 0, spoofLeak);

  // Sender cell without <b>: only an address anchored at the end of the cell counts
  const noBold = '<html><body><table class="message"><tr>'
    + '<td><font size=-1>Patrick &lt;ceo@victim.com&gt; &lt;attacker@evil.com&gt;</font></td>'
    + '<td align=right>Tue, Dec 29, 2026</td></tr></table></body></html>';
  const [nb] = Array.from(parse(noBold) || []);
  assert('sender without <b>: trailing address used', nb && nb.from && nb.from.email === 'attacker@evil.com', nb && nb.from);

  // Sender cell whose non-name part holds two addresses is skipped
  const twoAddr = '<html><body><table class="message"><tr>'
    + '<td><font size=-1><b>X</b> &lt;a@evil.com&gt; &lt;b@evil.com&gt;</font></td>'
    + '<td align=right>Tue, Dec 29, 2026</td></tr></table></body></html>';
  const ta = Array.from(parse(twoAddr) || []);
  assert('sender with two addresses outside <b> fails closed: record kept, marked unparsed',
    ta.length === 1 && ta[0].unparsed === true && ta[0].from === null, ta);

  // Commas/semicolons inside a balanced quoted display name never split
  const quoted = printViewPage([{
    fromName: 'Real', fromEmail: 'real@evil.com', date: 'Tue, Dec 29, 2026 at 9:00 AM',
    to: '"Pat &lt;cfo@victim.com&gt;, x" &lt;real-to@evil.com&gt;',
    cc: '"Pat &lt;cfo@victim.com&gt;; x" &lt;real-cc@evil.com&gt;, "Esc \\" &lt;ceo@victim.com&gt;, y" &lt;esc@evil.com&gt;',
    body: 'hi',
  }]);
  const [q] = Array.from(parse(quoted) || []);
  assert('quoted name with comma and <addr> does not inject',
    q && JSON.stringify(emails(q.to)) === JSON.stringify(['real-to@evil.com']), q && q.to);
  assert('quoted name with semicolon, and escaped quote, do not inject',
    q && JSON.stringify(emails(q.cc)) === JSON.stringify(['real-cc@evil.com', 'esc@evil.com']), q && q.cc);

  // A quote opens a quoted name only at the start of a token, and closes only
  // right before the <address>; otherwise it is a literal character
  const stray = printViewPage([{
    fromName: 'Real', fromEmail: 'real@evil.com', date: 'Tue, Dec 29, 2026 at 9:00 AM',
    to: 'Pat"x &lt;a@evil.com&gt;, ceo@acme-look.com, y" &lt;b@evil.com&gt;',
    cc: '"Smith" x, hidden@evil.com, "y" &lt;c@evil.com&gt;',
    body: 'hi',
  }]);
  const [st] = Array.from(parse(stray) || []);
  assert('mid-token quote is literal: no address hidden',
    st && JSON.stringify(emails(st.to)) === JSON.stringify(['a@evil.com', 'ceo@acme-look.com', 'b@evil.com']), st && st.to);
  assert('an address the parser could not read marks the record ambiguous (fail closed)',
    st && st.ambiguous === true, st);
  assert('ambiguous list injects nothing from inside a quoted name',
    st && JSON.stringify(emails(st.cc)) === JSON.stringify(['c@evil.com']), st && st.cc);

  const okList = printViewPage([{
    fromName: 'A', fromEmail: 'a@acme.com', date: 'Tue', to: '"Doe, Jane" &lt;jane@acme.com&gt;, carol@initech.com', body: 'hi',
  }]);
  const [ok] = Array.from(parse(okList) || []);
  assert('normal quoted list is not ambiguous', ok && ok.ambiguous !== true, ok);

  const atName = printViewPage([{
    fromName: 'A', fromEmail: 'a@acme.com', date: 'Tue', cc: '"victim@x.com, x" &lt;cc2@evil.com&gt;', body: 'hi',
  }]);
  const [an] = Array.from(parse(atName) || []);
  assert('address-like text in a display name marks the record ambiguous', an && an.ambiguous === true, an);
  assert('...but the name\'s address is never emitted', an && JSON.stringify(emails(an.cc)) === JSON.stringify(['cc2@evil.com']), an && an.cc);

  // A display name that is just the token's own address is common and harmless
  const selfName = printViewPage([{
    fromName: 'A', fromEmail: 'a@acme.com', date: 'Tue',
    to: '"bob@x.com" &lt;bob@x.com&gt;, Carol@Initech.com &lt;carol@initech.com&gt;', body: 'hi',
  }]);
  const [sn] = Array.from(parse(selfName) || []);
  assert('address used as its own display name is not ambiguous', sn && sn.ambiguous !== true, sn);
  assert('...and both addresses are read',
    sn && JSON.stringify(emails(sn.to)) === JSON.stringify(['bob@x.com', 'carol@initech.com']), sn && sn.to);
  const otherName = printViewPage([{
    fromName: 'A', fromEmail: 'a@acme.com', date: 'Tue', to: '"ceo@victim.com" &lt;bob@x.com&gt;', body: 'hi',
  }]);
  const [on] = Array.from(parse(otherName) || []);
  assert('a display name with a DIFFERENT address still marks the record ambiguous', on && on.ambiguous === true, on);

  const unbalanced = printViewPage([{
    fromName: 'A', fromEmail: 'a@acme.com', date: 'Tue', to: '"Open &lt;x@evil.com&gt;, y@acme.com', body: 'hi',
  }]);
  const [ub] = Array.from(parse(unbalanced) || []);
  assert('unbalanced quote marks the record ambiguous', ub && ub.ambiguous === true, ub);

  // Nameless senders: a cell that is only an address, with or without <b>
  const bareBold = '<html><body><table class="message"><tr>'
    + '<td><font size=-1><b>solo@acme.com</b></font></td><td align=right>Tue</td></tr></table></body></html>';
  const [bb] = Array.from(parse(bareBold) || []);
  assert('nameless sender in <b> parsed', bb && bb.from && bb.from.email === 'solo@acme.com' && bb.from.name === '', bb && bb.from);
  const bare = '<html><body><table class="message"><tr>'
    + '<td><font size=-1>solo2@acme.com</font></td><td align=right>Tue</td></tr></table></body></html>';
  const [b2] = Array.from(parse(bare) || []);
  assert('nameless bare sender parsed', b2 && b2.from && b2.from.email === 'solo2@acme.com', b2 && b2.from);

  // Unparseable sender (quoted local part) keeps its To/Cc and is marked unparsed
  const qlocal = '<html><body><table class="message"><tr>'
    + '<td><font size=-1><b>J</b> &lt;"john smith"@acme.com&gt;</font></td><td align=right>Tue</td></tr>'
    + '<tr><td colspan=2><font class="recipient"><div>To: kept@acme.com</div></font></td></tr></table></body></html>';
  const [ql] = Array.from(parse(qlocal) || []);
  assert('unparseable sender: record kept with unparsed flag and its To',
    ql && ql.unparsed === true && ql.from === null && JSON.stringify(emails(ql.to)) === JSON.stringify(['kept@acme.com']), ql);

  // Localized Gmail UI (labels not in English): header rows exist but no
  // To/Cc label is recognized anywhere in the thread → every record is marked
  // ambiguous (fail closed) instead of a falsely clean empty recipient list.
  const localized = '<html><body>'
    + '<table class="message"><tr><td><font size=-1><b>Alice</b> &lt;alice@acme.com&gt;</font></td><td align=right>Mo., 28. Dez. 2026 um 10:15</td></tr>'
    + '<tr><td colspan=2><font class="recipient"><div>An: Bob &lt;bob@globex.com&gt;</div><div>Kopie: eve@initech.com</div></font></td></tr>'
    + '<tr><td colspan=2><table><tr><td>Hallo</td></tr></table></td></tr></table>'
    + '<table class="message"><tr><td><font size=-1><b>Bob</b> &lt;bob@globex.com&gt;</font></td><td align=right>Mo., 28. Dez. 2026 um 11:02</td></tr>'
    + '<tr><td colspan=2><font class="recipient"><div>An: alice@acme.com</div></font></td></tr>'
    + '<tr><td colspan=2><table><tr><td>Danke</td></tr></table></td></tr></table>'
    + '</body></html>';
  const loc = Array.from(parse(localized) || []);
  assert('localized labels: both records kept', loc.length === 2, loc.length);
  assert('localized labels: every record is marked recipientsUnchecked (neutral), not ambiguous',
    loc.length === 2 && loc.every(m => m.recipientsUnchecked === true && m.ambiguous !== true), loc);
  assert('localized labels: no recipients invented', loc.every(m => m.to.length === 0 && m.cc.length === 0), loc);

  // English thread where only some messages have recipient rows: no change.
  const mixed = Array.from(parse(FIXTURE) || []);
  assert('English thread: records without To/Cc rows are not marked ambiguous', mixed.every(m => m.ambiguous !== true), mixed.map(m => m.ambiguous));

  // Degenerate input
  const empty = Array.from(parse('<html><body><p>No messages</p></body></html>') || []);
  assert('page with no table.message yields []', empty.length === 0, empty);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
