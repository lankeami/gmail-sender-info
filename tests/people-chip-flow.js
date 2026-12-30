/**
 * jsdom flow test for the thread-participants chip, org list and INTRO line
 * (issue #79, spec docs/superpowers/specs/2026-12-29-thread-participants-design.md).
 * Extracts the real functions from src/content.js (and the print-view parser
 * from src/page-fetch.js) at runtime and runs them against a jsdom banner.
 * Run: node tests/people-chip-flow.js
 *
 * Contract under test (src/content.js):
 *
 * createPeopleChip() -> HTMLElement
 *   A `.gsi-people-chip.gsi-people-chip-loading` element whose text is
 *   "Checking people…" (U+2026).
 *
 * createPeopleList() -> HTMLElement
 *   An empty `.gsi-people-list`, hidden until renderPeople() fills it.
 *
 * renderPeople(chip, list, { rows, uniqueCount })
 *   rows: [{ domain, isOwn, senders, recipients, state, facts }] (groupByOrg()
 *         output with classifyOrg()'s { state, facts } spread onto each org).
 *   uniqueCount: unique addresses including you (buildThreadParticipants()).
 *   Sets exactly one chip state class and the chip text:
 *     any `failed` row                      -> .gsi-people-chip-fail
 *                                              "N people · K failed ▼"
 *     else any `flagged`/`unverified-sender` -> .gsi-people-chip-warn
 *                                              "N people · K to check ▼"
 *     else                                  -> .gsi-people-chip-ok
 *                                              "N people · M orgs · all checks pass ▼"
 *                                              (or "… · K not checked ▼" when K
 *                                              rows are `sender-unchecked`)
 *   (K counts rows, M counts rows = unique root domains.) Rebuilds the list
 *   with one `.gsi-people-row` per org (`data-state` = state) holding
 *   `.gsi-people-status` (✓ ✗ ○ ⚠), `.gsi-people-domain`, `.gsi-people-names`
 *   (each person's `title` is the full address, you show as "You", senders get
 *   "· sent N") and `.gsi-people-facts`. createElement/textContent only.
 *   Expansion rule: collapsed by default; when any row is failed,
 *   unverified-sender or flagged, ONLY those rows show without a click.
 *   Clicking the chip toggles showing all rows (arrow ▲) and back (▼).
 *   Re-rendering must not stack click handlers.
 *
 * introLineText(rows, openerDomain) -> string | null
 *   Non-null only when senders from more than one org are verified and no row
 *   failed: "Replies come from N other orgs (a.com, b.com). All senders verified."
 *   (orgs other than openerDomain whose senders were all verified).
 *
 * renderIntroLine(aiLine, text, aiVerdict) -> boolean
 *   aiLine is the banner's `.gsi-ai-line` (contains `.gsi-ai-line-text`).
 *   aiVerdict 'Ok' or null (AI unavailable): replaces the line text with an
 *   `INTRO` `.gsi-intro-tag` followed by `text`, shows the line, returns true.
 *   'Caution' / 'Reject': leaves the AI result in the slot, returns false.
 *   A null/empty text never renders.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const pfSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'page-fetch.js'), 'utf8');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found in src/content.js`);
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
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error(`Unbalanced braces extracting ${name}`);
}

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`  FAIL ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); }
}

// Pipeline helpers already shipped, plus the UI functions under test. Add any
// helper the implementation introduces to this list.
const NAMES = [
  'getRootDomain', 'getVerdict', 'buildThreadParticipants', 'groupByOrg', 'classifyOrg',
  'createPeopleChip', 'createPeopleList', 'renderPeople', 'introLineText', 'renderIntroLine',
  'clearIntroLine', 'unreadableSenderRow', 'peopleRowsWarning', 'introLineAction', 'recipientsUncheckedRow',
];

function load() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const { document } = dom.window;
  const tldMatch = src.match(/const MULTI_PART_TLDS = new Set\(\[[\s\S]*?\]\);/);
  if (!tldMatch) throw new Error('MULTI_PART_TLDS not found in src/content.js');
  const consumerMatch = src.match(/const CONSUMER_MAIL_DOMAINS = new Set\(\[[\s\S]*?\]\);/);
  if (!consumerMatch) throw new Error('CONSUMER_MAIL_DOMAINS not found in src/content.js');
  // eval is safe here: input is this repo's own committed source.
  const capMatch = src.match(/const THREAD_MESSAGE_CAP = \d+;/);
  if (!capMatch) throw new Error('THREAD_MESSAGE_CAP not found in src/content.js');
  const fns = new Function('document', 'window',
    tldMatch[0] + '\n' + consumerMatch[0] + '\n' + capMatch[0] + '\n' + NAMES.map(n => extractFunction(src, n)).join('\n') +
    `\nreturn { ${NAMES.join(', ')} };`)(document, dom.window);
  return { dom, document, ...fns };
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
    window: win, document: domWin.document, DOMParser: domWin.DOMParser,
    console, URL, setTimeout, clearTimeout,
    fetch: async () => ({ ok: true, text: async () => '' }),
  });
  vm.runInContext(pfSrc, ctx);
  return ctx.parsePrintViewParticipants;
}

/** Visible when neither the element nor any ancestor is hidden. */
function shown(el) {
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    if (n.hidden || n.style.display === 'none') return false;
  }
  return true;
}

