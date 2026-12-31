/**
 * Shared jsdom harness for tests that drive the real content-script banner.
 * bootBanner({ headers, authData, aiAvailable }) loads security-cache.js and
 * content.js into a fresh JSDOM and answers the page-world messages:
 *   gsi-fetch-headers -> gsi-headers-result with `headers` (raw path) or
 *                        `authData` (HTML path)
 *   gsi-check-ai      -> available / unavailable per `aiAvailable` (default false)
 *   gsi-analyze-email -> Ok verdict; the last request is kept on `scripted.lastAnalyze`
 * chrome.runtime getSenderInfo answers with a BIMI logo for the sender domain.
 * Not a test file itself: tests/*.js runs, tests/helpers/ does not.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const contentSource = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'content.js'), 'utf8');
const cacheSource = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'security-cache.js'), 'utf8');

function bootBanner({ headers, authData, aiAvailable = false } = {}) {
  const store = {};
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://mail.google.com/mail/u/0/',
    pretendToBeVisual: true,
    runScripts: 'dangerously',
  });
  const window = dom.window;
  window.console.debug = () => {};
  const scripted = { lastAnalyze: null };

  function reply(data) {
    // jsdom's postMessage does not set event.source, and the content script
    // ignores messages whose source is not this window.
    window.dispatchEvent(new window.MessageEvent('message', {
      data, source: window, origin: window.location.origin,
    }));
  }
  window.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.type === 'gsi-fetch-headers') {
      const result = { type: 'gsi-headers-result', requestId: data.requestId };
      if (headers !== undefined) result.headers = headers;
      if (authData !== undefined) result.authData = authData;
      reply(result);
    } else if (data.type === 'gsi-check-ai') {
      reply({
        type: 'gsi-ai-available-result', requestId: data.requestId,
        available: aiAvailable, hasApi: aiAvailable, status: aiAvailable ? 'available' : 'unavailable',
      });
    } else if (data.type === 'gsi-analyze-email') {
      scripted.lastAnalyze = data.data;
      reply({
        type: 'gsi-ai-analysis-result', requestId: data.requestId,
        verdict: 'Ok', summary: 'No concerns detected', reasons: ['No concerns detected'],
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
        setTimeout(() => cb({
          fullDomain: domain, rootDomain: domain,
          logoUrl: `https://logo.test/${domain}.svg`, logoSource: 'bimi',
        }), 0);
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

  const context = dom.getInternalVMContext();
  context.chrome = window.chrome;
  context.CSS = { escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, (ch) => '\\' + ch) };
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

/** Render an open Gmail message from `email` (subject + sender inside its container). */
function openMessage(window, { email, messageId = '18c0000000000001', subject = 'invoice' }) {
  const doc = window.document;
  const subjectEl = doc.createElement('div');
  subjectEl.className = 'hP';
  subjectEl.textContent = subject;
  const sender = doc.createElement('span');
  sender.className = 'gD';
  sender.setAttribute('email', email);
  const msg = doc.createElement('div');
  msg.setAttribute('data-legacy-message-id', messageId);
  msg.appendChild(sender);
  doc.body.append(subjectEl, msg);
}

/** Wait for the banner once the verdict pill has left "Checking". */
function waitSettledBanner(window, ms = 4000) {
  return waitFor(() => {
    const b = window.document.getElementById('gsi-banner');
    if (!b) return false;
    const pill = b.querySelector('.gsi-pill-verdict');
    return pill && pill.textContent !== 'Checking' ? b : false;
  }, ms);
}

function findPill(banner, text) {
  if (!banner) return null;
  return Array.from(banner.querySelectorAll('.gsi-pill'))
    .find((el) => el.textContent.indexOf(text) === 0) || null;
}

module.exports = { bootBanner, waitFor, openMessage, waitSettledBanner, findPill };
