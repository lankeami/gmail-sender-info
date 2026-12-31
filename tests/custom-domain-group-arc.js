/**
 * Assertions for issue #94: a Workspace custom-domain Google Group (e.g.
 * group@example-org.com relaying noreply@notify.cloudflare.com) is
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
const { extractTransitive } = require('./helpers/extract-function');
const { runPageFetchHandler, htmlPage, escapeHtml } = require('./helpers/page-fetch-handler');

const contentSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'custom-domain-group-arc.eml'), 'utf8')
  .replace(/\r\n/g, '\n').replace(/\n+$/, '');

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

// computeRecipientChecks(), aiScoringSender(), parseGoogleArcProof() and every
// content.js function and module-level constant they reach (transitively), so
// a helper the ARC path adds is picked up without listing it here.
const { fnNames, code } = extractTransitive(contentSrc, ['computeRecipientChecks', 'aiScoringSender', 'parseGoogleArcProof', 'parseAuthResults', 'parseOriginalAuthDmarc'], 'content.js');
const fns = new Function(`${code}return { ${fnNames.join(', ')} };`)();

const ENVELOPE = 'group@example-org.com';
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
      `Authentication-Results: mx.google.com;\n       ${ARC_CLAUSE}\n       dmarc=pass (p=NONE) header.from=example-org.com`));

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

  console.log('13. Original DMARC not pass inside the arc=pass comment');
  await expectNotForwarded('arc comment dmarc=fail',
    mutateFirst(fixture, isTopAr, f => f.replace('dmarc=pass fromdomain=notify.cloudflare.com)', 'dmarc=fail fromdomain=notify.cloudflare.com)')));
  await expectNotForwarded('arc comment dmarc=none',
    mutateFirst(fixture, isTopAr, f => f.replace('dmarc=pass fromdomain=notify.cloudflare.com)', 'dmarc=none fromdomain=notify.cloudflare.com)')));
  await expectNotForwarded('arc comment without dmarc',
    mutateFirst(fixture, isTopAr, f => f.replace(' dmarc=pass fromdomain=notify.cloudflare.com)', ' fromdomain=notify.cloudflare.com)')));

  console.log('14. dmarc=pass / fromdomain only inside a nested comment of the arc=pass comment');
  await expectNotForwarded('dmarc=pass fromdomain in a nested comment',
    mutateFirst(fixture, isTopAr, f => f.replace('dmarc=pass fromdomain=notify.cloudflare.com)', '(dmarc=pass fromdomain=notify.cloudflare.com))')));
  await expectNotForwarded('fromdomain only in a nested comment',
    mutateFirst(fixture, isTopAr, f => f.replace('dmarc=pass fromdomain=notify.cloudflare.com)', 'dmarc=pass (fromdomain=notify.cloudflare.com))')));

  console.log('15. ARC-Seal uniqueness and tag-list parsing');
  {
    const realSeal = fields(fixture).find(isSeal(2));
    const evilSeal = realSeal.replace('d=google.com', 'd=evil.example');
    await expectNotForwarded('second ARC-Seal i=2 (d=evil.example) beside the real one',
      insertAfter(fixture, f => nameOf(f) === 'delivered-to', evilSeal));
    await expectNotForwarded('real ARC-Seal i=2 changed to d=evil.example, extra d=google.com seal added',
      insertAfter(mutateFirst(fixture, isSeal(2), f => f.replace('d=google.com', 'd=evil.example')), f => nameOf(f) === 'delivered-to', realSeal));
    await expectNotForwarded('duplicate d= tag in ARC-Seal i=2 (d=evil.example; d=google.com)',
      mutateFirst(fixture, isSeal(2), f => f.replace('d=google.com;', 'd=evil.example; d=google.com;')));
    await expectNotForwarded('duplicate d= tag in ARC-Seal i=2 (d=google.com; d=evil.example)',
      mutateFirst(fixture, isSeal(2), f => f.replace('d=google.com;', 'd=google.com; d=evil.example;')));
    await expectNotForwarded('unrelated malformed ARC-Seal: garbage',
      insertAfter(fixture, f => nameOf(f) === 'delivered-to', 'ARC-Seal: garbage'));
    await expectNotForwarded('ARC-Seal with a bad tag name',
      insertAfter(fixture, f => nameOf(f) === 'delivered-to', 'ARC-Seal: i=9; 1bad=x; d=google.com'));
  }

  console.log('16. parseGoogleArcProof() parser guards (direct)');
  {
    const SEAL = (i, d = 'google.com') => `ARC-Seal: i=${i}; a=rsa-sha256; t=1; cv=pass; d=${d}; s=arc; b=x`;
    const AR = (arc) => `Authentication-Results: mx.google.com; dkim=pass header.i=@example-org.com; ${arc}; dmarc=pass header.from=example-org.com`;
    const GOOD = 'arc=pass (i=2 spf=pass dmarc=pass fromdomain=notify.cloudflare.com)';
    // Google's own ARC-Authentication-Results for instance 2 (the AAR the
    // arc=pass summary must agree with).
    const AAR = (i = 2, from = 'notify.cloudflare.com', authserv = 'mx.google.com') =>
      `ARC-Authentication-Results: i=${i}; ${authserv}; dkim=pass header.i=@${from}; dmarc=pass (p=REJECT) header.from=${from}`;
    const block = (...lines) => [...lines, AAR()].join('\n');
    const table = [
      ['baseline', block(AR(GOOD), SEAL(2)), { instance: 2, fromDomain: 'notify.cloudflare.com' }],
      ['fromdomain on another host under the same root is returned as-is', block(AR('arc=pass (i=2 dmarc=pass fromdomain=Cloudflare.com)'), SEAL(2)), { instance: 2, fromDomain: 'cloudflare.com' }],
      ['two top-level arc= results', block(AR(`${GOOD}; arc=pass (i=2 dmarc=pass fromdomain=notify.cloudflare.com)`), SEAL(2)), null],
      ['duplicate i= in the comment', block(AR('arc=pass (i=2 i=2 dmarc=pass fromdomain=notify.cloudflare.com)'), SEAL(2)), null],
      ['duplicate fromdomain= in the comment', block(AR('arc=pass (i=2 dmarc=pass fromdomain=notify.cloudflare.com fromdomain=evil.example)'), SEAL(2)), null],
      ['i=0', block(AR('arc=pass (i=0 dmarc=pass fromdomain=notify.cloudflare.com)'), SEAL(0)), null],
      ['i=100', block(AR('arc=pass (i=100 dmarc=pass fromdomain=notify.cloudflare.com)'), SEAL(100)), null],
      ['quote in the comment text', block(AR('arc=pass (i=2 dmarc=pass "x" fromdomain=notify.cloudflare.com)'), SEAL(2)), null],
      ['text after the closing paren of the arc comment', block(AR(`${GOOD} trailing`), SEAL(2)), null],
      ['unbalanced parentheses in the AR value', block(`Authentication-Results: mx.google.com; ${GOOD}; spf=pass (oops`, SEAL(2)), null],
      ['stray closing paren in the AR value', block(`Authentication-Results: mx.google.com; ) ${GOOD}`, SEAL(2)), null],
      ['unclosed quote in the AR value', block(`Authentication-Results: mx.google.com; ${GOOD}; spf=pass "oops`, SEAL(2)), null],
      ['no arc comment', block(AR('arc=pass'), SEAL(2)), null],
      ['malformed fromdomain', block(AR('arc=pass (i=2 dmarc=pass fromdomain=-bad-.example)'), SEAL(2)), null],
      ['no Authentication-Results', block(SEAL(2)), null],
      ['empty input', '', null],
      ['non-string input', null, null],
    ];
    for (const [label, input, expected] of table) {
      const got = fns.parseGoogleArcProof(input);
      assert(`parseGoogleArcProof: ${label}`, JSON.stringify(got) === JSON.stringify(expected), got);
    }
    // Same-root fromdomain is accepted end to end through getRootDomain().
    await expectForwarded('fromdomain=cloudflare.com (same root as noreply@notify.cloudflare.com)',
      mutateFirst(fixture, isTopAr, f => f.replace('fromdomain=notify.cloudflare.com', 'fromdomain=cloudflare.com')));
  }

  console.log('17. ARC instance above the RFC 8617 maximum (50)');
  {
    const SEAL = (i) => `ARC-Seal: i=${i}; a=rsa-sha256; t=1; cv=pass; d=google.com; s=arc; b=x`;
    for (const i of [50, 51, 99]) {
      const b = [`Authentication-Results: mx.google.com; arc=pass (i=${i} dmarc=pass fromdomain=notify.cloudflare.com); dmarc=pass header.from=example-org.com`,
        SEAL(i), `ARC-Authentication-Results: i=${i}; mx.google.com; dmarc=pass header.from=notify.cloudflare.com`].join('\n');
      const got = fns.parseGoogleArcProof(b);
      if (i <= 50) assert(`parseGoogleArcProof: i=${i} is accepted`, !!got && got.instance === i, got);
      else assert(`parseGoogleArcProof: i=${i} is rejected`, got === null, got);
    }
  }

  console.log('18. Header names with whitespace before the colon are still the topmost header');
  {
    // A malformed-looking but valid (RFC 5322 obs-optional) topmost
    // "Authentication-Results :" must not be skipped in favour of a lower one.
    const topNoArc = `Authentication-Results : mx.google.com; arc=fail (i=2 dmarc=fail fromdomain=notify.cloudflare.com); dmarc=pass header.from=example-org.com`;
    await expectNotForwarded('topmost "Authentication-Results :" with arc=fail above the real arc=pass AR',
      insertAfter(fixture, f => nameOf(f) === 'delivered-to', topNoArc));
    await expectNotForwarded('extra "ARC-Seal :" i=2 d=evil.example beside the real seal',
      insertAfter(fixture, f => nameOf(f) === 'delivered-to', 'ARC-Seal : i=2; a=rsa-sha256; cv=pass; d=evil.example; s=x; b=x'));
    const two = 'Authentication-Results\t: mx.google.com; spf=fail; dmarc=fail\nAuthentication-Results: mx.google.com; spf=pass; dmarc=pass';
    const ar = fns.parseAuthResults(two);
    assert('parseAuthResults reads the topmost "Authentication-Results\\t:"', !!ar && ar.dmarc === 'fail', ar);
    const oar = fns.parseOriginalAuthDmarc('X-Original-Authentication-Results : mx.google.com; dmarc=fail header.from=a.example\nX-Original-Authentication-Results: mx.google.com; dmarc=pass header.from=a.example');
    assert('parseOriginalAuthDmarc reads the topmost "X-Original-Authentication-Results :"', !!oar && oar.dmarc === 'fail', oar);
  }

  console.log('19. Google\'s ARC-Authentication-Results for instance N must agree with the arc=pass summary');
  {
    const isAar = (i) => (f) => nameOf(f) === 'arc-authentication-results' && new RegExp(`^ARC-Authentication-Results:\\s*i=${i};`, 'i').test(f);
    await expectNotForwarded('ARC-Authentication-Results i=2 removed', removeAll(fixture, isAar(2)));
    await expectNotForwarded('ARC-Authentication-Results i=2 dmarc=fail',
      mutateFirst(fixture, isAar(2), f => f.replace('dmarc=pass (p=REJECT', 'dmarc=fail (p=REJECT')));
    await expectNotForwarded('ARC-Authentication-Results i=2 header.from on another root',
      mutateFirst(fixture, isAar(2), f => f.replace('header.from=notify.cloudflare.com', 'header.from=evil.example')));
    await expectNotForwarded('ARC-Authentication-Results i=2 from another authserv-id',
      mutateFirst(fixture, isAar(2), f => f.replace('i=2; mx.google.com;', 'i=2; mx.evil.example;')));
    await expectNotForwarded('ARC-Authentication-Results i=2 dmarc=pass only inside a comment',
      mutateFirst(fixture, isAar(2), f => f.replace('dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=notify.cloudflare.com',
        'dmarc=fail (dmarc=pass header.from=notify.cloudflare.com) header.from=notify.cloudflare.com')));
    const realAar = fields(fixture).find(isAar(2));
    await expectNotForwarded('two ARC-Authentication-Results i=2',
      insertAfter(fixture, f => nameOf(f) === 'delivered-to', realAar));
    // The fixture's real AAR i=2 is accepted (section 1), so this only
    // tightens what counts as proof.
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