const ME = 'me@acme.com';
const TRUSTED = { spf: 'pass', dkim: 'pass', dmarc: 'pass' };
const DANGEROUS = { spf: 'fail', dkim: 'fail', dmarc: 'fail' };
const CAUTION = null;

function msg(fromName, fromEmail, date, to = [], cc = []) {
  return { from: { name: fromName, email: fromEmail }, date, to, cc };
}
function p(name, email) { return { name, email }; }

/** Run the shipped pipeline and spread classifyOrg() onto each org. */
function rowsFor(t, { printView, rawMessages, checksByDomain = {} }) {
  const participants = t.buildThreadParticipants({ printView, rawMessages, userEmail: ME });
  const rows = t.groupByOrg(participants, ME).map(org => ({ ...org, ...t.classifyOrg(org, checksByDomain[org.domain]) }));
  return { rows, uniqueCount: participants.uniqueCount };
}

/** Clean intro thread: acme (opener, you), globex and initech replies, all verified. */
function cleanThread() {
  const printView = [
    msg('Alice', 'alice@acme.com', 'Mon, 28 Dec 2026 10:15:00 +0000', [p('Bob', 'bob@globex.com'), p('Me', ME)]),
    msg('Bob', 'bob@globex.com', 'Mon, 28 Dec 2026 11:02:00 +0000', [p('Alice', 'alice@acme.com')], [p('Carol', 'carol@initech.com')]),
    msg('Carol', 'carol@initech.com', 'Mon, 28 Dec 2026 12:30:00 +0000', [p('Bob', 'bob@globex.com')]),
  ];
  const rawMessages = [
    { id: 'a', fromEmail: 'alice@acme.com', date: 'Mon, 28 Dec 2026 10:15:00 +0000', authResults: TRUSTED },
    { id: 'b', fromEmail: 'bob@globex.com', date: 'Mon, 28 Dec 2026 11:02:00 +0000', authResults: TRUSTED },
    { id: 'c', fromEmail: 'carol@initech.com', date: 'Mon, 28 Dec 2026 12:30:00 +0000', authResults: TRUSTED },
  ];
  return { printView, rawMessages };
}

let t;
try {
  t = load();
} catch (e) {
  console.log(`  FAIL load functions from src/content.js — ${e.message}`);
  console.log(`\n0 passed, 1 failed`);
  process.exit(1);
}

const visibleRows = (list) => [...list.querySelectorAll('.gsi-people-row')].filter(shown);
const statesOf = (rows) => rows.map(r => r.dataset.state).sort();
const click = (el) => el.dispatchEvent(new t.dom.window.MouseEvent('click', { bubbles: true }));

console.log('\n=== people chip: loading ===');
{
  const chip = t.createPeopleChip();
  check('chip has .gsi-people-chip', chip.classList.contains('gsi-people-chip'));
  check('chip starts in .gsi-people-chip-loading', chip.classList.contains('gsi-people-chip-loading'));
  check('loading text is "Checking people…"', chip.textContent.trim() === 'Checking people…', chip.textContent);
  const list = t.createPeopleList();
  check('list has .gsi-people-list', list.classList.contains('gsi-people-list'));
  check('empty list starts hidden', !shown(list));
}

