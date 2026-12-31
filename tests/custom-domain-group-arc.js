/**
 * Assertions for issue #94: a Workspace custom-domain Google Group (envelope
 * on the org's own domain, e.g. tech-accounts@bollandbranch.com) counts as
 * list-forwarded only with Google's ARC proof:
 *   1. X-Google-Group-Id in the raw header block,
 *   2. DMARC pass in the topmost Authentication-Results,
 *   3. an arc=pass (i=N ... dmarc=pass fromdomain=D) clause in that same
 *      topmost Authentication-Results, with D on X-Original-Sender's root
 *      domain,
 *   4. the ARC-Seal with i=N in the header block signed d=google.com
 *      (tag-list parsed, not a substring match).
 * Every other shape fails closed. Runs computeRecipientChecks() on the raw
 * `headers` path and on the HTML `authData` path built by the real
 * page-fetch.js handler, using a trimmed real header block
 * (tests/fixtures/custom-domain-group-arc.eml).
 * Run: node tests/custom-domain-group-arc.js
 */

const fs = require('fs');
const path = require('path');
const { extractFunction } = require('./helpers/extract-function');
const { runPageFetchHandler, htmlPage } = require('./helpers/page-fetch-handler');

const contentSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures', 'custom-domain-group-arc.eml'), 'utf8')
  .replace(/\r\n/g, '\n').replace(/\n+$/, '');

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

const NAMES = ['rawHeaderBlockOf', 'parseAuthResults', 'parseOriginalAuthDmarc', 'resolveAuthResults', 'parseMailingListHeaders', 'parseRecipientHeaders',
  'detectBccStatus', 'parseAddressList', 'detectReplyToMismatch', 'detectAnyReplyToMismatch', 'computeRecipientChecks', 'addressDomain', 'aiScoringSender'];
const tldMatch = contentSrc.match(/const MULTI_PART_TLDS = new Set\(\[[\s\S]*?\]\);/);
if (!tldMatch) throw new Error('MULTI_PART_TLDS not found');
const relayMatch = contentSrc.match(/const GOOGLE_GROUPS_RELAY_DOMAIN = [^;]+;/);
// parseGoogleArcProof is new in #94; before it exists a stub keeps the
// suite running so the positive cases fail as assertions, not as a crash.
let arcSrc;
try { arcSrc = extractFunction(contentSrc, 'parseGoogleArcProof', 'content.js'); }
catch { arcSrc = 'function parseGoogleArcProof() { return undefined; }'; }
const fns = new Function(
  `${relayMatch ? relayMatch[0] : ''}\n${tldMatch[0]}\n${extractFunction(contentSrc, 'getRootDomain')}\n${arcSrc}\n`
  + `${NAMES.map(n => extractFunction(contentSrc, n, 'content.js')).join('\n')}\n`
  + `return { getRootDomain, parseGoogleArcProof, ${NAMES.join(', ')} };`
)();

const ENV = 'tech-accounts@bollandbranch.com';
const ORIG = 'noreply@notify.cloudflare.com';
const TOP_ARC = 'arc=pass (i=2 spf=pass spfdomain=cf-bounce.notify.cloudflare.com dkim=pass dkdomain=notify.cloudflare.com dkim=pass dkdomain=cloudflare-smtp.com dmarc=pass fromdomain=notify.cloudflare.com);';

const escapeHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Index of the topmost Authentication-Results line (not ARC-Authentication-Results). */
function topArIndex(lines) {
  return lines.findIndex(l => /^authentication-results:/i.test(l));
}

/** Replace the one header (with its folded lines) starting at `startRe`. */
function replaceHeader(block, startRe, replacement) {
  const lines = block.split('\n');
  const i = lines.findIndex(l => startRe.test(l));
  if (i === -1) throw new Error(`header ${startRe} not found`);
  let j = i + 1;
  while (j < lines.length && /^[ \t]/.test(lines[j])) j++;
  lines.splice(i, j - i, ...(replacement === null ? [] : [].concat(replacement)));
  return lines.join('\n');
}

