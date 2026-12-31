/**
 * Issue #87: the original-sender strip swap and the verdict pill are gated on
 * recipientChecks.listForwarded (the same gate the AI uses since #85).
 *
 * Drives the real content-script banner in jsdom (HTML header path) with
 * three fixtures:
 *   (a) forged X-Original-Sender: ceo@bank.com on an attacker's own
 *       DMARC-passing domain with a self-added X-Google-Group-Id
 *       -> no strip swap, claim labelled unverified, verdict not Trusted
 *   (b) Workspace custom-domain group relay (group@company.com envelope,
 *       DMARC pass, external X-Original-Sender) without Google's ARC proof
 *       -> no strip swap, claim labelled unverified, verdict capped to
 *          Caution with the "Relay trusted, sender unverified" tooltip
 *   (b3) the same relay with Google's ARC proof (#94: topmost
 *       Authentication-Results arc=pass (i=2 ... dmarc=pass
 *       fromdomain=external.example) and ARC-Seal i=2 d=google.com)
 *       -> strip swaps to the original sender with a via badge, Trusted;
 *   (b4) the ARC-Seal i=2 signed by another domain -> fails closed as (b)
 *   (c) genuine googlegroups.com list-forwarded mail meeting every
 *       computeRecipientChecks() condition
 *       -> strip swaps to the original sender with a via badge, Trusted
 *   (d) same-org relay on a subdomain (team@lists.company.com relaying
 *       alice@company.com): one root domain, so no cap and no claim label
 *   (e) homograph envelope + claim -> Dangerous, no relay tooltip
 *   (f) unknown logo source + claim -> Caution from the logo cap, no relay
 *       tooltip
 *   (g) the real Workspace custom-domain Group message
 *       (tests/fixtures/custom-domain-group-arc.eml, #94), driven through
 *       tests/helpers/jsdom-banner.js on the raw `headers` path and the HTML
 *       authData path (real page-fetch.js handler): strip shows
 *       notify.cloudflare.com with a via badge, no relay cap, no unverified
 *       claim, no Reply-To pill. (g2) With its ARC-Seal i=2 removed it fails
 *       closed.
 * Fixture (b) is reopened with a warm security cache (cache-hit path) and
 * checks gsi_warned_at is written (the review prompt stays hidden).
 *
 * Asserted per fixture: strip domain, logo, avatar link,
 * stripRow.dataset.gsiProfileSender, via badge, unverified claim label and
 * the verdict pill class.
 * Run: node tests/original-sender-strip-gating.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const jsdomBanner = require('./helpers/jsdom-banner');
const { runPageFetchHandler, htmlPage, escapeHtml } = require('./helpers/page-fetch-handler');

const contentSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const arcFixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'custom-domain-group-arc.eml'), 'utf8')
  .replace(/\r\n/g, '\n').replace(/\n+$/, '');
const cacheSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'security-cache.js'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('  PASS: ' + name); }
  else { failed++; console.log('  FAIL: ' + name + (detail !== undefined ? ' — ' + JSON.stringify(detail) : '')); }
}

const logoFor = (domain) => `https://logo.test/${domain}.svg`;

function installImageOnload(window) {
  const proto = window.HTMLImageElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'src');
  Object.defineProperty(proto, 'src', {
    configurable: true,
    enumerable: desc ? desc.enumerable : true,
    get() {
      return desc && desc.get ? desc.get.call(this) : (this.getAttribute('src') || '');
    },
    set(value) {
      if (desc && desc.set) desc.set.call(this, value);
      else this.setAttribute('src', value);
      const img = this;
      const url = String(value || '');
      queueMicrotask(() => {
        if (url.indexOf('broken.test') !== -1) {
          if (typeof img.onerror === 'function') img.onerror();
        } else if (typeof img.onload === 'function') {
          img.onload();
        }
      });
    },
  });
}

function boot(opts = {}) {
  const store = {};
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://mail.google.com/mail/u/0/',
    pretendToBeVisual: true,
    runScripts: 'dangerously',
  });
  const window = dom.window;
  window.console.debug = () => {};

  const scripted = { auth: null };
  const authFetches = {};
  function reply(data) {
    // jsdom's postMessage does not set event.source; the content script
    // ignores messages whose source is not this window.
    window.dispatchEvent(new window.MessageEvent('message', {
      data, source: window, origin: window.location.origin,
    }));
  }
  window.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.type === 'gsi-fetch-headers') {
      authFetches[data.messageId] = (authFetches[data.messageId] || 0) + 1;
      const out = { type: 'gsi-headers-result', requestId: data.requestId, authData: scripted.auth };
      if (opts.headerDelayMs) setTimeout(() => reply(out), opts.headerDelayMs);
      else reply(out);
    } else if (data.type === 'gsi-check-ai') {
      reply({
        type: 'gsi-ai-available-result', requestId: data.requestId,
        available: false, hasApi: false, status: 'unavailable',
      });
    }
  });

  window.chrome = {
    runtime: {
      id: 'gsi-test',
      lastError: undefined,
      getURL: (p) => 'chrome-extension://gsi-test/' + p,
      getManifest: () => ({ version: 'test' }),
      sendMessage: (msg, cb) => {
        if (!msg || msg.action !== 'getSenderInfo') {
          if (cb) cb(undefined);
          return;
        }
        const domain = String(msg.email || '').split('@')[1] || 'example.test';
        setTimeout(() => {
          const extra = typeof opts.senderInfo === 'function' ? opts.senderInfo(domain) : null;
          cb({ fullDomain: domain, rootDomain: domain, logoUrl: logoFor(domain), logoSource: 'bimi', ...(extra || {}) });
        }, 0);
      },
      onMessage: { addListener: () => {} },
    },
    storage: {
      local: {
        get(keys, cb) {
          const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(store);
          const out = {};
          for (const key of list) if (key in store) out[key] = store[key];
          setTimeout(() => { if (typeof cb === 'function') cb(out); }, 0);
          return Promise.resolve(out);
        },
        set(obj, cb) {
          Object.assign(store, obj);
          setTimeout(() => { if (typeof cb === 'function') cb(); }, 0);
          return Promise.resolve();
        },
        remove() {},
        clear() {},
      },
    },
  };

  installImageOnload(window);
  const context = dom.getInternalVMContext();
  context.chrome = window.chrome;
  context.CSS = {
    escape(value) {
      return String(value).replace(/[^a-zA-Z0-9_-]/g, (ch) => '\\' + ch);
    },
  };
  vm.runInContext(cacheSource, context);
  vm.runInContext(contentSource, context);
  return { window, scripted, store, authFetches };
}

function waitFor(fn, ms) {
  const start = Date.now();
  return new Promise((resolve) => {
    (function tick() {
      let value = false;
      try { value = fn(); } catch (err) { return resolve(null); }
      if (value) return resolve(value);
      if (Date.now() - start > ms) return resolve(null);
      setTimeout(tick, 15);
    })();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const claimSettled = (b) => b.querySelector('.gsi-claim-unverified');

async function openEmail(session, { email, messageId, auth, settled }) {
  const { window, scripted } = session;
  scripted.auth = auth;
  const doc = window.document;
  doc.body.textContent = '';
  const subject = doc.createElement('div');
  subject.className = 'hP';
  subject.textContent = 'Subject';
  const sender = doc.createElement('span');
  sender.className = 'gD';
  sender.setAttribute('email', email);
  const msg = doc.createElement('div');
  msg.setAttribute('data-legacy-message-id', messageId);
  msg.appendChild(sender);
  doc.body.append(subject, msg);

  const banner = await waitFor(() => {
    const b = doc.getElementById('gsi-banner');
    if (!b) return false;
    const pill = b.querySelector('.gsi-pill-verdict');
    return pill && pill.textContent !== 'Checking' ? b : false;
  }, 4000);
  // The original-sender block runs after the header fetch: wait for its debug
  // section, then for a positive end-state marker of the branch under test
  // (settled), and for the envelope profile retries to have placed an avatar.
  // Absences are asserted only after these positive signals.
  if (banner) {
    await waitFor(() => banner.querySelector('.gsi-debug-section'), 2000);
    if (settled) await waitFor(() => settled(banner), 2000);
    await waitFor(() => strip(banner) && strip(banner).querySelector('.gsi-profile-link'), 2000);
  }
  return banner;
}

const AR = (domain) => `Authentication-Results: mx.google.com; dkim=pass header.i=@${domain}; spf=pass smtp.mailfrom=${domain}; dmarc=pass (p=REJECT) header.from=${domain}`;
const OAR = (domain) => `X-Original-Authentication-Results: mx.google.com; dkim=pass header.i=@${domain}; spf=pass smtp.mailfrom=${domain}; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${domain}`;

// #94: Gmail's topmost Authentication-Results for a Workspace custom-domain
// Group carries the ARC result of the Google hop that sealed instance 2.
const AR_ARC = (domain, origDomain) => `Authentication-Results: mx.google.com; dkim=pass header.i=@${domain}; arc=pass (i=2 spf=pass spfdomain=${origDomain} dkim=pass dkdomain=${origDomain} dmarc=pass fromdomain=${origDomain}); spf=pass smtp.mailfrom=${domain}; dmarc=pass (p=REJECT) header.from=${domain}`;
const SEAL = (i, d) => `ARC-Seal: i=${i}; a=rsa-sha256; t=1798594650; cv=pass; d=${d}; s=arc-20260327; b=c2lnbmF0dXJl`;
// Google's own ARC-Authentication-Results for that instance.
const AAR = (i, origDomain) => `ARC-Authentication-Results: i=${i}; mx.google.com; dkim=pass header.i=@${origDomain}; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${origDomain}`;

function authData({ from, envelopeDomain, origSender, origDomain, arcProof = false }) {
  return {
    rawHeaderBlock: [
      arcProof ? AR_ARC(envelopeDomain, origDomain) : AR(envelopeDomain),
      ...(arcProof ? [SEAL(2, 'google.com'), AAR(2, origDomain), SEAL(1, 'google.com'), AAR(1, origDomain)] : []),
      OAR(origDomain),
      `From: ${from}`,
      'To: me@example.test',
      'Delivered-To: me@example.test',
      'X-Google-Group-Id: 123456789',
      `X-Original-Sender: ${origSender}`,
    ].join('\n'),
    toHeader: 'me@example.test',
    ccHeader: '',
    deliveredTo: 'me@example.test',
    googleGroup: true,
    originalSender: origSender,
  };
}

function strip(banner) {
  return banner ? banner.querySelector('.gsi-strip-row') : null;
}

function stripDomain(banner) {
  const el = strip(banner) && strip(banner).querySelector('.gsi-strip-domain');
  return el ? el.textContent.trim() : null;
}

function logoSrc(banner) {
  const el = strip(banner) && strip(banner).querySelector('.gsi-logo');
  return el ? el.getAttribute('src') || '' : null;
}

function avatarHref(banner) {
  const el = strip(banner) && strip(banner).querySelector('.gsi-profile-link');
  return el ? el.getAttribute('href') || '' : null;
}

function viaBadge(banner) {
  return strip(banner) ? strip(banner).querySelector('.gsi-via-badge') : null;
}

const claimText = (addr) => `Claims original sender ${addr} (unverified)`;

// The claim may be shown as visible text or as a tooltip, anywhere in the
// banner outside the debug section.
function hasClaimLabel(banner, addr) {
  if (!banner) return false;
  const want = claimText(addr);
  for (const el of banner.querySelectorAll('*')) {
    if (el.closest('.gsi-debug-section')) continue;
    if ((el.getAttribute('title') || '').indexOf(want) !== -1) return true;
    if (el.children.length === 0 && (el.textContent || '').indexOf(want) !== -1) return true;
  }
  // Text split across child nodes of one element.
  for (const el of banner.querySelectorAll('*')) {
    if (el.closest('.gsi-debug-section')) continue;
    if ((el.textContent || '').indexOf(want) !== -1
      && !Array.from(el.children).some((c) => (c.textContent || '').indexOf(want) !== -1)) return true;
  }
  return false;
}

// Both documented surfaces: the strip domain tooltip and the
// .gsi-claim-unverified details section placed before the debug section.
function checkClaimSurfaces(banner, addr) {
  const domainEl = strip(banner) && strip(banner).querySelector('.gsi-strip-domain');
  check('strip domain tooltip carries the claim', !!domainEl && domainEl.title === claimText(addr), domainEl && domainEl.title);
  const section = banner && banner.querySelector('.gsi-claim-unverified');
  check('.gsi-claim-unverified details section exists', !!section);
  check('.gsi-claim-unverified sits right before the debug section',
    !!section && !!section.nextElementSibling && section.nextElementSibling.classList.contains('gsi-debug-section'),
    section && section.nextElementSibling && section.nextElementSibling.className);
}

function anyUnverifiedClaim(banner) {
  if (!banner) return false;
  for (const el of banner.querySelectorAll('*')) {
    if (el.closest('.gsi-debug-section')) continue;
    if ((el.getAttribute('title') || '').indexOf('Claims original sender') !== -1) return true;
    if ((el.textContent || '').indexOf('Claims original sender') !== -1) return true;
  }
  return false;
}

function verdictPill(banner) {
  return banner ? banner.querySelector('.gsi-pill-verdict') : null;
}

const searchSuffix = (addr) => 'from%3A' + encodeURIComponent(addr);

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) return null;
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  return null;
}

// Unit: originalSenderVerdict(verdictKey, envelopeEmail, recipientChecks)
// caps a Trusted envelope verdict at Caution when the message carries an
// X-Original-Sender claim on another domain that is not list-forwarded
// (relay trusted, sender unverified); list-forwarded mail keeps its verdict.
function unitVerdictHelper() {
  console.log('(unit) originalSenderVerdict caps an unverified claim, keeps list-forwarded mail');
  const helperSrc = extractFunction(contentSource, 'originalSenderVerdict');
  check('originalSenderVerdict exists in content.js', !!helperSrc);
  if (!helperSrc) return;
  const tldMatch = contentSource.match(/const MULTI_PART_TLDS = new Set\(\[[\s\S]*?\]\);/);
  const helpers = ['addressDomain', 'getRootDomain', 'claimedOriginalSender', 'unverifiedRelayClaim']
    .map((n) => extractFunction(contentSource, n) || '').join('\n');
  const fns = new Function(
    `${tldMatch ? tldMatch[0] : ''}\n${helpers}\n${helperSrc}\nreturn { originalSenderVerdict };`
  )();
  // Returns { verdictKey, claim }: the claim is set only when the cap applied
  const full = fns.originalSenderVerdict;
  const v = (...args) => { const r = full(...args); return r && typeof r === 'object' ? r.verdictKey : r; };
  const forged = { origSender: 'ceo@bank.com', listForwarded: false };
  check('envelope pass + unverified claim on another domain -> caution',
    v('trusted', 'ceo@attacker.com', forged) === 'caution', v('trusted', 'ceo@attacker.com', forged));
  const relay = { origSender: 'alice@external.example', listForwarded: false };
  check('Workspace custom-domain relay -> caution',
    v('trusted', 'group@company.com', relay) === 'caution', v('trusted', 'group@company.com', relay));
  const genuine = { origSender: 'alice@orig.example', listForwarded: true };
  check('list-forwarded mail stays trusted',
    v('trusted', 'team@googlegroups.com', genuine) === 'trusted', v('trusted', 'team@googlegroups.com', genuine));
  check('no claim stays trusted', v('trusted', 'a@x.com', { origSender: null, listForwarded: false }) === 'trusted');
  check('claim on the envelope domain stays trusted',
    v('trusted', 'a@x.com', { origSender: 'b@x.com', listForwarded: false }) === 'trusted');
  check('dangerous is never lowered', v('dangerous', 'ceo@attacker.com', forged) === 'dangerous');
  check('missing recipientChecks leaves the verdict', v('trusted', 'a@x.com', null) === 'trusted');
  check('caution input is returned unchanged', v('caution', 'ceo@attacker.com', forged) === 'caution');
  for (const bad of ['a@com', 'a@b@evil.com', 'not-an-address', '']) {
    check(`malformed claim ${JSON.stringify(bad)} stays trusted`,
      v('trusted', 'ceo@attacker.com', { origSender: bad, listForwarded: false }) === 'trusted');
  }
  // Same organisation on a subdomain: root domains match, so no cap
  check('subdomain relay (lists.company.com -> company.com) stays trusted',
    v('trusted', 'team@lists.company.com', { origSender: 'alice@company.com', listForwarded: false }) === 'trusted');
  check('subdomain claim (bank.com relaying mail.bank.com) stays trusted',
    v('trusted', 'noreply@bank.com', { origSender: 'alerts@mail.bank.com', listForwarded: false }) === 'trusted');
  check('co.uk orgs are compared by registrable root (a.co.uk vs b.co.uk -> caution)',
    v('trusted', 'x@a.co.uk', { origSender: 'y@b.co.uk', listForwarded: false }) === 'caution');
  // One evaluation yields both the cap decision and the tooltip address
  const capped = full('trusted', 'ceo@attacker.com', forged);
  check('capped result carries the claim', !!capped && capped.verdictKey === 'caution' && capped.claim === 'ceo@bank.com', capped);
  const uncapped = full('caution', 'ceo@attacker.com', forged);
  check('uncapped result has no claim', !!uncapped && uncapped.verdictKey === 'caution' && uncapped.claim === null, uncapped);
}

/** The fixture with every ARC-Seal i=2 field (and its folded lines) removed. */
function withoutSeal2(block) {
  const out = [];
  let skipping = false;
  for (const line of block.split('\n')) {
    if (/^[ \t]/.test(line)) { if (!skipping) out.push(line); continue; }
    skipping = /^ARC-Seal:\s*i=2;/i.test(line);
    if (!skipping) out.push(line);
  }
  const result = out.join('\n');
  if (result === block) throw new Error('ARC-Seal i=2 not found in fixture');
  return result;
}