console.log('\n=== people chip: all clean ===');
{
  const chip = t.createPeopleChip();
  const list = t.createPeopleList();
  t.document.body.append(chip, list);
  const { rows, uniqueCount } = rowsFor(t, cleanThread());
  t.renderPeople(chip, list, { rows, uniqueCount });
  check('ok: .gsi-people-chip-ok', chip.classList.contains('gsi-people-chip-ok'));
  check('ok: loading class removed', !chip.classList.contains('gsi-people-chip-loading'));
  check('ok: no warn/fail class', !chip.classList.contains('gsi-people-chip-warn') && !chip.classList.contains('gsi-people-chip-fail'));
  check('ok: text "4 people · 3 orgs · all checks pass ▼"',
    chip.textContent.trim() === '4 people · 3 orgs · all checks pass ▼', chip.textContent);
  check('ok: title carries the full chip text (tooltip when truncated)',
    chip.title === '4 people · 3 orgs · all checks pass', chip.title);
  check('ok: one row per root domain', list.querySelectorAll('.gsi-people-row').length === 3);
  check('ok: list collapsed by default (no rows visible)', visibleRows(list).length === 0);

  click(chip);
  check('ok: chip click shows all rows', visibleRows(list).length === 3);
  check('ok: arrow flips to ▲ when expanded', chip.textContent.trim().endsWith('▲'), chip.textContent);
  click(chip);
  check('ok: second click collapses again', visibleRows(list).length === 0);
  check('ok: arrow back to ▼', chip.textContent.trim().endsWith('▼'), chip.textContent);

  // Re-render must not stack handlers: one click still toggles exactly once.
  t.renderPeople(chip, list, { rows, uniqueCount });
  click(chip);
  check('ok: re-render then one click shows all rows (no stacked handlers)', visibleRows(list).length === 3);

  const acme = [...list.querySelectorAll('.gsi-people-row')].find(r => r.querySelector('.gsi-people-domain').textContent === 'acme.com');
  check('own row: data-state="own"', acme && acme.dataset.state === 'own', acme && acme.dataset.state);
  check('own row: facts say "your org"', acme && acme.querySelector('.gsi-people-facts').textContent.includes('your org'));
  check('own row: you show as "You" with full address in title',
    acme && [...acme.querySelectorAll('.gsi-people-names [title]')].some(n => n.title === ME && n.textContent.includes('You')));
  check('own row: status ✓', acme && acme.querySelector('.gsi-people-status').textContent.trim() === '✓');

  const globex = [...list.querySelectorAll('.gsi-people-row')].find(r => r.querySelector('.gsi-people-domain').textContent === 'globex.com');
  check('verified row: data-state="verified"', globex && globex.dataset.state === 'verified');
  check('verified row: status ✓', globex && globex.querySelector('.gsi-people-status').textContent.trim() === '✓');
  check('verified row: sender shows "· sent 1"', globex && /Bob\s*·\s*sent 1/.test(globex.querySelector('.gsi-people-names').textContent),
    globex && globex.querySelector('.gsi-people-names').textContent);
  check('verified row: name title is the full address',
    globex && [...globex.querySelectorAll('.gsi-people-names [title]')].some(n => n.title === 'bob@globex.com'));
  check('verified row: facts include "DMARC pass"', globex && globex.querySelector('.gsi-people-facts').textContent.includes('DMARC pass'));
  chip.remove(); list.remove();
}

console.log('\n=== people chip: sender-unchecked does not block all-clear ===');
{
  const chip = t.createPeopleChip();
  const list = t.createPeopleList();
  const thread = cleanThread();
  thread.rawMessages = thread.rawMessages.filter(m => m.id !== 'c'); // initech never checked
  const { rows, uniqueCount } = rowsFor(t, thread);
  t.renderPeople(chip, list, { rows, uniqueCount });
  check('unchecked: still .gsi-people-chip-ok', chip.classList.contains('gsi-people-chip-ok'));
  check('unchecked: chip reads "1 not checked"', chip.textContent.includes('1 not checked'), chip.textContent);
  check('unchecked: title carries the full chip text',
    /people · .* orgs? · 1 not checked$/.test(chip.title) && chip.textContent.trim().startsWith(chip.title), chip.title);
  check('unchecked: list stays collapsed', visibleRows(list).length === 0);
  const initech = [...list.querySelectorAll('.gsi-people-row')].find(r => r.dataset.state === 'sender-unchecked');
  check('unchecked: row status ○', initech && initech.querySelector('.gsi-people-status').textContent.trim() === '○');
}