/** Edit the topmost Authentication-Results header only. */
function editTopAr(block, fn) {
  const lines = block.split('\n');
  const i = topArIndex(lines);
  let j = i + 1;
  while (j < lines.length && /^[ \t]/.test(lines[j])) j++;
  const edited = fn(lines.slice(i, j).join('\n'));
  lines.splice(i, j - i, ...edited.split('\n'));
  return lines.join('\n');
}

const sealRe = (n) => new RegExp(`^ARC-Seal: i=${n};`);

async function bothPaths(block, body = 'Body text.') {
  const rawChecks = fns.computeRecipientChecks({ headers: `${block}\n\n${body}` }, ENV);
  const msg = await runPageFetchHandler(htmlPage(escapeHtml(block), escapeHtml(body)));
  const htmlChecks = fns.computeRecipientChecks({ authData: msg && msg.authData }, ENV);
  return { rawChecks, htmlChecks, authData: msg && msg.authData };
}

async function expectClosed(label, block, body) {
  const { rawChecks, htmlChecks } = await bothPaths(block, body);
  assert(`${label}: raw path listForwarded is false`, rawChecks.listForwarded === false, rawChecks.listForwarded);
  assert(`${label}: HTML path listForwarded is false`, htmlChecks.listForwarded === false, htmlChecks.listForwarded);
  assert(`${label}: raw path scores the envelope`, fns.aiScoringSender(ENV, rawChecks) === ENV, fns.aiScoringSender(ENV, rawChecks));
}

