/**
 * Assertions for issue #94: a Workspace custom-domain Google Group (e.g.
 * tech-accounts@bollandbranch.com relaying noreply@notify.cloudflare.com) is
 * list-forwarded when Google's ARC chain proves the original post passed
 * DMARC for the X-Original-Sender's domain. All of these must hold:
 *   1. X-Google-Group-Id in the raw header block (googleGroup)
 *   2. envelope DMARC pass in the topmost Authentication-Results
 *   3. the topmost Authentication-Results has arc=pass (i=N ... dmarc=pass
 *      fromdomain=D) with D on the X-Original-Sender's root domain
 *   4. the ARC-Seal with i=N in the raw header block is signed d=google.com
 * Checked on the raw `headers` path and the HTML authData path (the real
 * page-fetch.js handler). Each negative case changes one thing in the real
 * fixture (tests/fixtures/custom-domain-group-arc.eml) and must fail closed.
 *
 * Run: node tests/custom-domain-group-arc.js
 */

const fs = require('fs');
const path = require('path');
const { extractFunction } = require('./helpers/extract-function');
const { runPageFetchHandler, htmlPage } = require('./helpers/page-fetch-handler');

const contentSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'custom-domain-group-arc.eml'), 'utf8')
  .replace(/\r\n/g, '\n').replace(/\n+$/, '');

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

// computeRecipientChecks(), aiScoringSender() and every content.js function
// and upper-case constant they reach (transitively), so a helper the ARC path
// adds is picked up without listing it here.
function collectSource(roots) {
  const fnNames = [];
  const constNames = new Set();
  const queue = [...roots];
  while (queue.length) {
    const name = queue.shift();
    if (fnNames.includes(name)) continue;
    fnNames.push(name);
    const body = extractFunction(contentSrc, name, 'content.js');
    for (const m of body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
      if (!fnNames.includes(m[1]) && contentSrc.includes(`function ${m[1]}(`)) queue.push(m[1]);
    }
    for (const m of body.matchAll(/\b([A-Z][A-Z0-9_]{2,})\b/g)) {
      // Module-level only (two-space indent inside content.js's IIFE).
      if (new RegExp(`^  const ${m[1]} =`, 'm').test(contentSrc)) constNames.add(m[1]);
    }
  }
  const consts = [...constNames].map((c) => {
    const m = contentSrc.match(new RegExp(`^  const ${c} = (?:new Set\\(\\[[\\s\\S]*?\\]\\)|[^;]+);`, 'm'));
    if (!m) throw new Error(`const ${c} not found`);
    return m[0];
  });
  return { fnNames, consts };
}
const { fnNames, consts } = collectSource(['computeRecipientChecks', 'aiScoringSender']);
const fns = new Function(
  `${consts.join('\n')}\n${fnNames.map(n => extractFunction(contentSrc, n, 'content.js')).join('\n')}\nreturn { ${fnNames.join(', ')} };`
)();

const ENVELOPE = 'tech-accounts@bollandbranch.com';
const ORIGINAL = 'noreply@notify.cloudflare.com';
const ARC_CLAUSE = 'arc=pass (i=2 spf=pass spfdomain=cf-bounce.notify.cloudflare.com dkim=pass dkdomain=notify.cloudflare.com dkim=pass dkdomain=cloudflare-smtp.com dmarc=pass fromdomain=notify.cloudflare.com);';

// --- Header-field helpers over the fixture (LF, folded lines kept) ---

/** Split a header block into fields; each field keeps its folded lines. */
function fields(block) {
  const out = [];
  for (const line of block.split('\n')) {
    if (/^[ \t]/.test(line) && out.length) out[out.length - 1] += '\n' + line;
    else out.push(line);
  }
  return out;
}
const nameOf = (field) => field.slice(0, field.indexOf(':')).toLowerCase();
const isTopAr = (field) => nameOf(field) === 'authentication-results';
const isSeal = (i) => (field) => nameOf(field) === 'arc-seal' && new RegExp(`^ARC-Seal:\\s*i=${i};`, 'i').test(field);