console.log('\n=== people chip: flagged To/CC row (warn) ===');
{
  const chip = t.createPeopleChip();
  const list = t.createPeopleList();
  const thread = cleanThread();
  thread.printView[1].cc.push(p('Patrick', 'patrick@globex-corp.co'));
  thread.printView[2].cc = [p('Dana', 'dana@umbrella.com')]; // clean CC-only domain
  const { rows, uniqueCount } = rowsFor(t, {
    ...thread,
    checksByDomain: {
      'globex-corp.co': { acceptsMail: true, lookalikeOf: 'globex.com', nameMismatches: [] },
      'umbrella.com': { acceptsMail: true, lookalikeOf: null, nameMismatches: [] },
    },
  });
  t.renderPeople(chip, list, { rows, uniqueCount });
  check('warn: .gsi-people-chip-warn', chip.classList.contains('gsi-people-chip-warn'));
  check('warn: text "6 people · 1 to check ▼"', chip.textContent.trim() === '6 people · 1 to check ▼', chip.textContent);
  const vis = visibleRows(list);
  check('warn: only the flagged row shows without a click', vis.length === 1 && vis[0].dataset.state === 'flagged', statesOf(vis));
  check('warn: flagged row status ⚠', vis[0] && vis[0].querySelector('.gsi-people-status').textContent.trim().startsWith('⚠'));
  check('warn: flagged facts "looks like globex.com"', vis[0] && vis[0].querySelector('.gsi-people-facts').textContent.includes('looks like globex.com'));
  const umbrella = [...list.querySelectorAll('.gsi-people-row')].find(r => r.dataset.state === 'domain-only');
  check('warn: domain-only row exists but is hidden', umbrella && !shown(umbrella));
  check('warn: domain-only row status ○', umbrella && umbrella.querySelector('.gsi-people-status').textContent.trim() === '○');
  click(chip);
  check('warn: chip click shows all rows', visibleRows(list).length === 5, visibleRows(list).length);
  click(chip);
  check('warn: second click returns to problem rows only', statesOf(visibleRows(list)).join() === 'flagged', statesOf(visibleRows(list)));
}

console.log('\n=== people chip: unverified sender (warn) ===');
{
  const chip = t.createPeopleChip();
  const list = t.createPeopleList();
  const thread = cleanThread();
  thread.rawMessages[1].authResults = CAUTION; // globex: missing auth
  const { rows, uniqueCount } = rowsFor(t, thread);
  t.renderPeople(chip, list, { rows, uniqueCount });
  check('unverified: .gsi-people-chip-warn', chip.classList.contains('gsi-people-chip-warn'));
  check('unverified: "1 to check"', chip.textContent.includes('1 to check'), chip.textContent);
  check('unverified: only the unverified-sender row shows', statesOf(visibleRows(list)).join() === 'unverified-sender', statesOf(visibleRows(list)));
}

console.log('\n=== people chip: failed sender (fail) ===');
{
  const chip = t.createPeopleChip();
  const list = t.createPeopleList();
  const thread = cleanThread();
  thread.rawMessages[2].authResults = DANGEROUS; // initech failed
  thread.printView[0].cc = [p('Eve', 'eve@globex-corp.co')];
  const { rows, uniqueCount } = rowsFor(t, {
    ...thread,
    checksByDomain: { 'globex-corp.co': { acceptsMail: false, lookalikeOf: null, nameMismatches: [] } },
  });
  t.renderPeople(chip, list, { rows, uniqueCount });
  check('fail: .gsi-people-chip-fail', chip.classList.contains('gsi-people-chip-fail'));
  check('fail: no warn/ok class', !chip.classList.contains('gsi-people-chip-warn') && !chip.classList.contains('gsi-people-chip-ok'));
  check('fail: text "5 people · 1 failed ▼"', chip.textContent.trim() === '5 people · 1 failed ▼', chip.textContent);
  check('fail: failed and flagged rows show, nothing else', statesOf(visibleRows(list)).join() === 'failed,flagged', statesOf(visibleRows(list)));
  const bad = visibleRows(list).find(r => r.dataset.state === 'failed');
  check('fail: failed row status ✗', bad && bad.querySelector('.gsi-people-status').textContent.trim() === '✗');
}

console.log('\n=== people list: DOM built with textContent only ===');
{
  const chip = t.createPeopleChip();
  const list = t.createPeopleList();
  const thread = cleanThread();
  thread.printView[1].cc = [p('<img src=x onerror=alert(1)>', 'x@umbrella.com')];
  const { rows, uniqueCount } = rowsFor(t, thread);
  t.renderPeople(chip, list, { rows, uniqueCount });
  check('markup in a display name is rendered as text', !list.querySelector('img') && list.textContent.includes('<img src=x'));
}

