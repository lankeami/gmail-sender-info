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
 *       DMARC pass, external X-Original-Sender)
 *       -> no strip swap, claim labelled unverified, verdict capped to
 *          Caution with the "Relay trusted, sender unverified" tooltip
 *   (c) genuine googlegroups.com list-forwarded mail meeting every
 *       computeRecipientChecks() condition
 *       -> strip swaps to the original sender with a via badge, Trusted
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

const contentSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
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
        if (url.indexOf('caution.svg') !== -1) {
          if (typeof img.onerror === 'function') img.onerror();
        } else if (typeof img.onload === 'function') {
          img.onload();
        }
      });
    },
  });
}

function boot() {
  const store = {};
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://mail.google.com/mail/u/0/',
    pretendToBeVisual: true,
    runScripts: 'dangerously',
  });
  const window = dom.window;
  window.console.debug = () => {};

  const scripted = { auth: null };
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
      reply({ type: 'gsi-headers-result', requestId: data.requestId, authData: scripted.auth });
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
          cb({ fullDomain: domain, rootDomain: domain, logoUrl: logoFor(domain), logoSource: 'bimi' });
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
  return { window, scripted };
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

async function openEmail(session, { email, messageId, auth }) {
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
  // section, then long enough for requestSenderInfo() and any strip swap, and
  // for the envelope profile retries (500ms) to have placed an avatar.
  if (banner) await waitFor(() => banner.querySelector('.gsi-debug-section'), 2000);
  await sleep(700);
  return banner;
}

const AR = (domain) => `Authentication-Results: mx.google.com; dkim=pass header.i=@${domain}; spf=pass smtp.mailfrom=${domain}; dmarc=pass (p=REJECT) header.from=${domain}`;
const OAR = (domain) => `X-Original-Authentication-Results: mx.google.com; dkim=pass header.i=@${domain}; spf=pass smtp.mailfrom=${domain}; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${domain}`;

function authData({ from, envelopeDomain, origSender, origDomain }) {
  return {
    rawHeaderBlock: [
      AR(envelopeDomain),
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
  const fns = new Function(
    `${extractFunction(contentSource, 'addressDomain')}\n${extractFunction(contentSource, 'claimedOriginalSender')}\n${helperSrc}\nreturn { originalSenderVerdict };`
  )();
  const v = fns.originalSenderVerdict;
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
    const pill = verdictPill(banner);
    check('verdict pill is not Trusted', !!pill && !pill.classList.contains('gsi-pill-trusted'), pill && pill.className);
  }

  console.log('(b) Workspace custom-domain group relay (group@company.com, DMARC pass, external X-Original-Sender)');
  {
    const session = boot();
    const env = 'group@company.com';
    const orig = 'alice@external.example';
    const banner = await openEmail(session, {
      email: env,
      messageId: 'relay222',
      auth: authData({ from: `"Alice via Group" <${env}>`, envelopeDomain: 'company.com', origSender: orig, origDomain: 'external.example' }),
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
    });
    check('banner rendered and auth settled', !!banner);
    await waitFor(() => viaBadge(banner), 2000);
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

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