/** Apply fn to the first field matching pred; throws when nothing matched or nothing changed. */
function mutateFirst(block, pred, fn) {
  const fs_ = fields(block);
  const idx = fs_.findIndex(pred);
  if (idx === -1) throw new Error('mutation target not found');
  const next = fn(fs_[idx]);
  if (next === fs_[idx]) throw new Error('mutation did not change the field');
  if (next === null) fs_.splice(idx, 1); else fs_[idx] = next;
  return fs_.join('\n');
}
function removeAll(block, pred) {
  const fs_ = fields(block);
  const kept = fs_.filter(f => !pred(f));
  if (kept.length === fs_.length) throw new Error('nothing removed');
  return kept.join('\n');
}
function insertAfter(block, pred, newField) {
  const fs_ = fields(block);
  const idx = fs_.findIndex(pred);
  if (idx === -1) throw new Error('insert anchor not found');
  fs_.splice(idx + 1, 0, newField);
  return fs_.join('\n');
}
const dropArcFromTopAr = (block) => mutateFirst(block, isTopAr, f => f.replace(/\n\s*arc=pass \([^)]*\);/, ''));

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Raw path: view=om text (CRLF), optional text after the first empty line. */
function rawChecks(block, body = '') {
  const text = (body ? `${block}\n\n${body}` : block).replace(/\n/g, '\r\n');
  return fns.computeRecipientChecks({ headers: text }, ENVELOPE);
}
/** HTML path: the real page-fetch.js handler builds authData. */
async function htmlChecks(block, body = 'Body text.') {
  const result = await runPageFetchHandler(htmlPage(escapeHtml(block), escapeHtml(body)));
  if (!result || !result.authData) throw new Error('page-fetch.js returned no authData');
  return fns.computeRecipientChecks(result, ENVELOPE);
}

async function expectForwarded(label, block) {
  const r = rawChecks(block);
  assert(`${label} (raw): listForwarded is true`, r.listForwarded === true, r.listForwarded);
  assert(`${label} (raw): replyToMismatch is null`, r.replyToMismatch === null, r.replyToMismatch);
  assert(`${label} (raw): aiScoringSender returns X-Original-Sender`, fns.aiScoringSender(ENVELOPE, r) === ORIGINAL, fns.aiScoringSender(ENVELOPE, r));
  const h = await htmlChecks(block);
  assert(`${label} (HTML): listForwarded is true`, h.listForwarded === true, h.listForwarded);
  assert(`${label} (HTML): replyToMismatch is null`, h.replyToMismatch === null, h.replyToMismatch);
  assert(`${label} (HTML): aiScoringSender returns X-Original-Sender`, fns.aiScoringSender(ENVELOPE, h) === ORIGINAL, fns.aiScoringSender(ENVELOPE, h));
}

async function expectNotForwarded(label, block, body) {
  const r = rawChecks(block, body);
  assert(`${label} (raw): listForwarded is false`, r.listForwarded === false, r.listForwarded);
  assert(`${label} (raw): aiScoringSender returns the envelope`, fns.aiScoringSender(ENVELOPE, r) === ENVELOPE, fns.aiScoringSender(ENVELOPE, r));
  const h = await htmlChecks(block, body);
  assert(`${label} (HTML): listForwarded is false`, h.listForwarded === false, h.listForwarded);
  assert(`${label} (HTML): aiScoringSender returns the envelope`, fns.aiScoringSender(ENVELOPE, h) === ENVELOPE, fns.aiScoringSender(ENVELOPE, h));
}