(async () => {
  console.log('0. Fixture sanity');
  {
    assert('fixture has no personal Delivered-To address', !/jay@/i.test(FIXTURE));
    assert('fixture keeps the redacted Delivered-To', /^Delivered-To: user@example-org\.com$/m.test(FIXTURE));
    assert('fixture is a header block only (no empty line)', !/\n\n/.test(FIXTURE));
    assert('fixture keeps X-Google-Group-Id', /^X-Google-Group-Id: /m.test(FIXTURE));
    assert('fixture topmost AR carries the arc=pass clause', FIXTURE.split('\n')[topArIndex(FIXTURE.split('\n')) + 2].trim() === TOP_ARC);
    const fixturesDir = path.join(__dirname, 'fixtures');
    assert('tests/fixtures holds no .js file for the CI glob', !fs.readdirSync(fixturesDir).some(f => f.endsWith('.js')));
  }

  console.log('1. parseGoogleArcProof on the fixture');
  {
    const proof = fns.parseGoogleArcProof(FIXTURE);
    assert('returns instance 2', proof && proof.instance === 2, proof);
    assert('returns fromDomain notify.cloudflare.com', proof && proof.fromDomain === 'notify.cloudflare.com', proof);
    const crlf = fns.parseGoogleArcProof(FIXTURE.replace(/\n/g, '\r\n'));
    assert('CRLF line endings parse the same', crlf && crlf.instance === 2 && crlf.fromDomain === 'notify.cloudflare.com', crlf);
    const folded = editTopAr(FIXTURE, ar => ar.replace(TOP_ARC,
      'arc=pass (i=2 spf=pass spfdomain=cf-bounce.notify.cloudflare.com\n        dkim=pass dkdomain=notify.cloudflare.com dmarc=pass\n        fromdomain=Notify.Cloudflare.com);'));
    const fp = fns.parseGoogleArcProof(folded);
    assert('a folded arc=pass comment is unfolded first (domain lowercased)', fp && fp.instance === 2 && fp.fromDomain === 'notify.cloudflare.com', fp);
    assert('non-string input returns null', fns.parseGoogleArcProof(undefined) === null && fns.parseGoogleArcProof('') === null);
    const nested = editTopAr(FIXTURE, ar => ar.replace(TOP_ARC,
      'arc=pass (i=2 (dmarc=pass fromdomain=notify.cloudflare.com) dmarc=fail fromdomain=evil.example);'));
    assert('a nested comment cannot supply dmarc=pass / fromdomain', !fns.parseGoogleArcProof(nested), fns.parseGoogleArcProof(nested));
    const noFrom = editTopAr(FIXTURE, ar => ar.replace(TOP_ARC, 'arc=pass (i=2 spf=pass dkim=pass dmarc=pass);'));
    assert('arc=pass without fromdomain is not a proof', !fns.parseGoogleArcProof(noFrom), fns.parseGoogleArcProof(noFrom));
    const noI = editTopAr(FIXTURE, ar => ar.replace(TOP_ARC, 'arc=pass (spf=pass dmarc=pass fromdomain=notify.cloudflare.com);'));
    assert('arc=pass without i= is not a proof', !fns.parseGoogleArcProof(noI), fns.parseGoogleArcProof(noI));
    const twoArc = editTopAr(FIXTURE, ar => ar.replace(TOP_ARC, `${TOP_ARC}\n       arc=pass (i=1 dmarc=pass fromdomain=evil.example);`));
    assert('two arc= results in the topmost AR fail closed', !fns.parseGoogleArcProof(twoArc), fns.parseGoogleArcProof(twoArc));
    const dmarcTwice = editTopAr(FIXTURE, ar => ar.replace(TOP_ARC, 'arc=pass (i=2 dmarc=fail dmarc=pass fromdomain=notify.cloudflare.com);'));
    assert('any non-pass dmarc inside the arc comment fails closed', !fns.parseGoogleArcProof(dmarcTwice), fns.parseGoogleArcProof(dmarcTwice));
    const unclosed = editTopAr(FIXTURE, ar => ar.replace(TOP_ARC, 'arc=pass (i=2 dmarc=pass fromdomain=notify.cloudflare.com;'));
    assert('an unterminated arc comment fails closed', !fns.parseGoogleArcProof(unclosed), fns.parseGoogleArcProof(unclosed));
  }

  console.log('2. Fixture positive: raw headers path and HTML authData path');
  {
    const { rawChecks, htmlChecks, authData } = await bothPaths(FIXTURE);
    assert('HTML path built a rawHeaderBlock', !!(authData && authData.rawHeaderBlock));
    assert('HTML path saw X-Google-Group-Id', !!(authData && authData.googleGroup === true));
    for (const [label, checks] of [['raw', rawChecks], ['HTML', htmlChecks]]) {
      assert(`${label}: origSender is the Cloudflare address`, checks.origSender === ORIG, checks.origSender);
      assert(`${label}: listForwarded is true`, checks.listForwarded === true, checks.listForwarded);
      assert(`${label}: no Reply-To mismatch`, checks.replyToMismatch === null, checks.replyToMismatch);
      assert(`${label}: AI scores noreply@notify.cloudflare.com`, fns.aiScoringSender(ENV, checks) === ORIG, fns.aiScoringSender(ENV, checks));
    }
  }

  console.log('3. Negatives fail closed (both paths)');
  {
    await expectClosed('fromdomain on another root',
      editTopAr(FIXTURE, ar => ar.replace('fromdomain=notify.cloudflare.com', 'fromdomain=notify.cloudf1are.com')));
    await expectClosed('X-Original-Sender on another root than fromdomain',
      replaceHeader(FIXTURE, /^X-Original-Sender:/, 'X-Original-Sender: ceo@bank.example'));
    await expectClosed('ARC-Seal i=2 with d=evil.example',
      replaceHeader(FIXTURE, sealRe(2), ['ARC-Seal: i=2; a=rsa-sha256; t=1798594650; cv=pass;', '        d=evil.example; s=arc-20260327;', '        b=AAAA']));
    await expectClosed('ARC-Seal i=2 with d=google.com only inside another tag value',
      replaceHeader(FIXTURE, sealRe(2), ['ARC-Seal: i=2; a=rsa-sha256; t=1798594650; cv=pass;', '        d=evil.example; s=d=google.com;', '        b=AAAA']));
    await expectClosed('ARC-Seal i=2 with xd=google.com and no d=',
      replaceHeader(FIXTURE, sealRe(2), ['ARC-Seal: i=2; a=rsa-sha256; cv=pass; xd=google.com; s=arc;', '        b=AAAA']));
    await expectClosed('duplicate ARC-Seal i=2 (one d=evil.example)',
      replaceHeader(FIXTURE, /^X-Google-Group-Id:/, ['X-Google-Group-Id: 1066328676814', 'ARC-Seal: i=2; a=rsa-sha256; cv=pass; d=evil.example; s=arc; b=AAAA']));
    await expectClosed('no ARC-Seal for i=2', replaceHeader(FIXTURE, sealRe(2), null));
    await expectClosed('ARC-Seal i=2 only after the first empty line',
      replaceHeader(FIXTURE, sealRe(2), null),
      'ARC-Seal: i=2; a=rsa-sha256; t=1798594650; cv=pass; d=google.com; s=arc-20260327; b=AAAA');
    await expectClosed('arc=fail', editTopAr(FIXTURE, ar => ar.replace('arc=pass', 'arc=fail')));
    await expectClosed('arc=none', editTopAr(FIXTURE, ar => ar.replace(TOP_ARC, 'arc=none;')));
    {
      // Topmost AR loses the clause; a lower AR carries it.
      const lower = 'Authentication-Results: mx.google.com;\n       ' + TOP_ARC + '\n       dmarc=pass header.from=bollandbranch.com';
      const block = replaceHeader(editTopAr(FIXTURE, ar => ar.replace(TOP_ARC + '\n', '')), /^X-Google-Group-Id:/, ['X-Google-Group-Id: 1066328676814', ...lower.split('\n')]);
      await expectClosed('arc=pass only in a lower Authentication-Results', block);
    }
    await expectClosed('no X-Google-Group-Id', replaceHeader(FIXTURE, /^X-Google-Group-Id:/, null));
    await expectClosed('envelope dmarc=fail in the topmost AR',
      editTopAr(FIXTURE, ar => ar.replace('dmarc=pass (p=QUARANTINE', 'dmarc=fail (p=QUARANTINE')));
    await expectClosed('forged ARC-Authentication-Results with arc=pass, topmost AR without it',
      replaceHeader(editTopAr(FIXTURE, ar => ar.replace(TOP_ARC + '\n', '')), /^X-Google-Group-Id:/,
        ['X-Google-Group-Id: 1066328676814', 'ARC-Authentication-Results: i=4; mx.google.com; ' + TOP_ARC]));
    await expectClosed('arc=pass text in X-Note and Subject, topmost AR without it',
      replaceHeader(replaceHeader(editTopAr(FIXTURE, ar => ar.replace(TOP_ARC + '\n', '')), /^Subject:/, `Subject: ${TOP_ARC}`),
        /^X-Google-Group-Id:/, ['X-Google-Group-Id: 1066328676814', `X-Note: ${TOP_ARC}`]));
    await expectClosed('arc=pass clause inside another result\'s comment',
      editTopAr(FIXTURE, ar => ar.replace(TOP_ARC + '\n', '').replace('spf=pass (google.com:', `spf=pass (${TOP_ARC.replace(';', '')} google.com:`)));
  }

  console.log('4. googlegroups.com path is unchanged');
  {
    const env = 'team@googlegroups.com';
    const checks = fns.computeRecipientChecks({ headers: [
      'Authentication-Results: mx.google.com; dkim=pass header.i=@googlegroups.com; spf=pass smtp.mailfrom=googlegroups.com; dmarc=pass header.from=googlegroups.com',
      'X-Original-Authentication-Results: mx.google.com; dmarc=pass (p=NONE) header.from=orig.example',
      'From: "Alice via Team" <team@googlegroups.com>', 'X-Google-Group-Id: 123', 'X-Original-Sender: alice@orig.example',
    ].join('\r\n') }, env);
    assert('googlegroups.com relay without ARC is still list-forwarded', checks.listForwarded === true, checks.listForwarded);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(err => { console.error(err); process.exit(1); });