console.log('\n=== INTRO line ===');
{
  const { rows } = rowsFor(t, cleanThread());
  const text = t.introLineText(rows, 'acme.com');
  check('intro: text for two other verified orgs',
    text === 'Replies come from 2 other orgs (globex.com, initech.com). All senders verified.', text);

  const single = rowsFor(t, {
    printView: [msg('Alice', 'alice@acme.com', 'Mon, 28 Dec 2026 10:15:00 +0000', [p('Me', ME)])],
    rawMessages: [{ id: 'a', fromEmail: 'alice@acme.com', date: 'Mon, 28 Dec 2026 10:15:00 +0000', authResults: TRUSTED }],
  });
  check('intro: none for a single-org thread', !t.introLineText(single.rows, 'acme.com'));

  // Consumer-provider account (gmail.com is never "your org"): your confirmed
  // sent reply does not block INTRO, and the gmail.com row is not isOwn.
  const GME = 'jay@gmail.com';
  const gThread = cleanThread();
  gThread.printView.push(msg('Jay', GME, 'Mon, 28 Dec 2026 13:00:00 +0000', [p('Bob', 'bob@globex.com')]));
  gThread.rawMessages.push({ id: 'g', fromEmail: GME, date: 'Mon, 28 Dec 2026 13:00:00 +0000', authResults: null, sentByMe: true });
  const gParts = t.buildThreadParticipants({ printView: gThread.printView, rawMessages: gThread.rawMessages, userEmail: GME });
  const gRows = t.groupByOrg(gParts, GME).map(org => ({ ...org, ...t.classifyOrg(org, {}) }));
  const gRow = gRows.find(r => r.domain === 'gmail.com');
  check('consumer account: gmail.com row is not isOwn and not a problem row',
    gRow && gRow.isOwn === false && !t.peopleRowsWarning([gRow]), gRow);
  check('consumer account: your confirmed reply does not block INTRO', !!t.introLineText(gRows, 'acme.com'), t.introLineText(gRows, 'acme.com'));

  // Every sent message must be checked: a collapsed second message from a
  // verified address could be a spoof that was never authenticated.
  const partialThread = cleanThread();
  partialThread.printView.push(msg('Carol', 'carol@initech.com', 'Mon, 28 Dec 2026 13:45:00 +0000', [p('Bob', 'bob@globex.com')]));
  const partialRows = rowsFor(t, partialThread).rows;
  check('intro: none when a sender has unchecked messages', !t.introLineText(partialRows, 'acme.com'), t.introLineText(partialRows, 'acme.com'));
  check('partly checked org is not plain verified',
    (partialRows.find(r => r.domain === 'initech.com') || {}).state !== 'verified', partialRows.find(r => r.domain === 'initech.com'));

  const failedThread = cleanThread();
  failedThread.rawMessages[2].authResults = DANGEROUS;
  check('intro: none when any sender failed', !t.introLineText(rowsFor(t, failedThread).rows, 'acme.com'));

  // Fail closed: a print-view message whose sender could not be parsed
  const unreadable = cleanThread();
  unreadable.printView.push({ from: null, unparsed: true, date: 'Mon, 28 Dec 2026 13:00:00 +0000', to: [p('Me', ME)], cc: [] });
  const ur = rowsFor(t, unreadable);
  const extra = t.unreadableSenderRow(t.buildThreadParticipants({ printView: unreadable.printView, rawMessages: unreadable.rawMessages, userEmail: ME }));
  check('unreadable sender: a warning row is produced', extra && extra.state === 'unverified-sender' && extra.unreadable === true, extra);
  check('unreadable sender: no row when every sender parsed',
    t.unreadableSenderRow(t.buildThreadParticipants({ printView: cleanThread().printView, rawMessages: [], userEmail: ME })) === null);
  const ambThread = cleanThread();
  ambThread.printView[1] = { ...ambThread.printView[1], ambiguous: true };
  const ambRow = t.unreadableSenderRow(t.buildThreadParticipants({ printView: ambThread.printView, rawMessages: ambThread.rawMessages, userEmail: ME }));
  check('ambiguous recipient list: a warning row is produced', ambRow && ambRow.state === 'unverified-sender' && /recipient list/.test(ambRow.facts.join(' ')), ambRow);
  check('intro: none when a recipient list is ambiguous', !t.introLineText([...rowsFor(t, ambThread).rows, ambRow], 'acme.com'));
  // Localized Gmail (To/Cc labels not recognized): neutral, not a warning
  const locThread = cleanThread();
  locThread.printView = locThread.printView.map(m => ({ ...m, to: [], cc: [], recipientsUnchecked: true }));
  const locParts = t.buildThreadParticipants({ printView: locThread.printView, rawMessages: locThread.rawMessages, userEmail: ME });
  const locRow = t.recipientsUncheckedRow(locParts);
  check('unrecognized labels: a neutral recipients-unchecked row', locRow && locRow.state === 'recipients-unchecked', locRow);
  check('unrecognized labels: no unreadable warning row', t.unreadableSenderRow(locParts) === null);
  check('unrecognized labels: the row is not a review warning', !t.peopleRowsWarning([locRow]));
  check('recipients-unchecked row: none when labels were recognized',
    t.recipientsUncheckedRow(t.buildThreadParticipants({ printView: cleanThread().printView, rawMessages: [], userEmail: ME })) === null);
  {
    const chip = t.createPeopleChip();
    const list = t.createPeopleList();
    const locRows = [...rowsFor(t, locThread).rows, locRow];
    t.renderPeople(chip, list, { rows: locRows, uniqueCount: locParts.uniqueCount });
    check('unrecognized labels: chip is not amber', !chip.classList.contains('gsi-people-chip-warn') && !chip.classList.contains('gsi-people-chip-fail'), chip.className);
    check('unrecognized labels: chip never says all checks pass', !/all checks pass/.test(chip.textContent) && /not checked/.test(chip.textContent), chip.textContent);
    check('unrecognized labels: chip is neutral grey, not the blue ok class',
      chip.classList.contains('gsi-people-chip-neutral') && !chip.classList.contains('gsi-people-chip-ok'), chip.className);
    check('unrecognized labels: no INTRO line', t.introLineText(locRows, 'acme.com') === null);
  }
  const urRows = [...ur.rows, extra].filter(Boolean);
  check('intro: none when a sender is unreadable', !t.introLineText(urRows, 'acme.com'));
  {
    const chip = t.createPeopleChip();
    const list = t.createPeopleList();
    t.renderPeople(chip, list, { rows: urRows, uniqueCount: ur.uniqueCount });
    check('unreadable sender: chip is warn, never "all checks pass"',
      chip.classList.contains('gsi-people-chip-warn') && !/all checks pass/.test(chip.textContent), chip.textContent);
    check('unreadable sender: its row shows without a click',
      visibleRows(list).some(r => r.dataset.state === 'unverified-sender'), statesOf(visibleRows(list)));
  }

  // You replied in the thread: your own sent message has no auth results
  const withMe = cleanThread();
  withMe.printView.push(msg('Me', ME, 'Mon, 28 Dec 2026 13:00:00 +0000', [p('Bob', 'bob@globex.com')]));
  withMe.rawMessages.push({ id: 'd', fromEmail: ME, date: 'Mon, 28 Dec 2026 13:00:00 +0000', authResults: null, sentByMe: true });
  check('intro: your own reply does not block the INTRO line',
    t.introLineText(rowsFor(t, withMe).rows, 'acme.com') === 'Replies come from 2 other orgs (globex.com, initech.com). All senders verified.',
    t.introLineText(rowsFor(t, withMe).rows, 'acme.com'));

  const unconfirmed = cleanThread();
  unconfirmed.printView.push(msg('Me', ME, 'Mon, 28 Dec 2026 13:00:00 +0000', [p('Bob', 'bob@globex.com')]));
  unconfirmed.rawMessages.push({ id: 'd', fromEmail: ME, date: 'Mon, 28 Dec 2026 13:00:00 +0000', authResults: null });
  check('intro: none when a message from your address could not be confirmed as sent',
    t.introLineText(rowsFor(t, unconfirmed).rows, 'acme.com') === null);
  const withFlag = [...rowsFor(t, cleanThread()).rows, { domain: 'look.test', state: 'flagged', senders: [], recipients: [] }];
  check('intro: none when any row is flagged', t.introLineText(withFlag, 'acme.com') === null);
  const meOnlyUnchecked = cleanThread();
  meOnlyUnchecked.printView.push(msg('Me', ME, 'Mon, 28 Dec 2026 13:00:00 +0000', [p('Bob', 'bob@globex.com')]));
  check('intro: none when a message from your address was never checked',
    t.introLineText(rowsFor(t, meOnlyUnchecked).rows, 'acme.com') === null);
  const anyUnverified = [...rowsFor(t, cleanThread()).rows, { domain: 'x.test', state: 'unverified-sender', senders: [], recipients: [] }];
  check('intro: none when any row is unverified-sender', t.introLineText(anyUnverified, 'acme.com') === null);

  // INTRO decision uses an explicit aiUnavailable flag, never the AI line's
  // display (renderIntroLine un-hides the line, so display is unreliable)
  check('introLineAction: no text → clear', t.introLineAction({ introText: null, aiDone: true, aiVerdict: 'Ok' }) === 'clear');
  check('introLineAction: AI not done → wait', t.introLineAction({ introText: 'x', aiDone: false, aiVerdict: null }) === 'wait');
  check('introLineAction: AI Ok → render', t.introLineAction({ introText: 'x', aiDone: true, aiVerdict: 'Ok' }) === 'render');
  check('introLineAction: AI unavailable flag → render (every time the text changes)',
    t.introLineAction({ introText: 'y', aiDone: true, aiVerdict: null, aiUnavailable: true }) === 'render');
  check('introLineAction: AI failed (null verdict, not unavailable) → wait',
    t.introLineAction({ introText: 'x', aiDone: true, aiVerdict: null, aiUnavailable: false }) === 'wait');
  check('introLineAction: AI Caution → wait', t.introLineAction({ introText: 'x', aiDone: true, aiVerdict: 'Caution' }) === 'wait');
  // The hidden-AI path itself is covered by the AI-unavailable flow in
  // tests/review-prompt-flow.js (INTRO renders, then follows later rows).

  const makeAiLine = (resultText) => {
    const aiLine = t.document.createElement('div');
    aiLine.className = 'gsi-ai-line';
    const lineText = t.document.createElement('span');
    lineText.className = 'gsi-ai-line-text';
    lineText.textContent = resultText;
    aiLine.appendChild(lineText);
    t.document.body.appendChild(aiLine);
    return aiLine;
  };

  const okLine = makeAiLine('OK Sender mismatch, potential phishing');
  check('intro: renders when AI verdict is Ok', t.renderIntroLine(okLine, text, 'Ok') === true);
  const tag = okLine.querySelector('.gsi-intro-tag');
  check('intro: .gsi-intro-tag sits in the AI line slot', !!tag && tag.closest('.gsi-ai-line') === okLine);
  check('intro: tag reads INTRO', tag && tag.textContent.trim() === 'INTRO');
  check('intro: line shows the intro text', okLine.textContent.includes(text));
  check('intro: AI one-liner replaced', !okLine.textContent.includes('Sender mismatch'));
  check('intro: line visible', shown(okLine));

  const cautionLine = makeAiLine('CAUTION Urgent payment request');
  check('intro: Caution AI result keeps the slot', t.renderIntroLine(cautionLine, text, 'Caution') === false);
  check('intro: no tag over Caution', !cautionLine.querySelector('.gsi-intro-tag') && cautionLine.textContent.includes('Urgent payment'));
  const rejectLine = makeAiLine('REJECT Credential phishing');
  check('intro: Reject AI result keeps the slot', t.renderIntroLine(rejectLine, text, 'Reject') === false && !rejectLine.querySelector('.gsi-intro-tag'));

  const unavailable = makeAiLine('');
  unavailable.style.display = 'none'; // AI unavailable: line hidden
  check('intro: renders on its own when AI is unavailable', t.renderIntroLine(unavailable, text, null) === true);
  check('intro: unavailable line now visible with tag', shown(unavailable) && !!unavailable.querySelector('.gsi-intro-tag'));

  // introText becomes null after a recompute: the INTRO line must not linger.
  const back = makeAiLine('OK Sender mismatch, potential phishing');
  t.renderIntroLine(back, text, 'Ok');
  t.renderIntroLine(back, text + ' again', 'Ok'); // a second render must not stash the INTRO itself
  check('clear: returns true when an INTRO line was showing', t.clearIntroLine(back) === true);
  check('clear: INTRO tag removed', !back.querySelector('.gsi-intro-tag'));
  check('clear: previous AI one-liner restored', back.textContent === 'OK Sender mismatch, potential phishing', back.textContent);
  check('clear: second call is a no-op', t.clearIntroLine(back) === false && back.textContent === 'OK Sender mismatch, potential phishing');
  const hiddenAgain = makeAiLine('');
  hiddenAgain.style.display = 'none';
  t.renderIntroLine(hiddenAgain, text, null);
  check('clear: AI-unavailable line', t.clearIntroLine(hiddenAgain) === true);
  check('clear: AI-unavailable line is hidden again', hiddenAgain.style.display === 'none' && !hiddenAgain.querySelector('.gsi-intro-tag'));
  const neverIntro = makeAiLine('CAUTION Urgent payment request');
  check('clear: a line that never showed INTRO is untouched',
    t.clearIntroLine(neverIntro) === false && neverIntro.textContent === 'CAUTION Urgent payment request');

  const noText = makeAiLine('OK Looks fine');
  check('intro: null text never renders', t.renderIntroLine(noText, null, 'Ok') === false && !noText.querySelector('.gsi-intro-tag'));
}

