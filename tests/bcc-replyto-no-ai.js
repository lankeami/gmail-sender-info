/**
 * BCC and Reply-To pills come from header parsing, not from the AI. They must
 * render when Gemini Nano is unavailable, and still render (and still reach
 * the AI request) when it is available.
 * Drives the real content-script banner in jsdom.
 * Run: node tests/bcc-replyto-no-ai.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const contentSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const cacheSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'security-cache.js'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('  PASS: ' + name); }
  else { failed++; console.log('  FAIL: ' + name); }
}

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

// HTML-path auth comes only from Authentication-Results in rawHeaderBlock.
const PASS_AR = 'Authentication-Results: mx.google.com; spf=pass; dkim=pass; dmarc=pass';

function boot(store) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://mail.google.com/mail/u/0/',
    pretendToBeVisual: true,
    runScripts: 'dangerously',
  });
  const window = dom.window;
  const skips = [];
  window.console.debug = (...args) => {
    const line = args.map(String).join(' ');
    if (line.indexOf('[GSI review]') === 0) skips.push(line);
  };

  const scripted = { auth: null, ai: 'Ok', aiAvailable: true, aiRequests: 0 };
  function reply(data) {
    // jsdom's postMessage does not set event.source, and the content script
    // ignores messages whose source is not this window.
    const ev = new window.MessageEvent('message', {
      data,
      source: window,
      origin: window.location.origin,
    });
    window.dispatchEvent(ev);
  }
  window.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.type === 'gsi-fetch-headers') {
      reply({
        type: 'gsi-headers-result',
        requestId: data.requestId,
        authData: scripted.auth,
      });
    } else if (data.type === 'gsi-check-ai') {
      reply({
        type: 'gsi-ai-available-result',
        requestId: data.requestId,
        available: scripted.aiAvailable,
        hasApi: scripted.aiAvailable,
        status: scripted.aiAvailable ? 'available' : 'unavailable',
      });
    } else if (data.type === 'gsi-analyze-email') {
      scripted.aiRequests++;
      scripted.lastAnalyze = data.data;
      reply({
        type: 'gsi-ai-analysis-result',
        requestId: data.requestId,
        verdict: scripted.ai,
        summary: scripted.ai === 'Ok' ? 'No concerns detected' : 'Looks risky',
        reasons: [scripted.ai === 'Ok' ? 'No concerns detected' : 'Urgent tone'],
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
          cb({
            fullDomain: domain,
            rootDomain: domain,
            logoUrl: 'https://example.com/logo.svg',
            logoSource: 'bimi',
          });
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
          const deliver = () => { if (typeof cb === 'function') cb(out); };
          setTimeout(deliver, 0);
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
  return { window, skips, scripted };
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

function findPill(banner, text) {
  if (!banner) return null;
  return Array.from(banner.querySelectorAll('.gsi-pill'))
    .find((el) => el.textContent.indexOf(text) === 0) || null;
}

async function openEmail(session, { email, messageId, auth, aiAvailable }) {
  const { window, scripted } = session;
  scripted.auth = auth;
  scripted.aiAvailable = aiAvailable;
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
  // As in Gmail, the sender header sits inside its message container.
  msg.appendChild(sender);
  doc.body.append(subject, msg);

  // Wait until auth has settled (verdict no longer Checking).
  const banner = await waitFor(() => {
    const b = doc.getElementById('gsi-banner');
    if (!b) return false;
    const pill = b.querySelector('.gsi-pill-verdict');
    return pill && pill.textContent !== 'Checking' ? b : false;
  }, 4000);
  return banner;
}

function waitVisible(banner, text, ms) {
  return waitFor(() => {
    const pill = findPill(banner, text);
    return pill && pill.style.display !== 'none' ? pill : false;
  }, ms);
}


// User (Delivered-To) is absent from To/Cc -> BCC. Reply-To points elsewhere.
function suspiciousAuth() {
  return {
    rawHeaderBlock: 'From: a@alpha.test\n' + PASS_AR,
    toHeader: 'someone@alpha.test',
    ccHeader: '',
    deliveredTo: 'me@example.test',
    replyTo: 'Collector <pay@evil.test>',
  };
}

function cleanAuth() {
  return {
    rawHeaderBlock: 'From: a@alpha.test\n' + PASS_AR,
    toHeader: 'me@example.test',
    ccHeader: '',
    deliveredTo: 'me@example.test',
    replyTo: 'a@alpha.test',
  };
}

const store = () => ({});

(async () => {
  console.log('AI unavailable: BCC and Reply-To pills still render');
  {
    const session = boot(store());
    const banner = await openEmail(session, {
      email: 'a@alpha.test', messageId: 'noai111', auth: suspiciousAuth(), aiAvailable: false,
    });
    check('banner rendered and auth settled', !!banner);
    const bcc = await waitVisible(banner, 'BCC', 2000);
    check('BCC pill is visible with AI unavailable', !!bcc);
    const reply = await waitVisible(banner, 'REPLY-TO', 2000);
    check('Reply-To pill is visible with AI unavailable', !!reply);
    check('Reply-To tooltip names the reply domain',
      !!reply && reply.title.indexOf('pay@evil.test') !== -1 && reply.title.indexOf('evil.test') !== -1);
    check('no AI analysis was requested', session.scripted.aiRequests === 0);
  }

  console.log('AI unavailable: clean headers keep the pills hidden');
  {
    const session = boot(store());
    const banner = await openEmail(session, {
      email: 'a@alpha.test', messageId: 'noai222', auth: cleanAuth(), aiAvailable: false,
    });
    await new Promise((r) => setTimeout(r, 300));
    const bcc = findPill(banner, 'BCC');
    const reply = findPill(banner, 'REPLY-TO');
    check('BCC pill exists and stays hidden', !!bcc && bcc.style.display === 'none');
    check('Reply-To pill exists and stays hidden', !!reply && reply.style.display === 'none');
  }

  console.log('AI available: pills render and results still reach the AI');
  {
    const session = boot(store());
    const banner = await openEmail(session, {
      email: 'a@alpha.test', messageId: 'ai333', auth: suspiciousAuth(), aiAvailable: true,
    });
    check('BCC pill is visible with AI available', !!(await waitVisible(banner, 'BCC', 2000)));
    check('Reply-To pill is visible with AI available', !!(await waitVisible(banner, 'REPLY-TO', 2000)));
    const sent = await waitFor(() => session.scripted.lastAnalyze || false, 2000);
    check('AI request carries recipientStatus bcc', !!sent && sent.recipientStatus === 'bcc');
    check('AI request carries the Reply-To mismatch',
      !!sent && !!sent.replyToMismatch && sent.replyToMismatch.replyToDomain === 'evil.test');
  }

  console.log('cached auth entry: reopening keeps the BCC / Reply-To pills and AI signals');
  {
    const session = boot(store());
    const first = await openEmail(session, {
      email: 'a@alpha.test', messageId: 'cache444', auth: suspiciousAuth(), aiAvailable: true,
    });
    check('first open shows the BCC pill', !!(await waitVisible(first, 'BCC', 2000)));
    await waitFor(() => session.scripted.lastAnalyze || false, 2000);
    // A fresh header fetch would now return clean headers (pills hidden), so
    // visible pills on the reopen can only come from the cached recipientChecks.
    session.scripted.lastAnalyze = null;
    const again = await openEmail(session, {
      email: 'a@alpha.test', messageId: 'cache444', auth: cleanAuth(), aiAvailable: true,
    });
    check('reopen: BCC pill comes from the cached entry', !!(await waitVisible(again, 'BCC', 2000)));
    check('reopen: Reply-To pill comes from the cached entry', !!(await waitVisible(again, 'REPLY-TO', 2000)));
    const sent = await waitFor(() => session.scripted.lastAnalyze || false, 2000);
    check('reopen: AI request still carries recipientStatus bcc', !!sent && sent.recipientStatus === 'bcc');
    check('reopen: AI request still carries the Reply-To mismatch',
      !!sent && !!sent.replyToMismatch && sent.replyToMismatch.replyToDomain === 'evil.test');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