const FIXTURE_ENVELOPE = 'group@example-org.com';
const FIXTURE_ORIGINAL = 'noreply@notify.cloudflare.com';

/**
 * Open the #94 fixture in the shared jsdom banner (tests/helpers/jsdom-banner.js)
 * on the raw `headers` path or the HTML authData path built by the real
 * page-fetch.js handler. Waits for the verdict, the debug section, and then
 * for either end state of the original-sender block (via badge or the
 * unverified-claim section), so absences are asserted only once it ran.
 */
async function openFixture(block, mode) {
  let opts;
  if (mode === 'raw') {
    opts = { headers: `${block}\n\nBody text.`.replace(/\n/g, '\r\n') };
  } else {
    const result = await runPageFetchHandler(htmlPage(escapeHtml(block)));
    if (!result || !result.authData) throw new Error('page-fetch.js returned no authData');
    opts = { authData: result.authData };
  }
  const { window } = jsdomBanner.bootBanner(opts);
  jsdomBanner.openMessage(window, {
    email: FIXTURE_ENVELOPE, messageId: '19b6d0000000a94', subject: '[Incident] Example notification',
  });
  const banner = await jsdomBanner.waitSettledBanner(window);
  if (banner) {
    await waitFor(() => banner.querySelector('.gsi-debug-section'), 2000);
    await waitFor(() => viaBadge(banner) || banner.querySelector('.gsi-claim-unverified'), 2000);
    await sleep(50);
  }
  return banner;
}