console.log('\n=== body-injected From/Cc ignored end to end ===');
{
  const parse = loadParser();
  check('parsePrintViewParticipants is defined in src/page-fetch.js', typeof parse === 'function');
  if (typeof parse === 'function') {
    const injected = [
      'From: Mallory &lt;mallory@evil.example&gt;<br>',
      'Cc: eve@evil.example, "Phish, Team" &lt;team@phish.example&gt;<br>',
      '<blockquote>From: Fake &lt;fake@evil.example&gt;<br>Cc: fake-cc@evil.example</blockquote>',
    ].join('\n');
    const table = (name, email, date, to, cc, body) => [
      '<table width=100% cellpadding=0 cellspacing=0 border=0 class="message">',
      `<tr><td><font size=-1><b>${name}</b> &lt;${email}&gt;</font></td><td align=right><font size=-1>${date}</font></td></tr>`,
      '<tr><td colspan=2><font size=-1 class="recipient">',
      to ? `<div>To: ${to}</div>` : '', cc ? `<div>Cc: ${cc}</div>` : '',
      '</font></td></tr>',
      `<tr><td colspan=2><table><tr><td><div><font size=-1>${body}</font></div></td></tr></table></td></tr>`,
      '</table>',
    ].join('\n');
    const html = '<html><body><div class="bodycontainer">' + [
      table('Alice', 'alice@acme.com', 'Mon, Dec 28, 2026 at 10:15 AM', 'Bob &lt;bob@globex.com&gt;', 'me@acme.com', 'Hi'),
      table('Bob', 'bob@globex.com', 'Mon, Dec 28, 2026 at 11:02 AM', 'alice@acme.com', '', injected),
    ].join('\n<hr>\n') + '</div></body></html>';

    const printView = Array.from(parse(html) || []);
    const { rows, uniqueCount } = rowsFor(t, { printView, rawMessages: [] });
    const chip = t.createPeopleChip();
    const list = t.createPeopleList();
    t.renderPeople(chip, list, { rows, uniqueCount });
    click(chip);
    const titles = [...list.querySelectorAll('[title]')].map(n => n.title).join(' ');
    const all = list.textContent + ' ' + titles + ' ' + chip.textContent;
    check('injection: no body address or domain in the chip or list', !/evil\.example|phish\.example/.test(all), all);
    check('injection: chip counts only header-row people (3)', chip.textContent.trim().startsWith('3 people'), chip.textContent);
    check('injection: only header-row orgs listed', [...list.querySelectorAll('.gsi-people-domain')].map(d => d.textContent).sort().join() === 'acme.com,globex.com');
  }
}