(async () => {
  console.log('0. Fixture sanity');
  {
    const topAr = fields(fixture).find(isTopAr);
    assert('topmost Authentication-Results carries the arc=pass clause', topAr && topAr.includes(ARC_CLAUSE), topAr);
    assert('ARC-Seal i=2 is signed d=google.com', /d=google\.com/.test(fields(fixture).find(isSeal(2)) || ''));
    assert('X-Google-Group-Id present', /^X-Google-Group-Id:/m.test(fixture));
  }

  console.log('1. Real custom-domain Group message with Google ARC proof: list-forwarded');
  await expectForwarded('fixture', fixture);

  console.log('2. fromdomain on a different root domain');
  await expectNotForwarded('fromdomain=evil.example',
    mutateFirst(fixture, isTopAr, f => f.replace('fromdomain=notify.cloudflare.com', 'fromdomain=evil.example')));
  await expectNotForwarded('fromdomain=cloudflare.com.evil.example',
    mutateFirst(fixture, isTopAr, f => f.replace('fromdomain=notify.cloudflare.com', 'fromdomain=cloudflare.com.evil.example')));

  console.log('3. ARC-Seal i=2 signed by another domain');
  await expectNotForwarded('ARC-Seal i=2 d=evil.example',
    mutateFirst(fixture, isSeal(2), f => f.replace('d=google.com', 'd=evil.example')));
  await expectNotForwarded('ARC-Seal i=2 d=google.com.evil.example',
    mutateFirst(fixture, isSeal(2), f => f.replace('d=google.com', 'd=google.com.evil.example')));

  console.log('4. No ARC-Seal for i=2');
  await expectNotForwarded('ARC-Seal i=2 removed', removeAll(fixture, isSeal(2)));

  console.log('5. arc=fail / arc=none in the topmost Authentication-Results');
  await expectNotForwarded('arc=fail', mutateFirst(fixture, isTopAr, f => f.replace('arc=pass (i=2', 'arc=fail (i=2')));
  await expectNotForwarded('arc=none', mutateFirst(fixture, isTopAr, f => f.replace(/arc=pass \([^)]*\);/, 'arc=none;')));

  console.log('6. arc=pass only in a lower (non-topmost) Authentication-Results');
  await expectNotForwarded('arc=pass in second Authentication-Results',
    insertAfter(dropArcFromTopAr(fixture), isTopAr,
      `Authentication-Results: mx.google.com;\n       ${ARC_CLAUSE}\n       dmarc=pass (p=NONE) header.from=bollandbranch.com`));

  console.log('7. No X-Google-Group-Id');
  await expectNotForwarded('X-Google-Group-Id removed', removeAll(fixture, f => nameOf(f) === 'x-google-group-id'));

  console.log('8. Envelope DMARC fail in the topmost Authentication-Results');
  await expectNotForwarded('envelope dmarc=fail',
    mutateFirst(fixture, isTopAr, f => f.replace('dmarc=pass (p=QUARANTINE', 'dmarc=fail (p=QUARANTINE')));

  console.log('9. Forged ARC-Authentication-Results with arc=pass, topmost AR without it');
  {
    const block = insertAfter(dropArcFromTopAr(fixture), f => nameOf(f) === 'delivered-to',
      `ARC-Authentication-Results: i=2; mx.google.com;\n       ${ARC_CLAUSE}\n       dmarc=pass header.from=notify.cloudflare.com`);
    await expectNotForwarded('forged ARC-Authentication-Results', block);
  }

  console.log('10. arc=pass clause text inside another header');
  await expectNotForwarded('arc=pass in Subject',
    mutateFirst(dropArcFromTopAr(fixture), f => nameOf(f) === 'subject', f => `${f} ${ARC_CLAUSE}`));
  await expectNotForwarded('arc=pass in X-Note',
    insertAfter(dropArcFromTopAr(fixture), f => nameOf(f) === 'delivered-to', `X-Note: Authentication-Results: mx.google.com; ${ARC_CLAUSE}`));
  await expectNotForwarded('arc=pass inside a comment of the topmost AR',
    mutateFirst(fixture, isTopAr, f => f.replace(ARC_CLAUSE, `dkim=pass (${ARC_CLAUSE.replace(/[()]/g, '').replace(/;$/, '')});`)));

  console.log('11. ARC-Seal i=2 only after the first empty line');
  {
    const seal = fields(fixture).find(isSeal(2));
    await expectNotForwarded('ARC-Seal i=2 in the body', removeAll(fixture, isSeal(2)), seal);
  }

  console.log('12. Custom-domain envelope without ARC proof still fails closed');
  {
    const r = rawChecks(removeAll(fixture, isSeal(2)));
    assert('custom-domain envelope without ARC proof keeps origSender as an unverified claim', r.origSender === ORIGINAL, r.origSender);
    assert('custom-domain envelope without ARC proof: Reply-To to the claimed sender is a mismatch', !!r.replyToMismatch, r.replyToMismatch);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