function replyToPillVisible(banner) {
  const pill = jsdomBanner.findPill(banner, 'REPLY-TO');
  return !!pill && pill.style.display !== 'none';
}

(async () => {
  unitVerdictHelper();

  console.log('(a) Forged X-Original-Sender on an attacker DMARC-pass domain (self-added X-Google-Group-Id)');
  {
    const session = boot();
    const env = 'ceo@attacker.com';
    const orig = 'ceo@bank.com';
    const banner = await openEmail(session, {
      email: env,
      messageId: 'forged111',
      auth: authData({ from: env, envelopeDomain: 'attacker.com', origSender: orig, origDomain: 'bank.com' }),
      settled: claimSettled,
    });
    check('banner rendered and auth settled', !!banner);
    check('strip keeps the envelope domain', stripDomain(banner) === 'attacker.com', stripDomain(banner));
    check('strip keeps the envelope logo', logoSrc(banner) === logoFor('attacker.com'), logoSrc(banner));
    check('avatar searches the envelope sender, not the claim',
      !!avatarHref(banner) && avatarHref(banner).endsWith(searchSuffix(env)), avatarHref(banner));
    check('profile slot not handed to the claimed sender',
      !!strip(banner) && strip(banner).dataset.gsiProfileSender !== orig, strip(banner) && strip(banner).dataset.gsiProfileSender);
    check('no via badge on the strip', !viaBadge(banner));
    check('claim labelled unverified', hasClaimLabel(banner, orig));
    checkClaimSurfaces(banner, orig);
    const pill = verdictPill(banner);
    check('verdict pill is not Trusted', !!pill && !pill.classList.contains('gsi-pill-trusted'), pill && pill.className);
    check('verdict pill is capped to Caution', !!pill && pill.classList.contains('gsi-pill-caution'), pill && pill.className);
    check('verdict tooltip says "Relay trusted, sender unverified"',
      !!pill && (pill.getAttribute('title') || '').indexOf('Relay trusted, sender unverified') !== -1, pill && pill.getAttribute('title'));
  }

  console.log('(b) Workspace custom-domain group relay without ARC proof (group@company.com, DMARC pass, external X-Original-Sender)');
  {
    const session = boot();
    const env = 'group@company.com';
    const orig = 'alice@external.example';
    const banner = await openEmail(session, {
      email: env,
      messageId: 'relay222',
      auth: authData({ from: `"Alice via Group" <${env}>`, envelopeDomain: 'company.com', origSender: orig, origDomain: 'external.example' }),
      settled: claimSettled,
    });
    check('banner rendered and auth settled', !!banner);
    check('strip keeps the envelope domain', stripDomain(banner) === 'company.com', stripDomain(banner));
    check('strip keeps the envelope logo', logoSrc(banner) === logoFor('company.com'), logoSrc(banner));
    check('avatar searches the envelope sender, not the claim',
      !!avatarHref(banner) && avatarHref(banner).endsWith(searchSuffix(env)), avatarHref(banner));
    check('profile slot not handed to the claimed sender',
      !!strip(banner) && strip(banner).dataset.gsiProfileSender !== orig, strip(banner) && strip(banner).dataset.gsiProfileSender);
    check('no via badge on the strip', !viaBadge(banner));
    check('claim labelled unverified', hasClaimLabel(banner, orig));
    const pill = verdictPill(banner);
    check('verdict pill is capped to Caution', !!pill && pill.classList.contains('gsi-pill-caution'), pill && pill.className);
    check('verdict pill is not Trusted', !!pill && !pill.classList.contains('gsi-pill-trusted'), pill && pill.className);
    check('verdict tooltip says "Relay trusted, sender unverified"',
      !!pill && (pill.getAttribute('title') || '').indexOf('Relay trusted, sender unverified') !== -1, pill && pill.getAttribute('title'));
    checkClaimSurfaces(banner, orig);
    // The capped verdict is what the review prompt reads: a warning is noted
    await waitFor(() => session.store.gsi_warned_at, 1000);
    check('gsi_warned_at is written for the capped verdict', !!session.store.gsi_warned_at, session.store);
    check('no review prompt row', !banner.querySelector('.gsi-review-prompt'));

    console.log('(b2) Same message reopened: security cache hit keeps the cap');
    session.window.document.body.textContent = '';
    await waitFor(() => !session.window.document.getElementById('gsi-banner'), 1000);
    await sleep(50);
    // A fresh fetch now returns headers with no X-Original-Sender, so only the
    // cached recipientChecks (cache-hit branch) can still carry the claim.
    const noClaim = authData({ from: `"Alice via Group" <${env}>`, envelopeDomain: 'company.com', origSender: orig, origDomain: 'external.example' });
    noClaim.rawHeaderBlock = noClaim.rawHeaderBlock.split('\n').filter((l) => !/^X-Original-Sender:/.test(l)).join('\n');
    noClaim.originalSender = null;
    const again = await openEmail(session, { email: env, messageId: 'relay222', auth: noClaim });
    check('banner rendered again', !!again && again !== banner);
    const pill2 = verdictPill(again);
    check('cache hit: verdict pill still Caution', !!pill2 && pill2.classList.contains('gsi-pill-caution'), pill2 && pill2.className);
    check('cache hit: relay tooltip kept',
      !!pill2 && (pill2.getAttribute('title') || '').indexOf('Relay trusted, sender unverified') !== -1, pill2 && pill2.getAttribute('title'));
  }

  console.log('(b3) Workspace custom-domain group relay WITH Google ARC proof (arc=pass fromdomain=external.example, ARC-Seal i=2 d=google.com)');
  {
    const session = boot();
    const env = 'group@company.com';
    const orig = 'alice@external.example';
    const banner = await openEmail(session, {
      email: env,
      messageId: 'relayarc777',
      auth: authData({ from: `"Alice via Group" <${env}>`, envelopeDomain: 'company.com', origSender: orig, origDomain: 'external.example', arcProof: true }),
      settled: (b) => (viaBadge(b) && strip(b).dataset.gsiProfileSender) || b.querySelector('.gsi-claim-unverified'),
    });
    check('banner rendered and auth settled', !!banner);
    check('strip swaps to the original sender domain', stripDomain(banner) === 'external.example', stripDomain(banner));
    check('strip swaps to the original sender logo', logoSrc(banner) === logoFor('external.example'), logoSrc(banner));
    check('profile slot owned by the original sender',
      !!strip(banner) && strip(banner).dataset.gsiProfileSender === orig, strip(banner) && strip(banner).dataset.gsiProfileSender);
    const via = viaBadge(banner);
    check('via badge names the group domain', !!via && via.textContent === 'via company.com', via && via.textContent);
    check('no unverified claim label', !anyUnverifiedClaim(banner));
    check('no .gsi-claim-unverified section', !!banner && !banner.querySelector('.gsi-claim-unverified'));
    const pill = verdictPill(banner);
    check('verdict pill is not capped to Caution', !!pill && !pill.classList.contains('gsi-pill-caution'), pill && pill.className);
    check('verdict pill stays Trusted', !!pill && pill.classList.contains('gsi-pill-trusted'), pill && pill.className);
    check('no relay tooltip',
      !!pill && (pill.getAttribute('title') || '').indexOf('Relay trusted') === -1, pill && pill.getAttribute('title'));
  }

  console.log('(b4) Same relay with its ARC-Seal i=2 signed by another domain: fails closed');
  {
    const session = boot();
    const env = 'group@company.com';
    const orig = 'alice@external.example';
    const auth = authData({ from: `"Alice via Group" <${env}>`, envelopeDomain: 'company.com', origSender: orig, origDomain: 'external.example', arcProof: true });
    auth.rawHeaderBlock = auth.rawHeaderBlock.replace(SEAL(2, 'google.com'), SEAL(2, 'evil.example'));
    const banner = await openEmail(session, { email: env, messageId: 'relayarc888', auth, settled: claimSettled });
    check('banner rendered and auth settled', !!banner);
    check('strip keeps the envelope domain', stripDomain(banner) === 'company.com', stripDomain(banner));
    check('no via badge on the strip', !viaBadge(banner));
    check('claim labelled unverified', hasClaimLabel(banner, orig));
    const pill = verdictPill(banner);
    check('verdict pill is capped to Caution', !!pill && pill.classList.contains('gsi-pill-caution'), pill && pill.className);
  }

  console.log('(c) Genuine googlegroups.com list-forwarded mail (every computeRecipientChecks() condition met)');
  {
    const session = boot();
    const env = 'team@googlegroups.com';
    const orig = 'alice@orig.example';
    const banner = await openEmail(session, {
      email: env,
      messageId: 'genuine333',
      auth: authData({ from: `"Alice via Team" <${env}>`, envelopeDomain: 'googlegroups.com', origSender: orig, origDomain: 'orig.example' }),
      settled: (b) => viaBadge(b) && strip(b).dataset.gsiProfileSender,
    });
    check('banner rendered and auth settled', !!banner);
    check('strip swaps to the original sender domain', stripDomain(banner) === 'orig.example', stripDomain(banner));
    check('strip swaps to the original sender logo', logoSrc(banner) === logoFor('orig.example'), logoSrc(banner));
    check('avatar searches the original sender',
      !!avatarHref(banner) && avatarHref(banner).endsWith(searchSuffix(orig)), avatarHref(banner));
    check('profile slot owned by the original sender',
      !!strip(banner) && strip(banner).dataset.gsiProfileSender === orig, strip(banner) && strip(banner).dataset.gsiProfileSender);
    const via = viaBadge(banner);
    check('via badge names the group domain', !!via && via.textContent === 'via googlegroups.com', via && via.textContent);
    check('no unverified claim label', !anyUnverifiedClaim(banner));
    const pill = verdictPill(banner);
    check('verdict pill stays Trusted', !!pill && pill.classList.contains('gsi-pill-trusted'), pill && pill.className);
  }

  console.log('(d) Same-org relay on a subdomain (team@lists.company.com relaying alice@company.com)');
  {
    const session = boot();
    const env = 'team@lists.company.com';
    const orig = 'alice@company.com';
    const banner = await openEmail(session, {
      email: env,
      messageId: 'subdom444',
      auth: authData({ from: `"Alice via Team" <${env}>`, envelopeDomain: 'lists.company.com', origSender: orig, origDomain: 'company.com' }),
    });
    check('banner rendered and auth settled', !!banner);
    check('strip keeps the envelope domain', stripDomain(banner) === 'lists.company.com', stripDomain(banner));
    check('no unverified claim label', !anyUnverifiedClaim(banner));
    const pill = verdictPill(banner);
    check('verdict pill stays Trusted', !!pill && pill.classList.contains('gsi-pill-trusted'), pill && pill.className);
  }

  console.log('(e) Homograph envelope + unverified claim -> Dangerous, no relay tooltip');
  {
    const session = boot({
      senderInfo: (domain) => (domain === 'attacker.com' ? { homograph: { isHomograph: true, scripts: ['Latin', 'Cyrillic'] } } : null),
    });
    const env = 'ceo@attacker.com';
    const orig = 'ceo@bank.com';
    const banner = await openEmail(session, {
      email: env,
      messageId: 'homo555',
      auth: authData({ from: env, envelopeDomain: 'attacker.com', origSender: orig, origDomain: 'bank.com' }),
      settled: claimSettled,
    });
    check('banner rendered and auth settled', !!banner);
    const pill = verdictPill(banner);
    check('verdict pill is Dangerous', !!pill && pill.classList.contains('gsi-pill-dangerous'), pill && pill.className);
    check('no relay tooltip on a Dangerous pill',
      !!pill && (pill.getAttribute('title') || '').indexOf('Relay trusted') === -1, pill && pill.getAttribute('title'));
  }

  console.log('(f) Unknown logo source + unverified claim -> Caution from the logo cap, no relay tooltip');
  {
    // Headers arrive after the logo resolved, so the logo cap is already in
    // place when the relay cap is evaluated
    const session = boot({
      headerDelayMs: 150,
      senderInfo: (domain) => (domain === 'attacker.com'
        ? { logoUrl: 'https://broken.test/logo.svg', logoSource: 'unknown', faviconSubUrl: null, faviconRootUrl: null }
        : null),
    });
    const env = 'ceo@attacker.com';
    const orig = 'ceo@bank.com';
    const banner = await openEmail(session, {
      email: env,
      messageId: 'logo666',
      auth: authData({ from: env, envelopeDomain: 'attacker.com', origSender: orig, origDomain: 'bank.com' }),
      settled: claimSettled,
    });
    check('banner rendered and auth settled', !!banner);
    const pill = verdictPill(banner);
    check('verdict pill is Caution', !!pill && pill.classList.contains('gsi-pill-caution'), pill && pill.className);
    check('no relay tooltip when the logo cap already applied',
      !!pill && (pill.getAttribute('title') || '').indexOf('Relay trusted') === -1, pill && pill.getAttribute('title'));
  }

  for (const mode of ['raw', 'HTML']) {
    const how = mode === 'raw' ? 'raw' : 'html';
    console.log(`(g) Real Workspace custom-domain Group message with Google ARC proof (#94 fixture, ${mode} path)`);
    {
      const banner = await openFixture(arcFixture, how);
      check(`${mode}: banner rendered and auth settled`, !!banner);
      check(`${mode}: strip domain is notify.cloudflare.com`, stripDomain(banner) === 'notify.cloudflare.com', stripDomain(banner));
      const via = viaBadge(banner);
      check(`${mode}: via badge is present`, !!via);
      check(`${mode}: via badge names the group domain`, !!via && via.textContent === 'via example-org.com', via && via.textContent);
      const pill = verdictPill(banner);
      check(`${mode}: verdict pill is not capped to Caution`, !!pill && !pill.classList.contains('gsi-pill-caution'), pill && pill.className);
      check(`${mode}: no relay tooltip`,
        !!pill && (pill.getAttribute('title') || '').indexOf('Relay trusted') === -1, pill && pill.getAttribute('title'));
      check(`${mode}: no .gsi-claim-unverified section`, !!banner && !banner.querySelector('.gsi-claim-unverified'));
      check(`${mode}: no unverified claim label`, !!banner && !anyUnverifiedClaim(banner));
      check(`${mode}: Reply-To pill is hidden`, !!banner && !replyToPillVisible(banner));
    }

    console.log(`(g2) Same fixture without its ARC-Seal i=2 fails closed (${mode} path)`);
    {
      const banner = await openFixture(withoutSeal2(arcFixture), how);
      check(`${mode} no seal: banner rendered and auth settled`, !!banner);
      check(`${mode} no seal: strip keeps the group domain`, stripDomain(banner) === 'example-org.com', stripDomain(banner));
      check(`${mode} no seal: no via badge`, !viaBadge(banner));
      check(`${mode} no seal: claim labelled unverified`, hasClaimLabel(banner, FIXTURE_ORIGINAL));
      check(`${mode} no seal: .gsi-claim-unverified section present`, !!banner && !!banner.querySelector('.gsi-claim-unverified'));
      const pill = verdictPill(banner);
      check(`${mode} no seal: verdict pill is capped to Caution`, !!pill && pill.classList.contains('gsi-pill-caution'), pill && pill.className);
      check(`${mode} no seal: Reply-To pill is shown`, replyToPillVisible(banner));
    }
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