console.log('\n=== getAccountEmail (own identity from Gmail chrome) ===');
{
  let getAccountEmail = null;
  try {
    getAccountEmail = new Function(extractFunction(src, 'getAccountEmail') + '\nreturn getAccountEmail;')();
  } catch (e) {
    check('getAccountEmail exists in src/content.js', false, e.message);
  }
  if (getAccountEmail) {
    const docWith = (title, body) => {
      const d = new JSDOM(`<!doctype html><html><head><title></title></head><body>${body || ''}</body></html>`).window.document;
      d.title = title;
      return d;
    };
    check('account from the Gmail tab title', getAccountEmail(docWith('Hello - Me@Acme.com - Gmail')) === 'me@acme.com');
    check('an address in the sender-written subject never wins over the account',
      getAccountEmail(docWith('Pay boss@evil.test now - me@acme.com - Acme Mail')) === 'me@acme.com');
    check('account from the Google Account button',
      getAccountEmail(docWith('Gmail', '<a aria-label="Google Account: Me (me@acme.com)"></a>')) === 'me@acme.com');
    check('a Google Account label inside a message body is ignored',
      getAccountEmail(docWith('Gmail', '<div class="a3s"><a aria-label="Google Account: X (x@evil.test)"></a></div>')) === '');
    check('unknown identity → empty string', getAccountEmail(docWith('Gmail')) === '');
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
