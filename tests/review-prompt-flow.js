/**
 * Drives the real content-script banner for the review prompt.
 * Documents once-per-tab behavior. Seeing the prompt consumes the tab.
 * A later warning does not give that showing back, and a warning on the
 * banner that is currently showing the prompt removes the row while leaving
 * the tab consumed. A warning before any showing leaves the tab unused.
 * Run: node tests/review-prompt-flow.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const contentPath = path.join(__dirname, '..', 'src', 'content.js');
const contentSource = fs.readFileSync(contentPath, 'utf8');
const cacheSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'security-cache.js'), 'utf8');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('  PASS: ' + name); }
  else { failed++; console.log('  FAIL: ' + name); }
}

const DAY = 86400000;

function eligibleStore() {
  const now = Date.now();
  return {
    gsi_first_use_time: now - 40 * DAY,
    gsi_email_view_count: 30,
    gsi_warned_at: now - 10 * DAY,
  };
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

// Gmail's tab title carries the signed-in account (the subject comes first).
const ACCOUNT_TITLE = 'Thread subject - me@mine.test - Gmail';

function boot(store, { title = ACCOUNT_TITLE, source = contentSource } = {}) {
  const dom = new JSDOM('<!doctype html><html><head><title></title></head><body></body></html>', {
    url: 'https://mail.google.com/mail/u/0/',
    pretendToBeVisual: true,
    runScripts: 'dangerously',
  });
  const window = dom.window;
  window.document.title = title;
  const skips = [];
  // Errors the participants pipeline logs ('[GSI people] ...'). openThread
  // fails any flow that logs one unless it expects it, so negative checks
  // (no INTRO, chip hidden, prompt not shown) cannot pass because the
  // pipeline threw partway through.
  const pipelineErrors = [];
  window.console.debug = (...args) => {
    const line = args.map(String).join(' ');
    if (line.indexOf('[GSI review]') === 0) skips.push(line);
    if (line.indexOf('[GSI people]') === 0) pipelineErrors.push(line);
  };

  // authById: per-message authData (thread cases); participants: print-view
  // reply for gsi-fetch-thread-participants; noMail: root domains whose
  // checkDomain MX lookup answers acceptsMail false.
  // domainChecks: every root domain sent to the background checkDomain (MX) lookup.
  // aiUnavailable: gsi-check-ai answers available:false, hasApi:false (the
  // AI line is hidden). holdDomainChecks: checkDomain replies queue in
  // heldDomainChecks until the test calls them.
  const scripted = {
    auth: null, ai: 'Ok', authById: null, participants: null, noMail: [], domainChecks: [], analyzed: [],
    aiUnavailable: false, holdDomainChecks: false, heldDomainChecks: [], holdHeaders: false, heldHeaders: [],
  };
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
      if (scripted.holdHeaders) {
        // Queue the reply until the test calls it (recipientChecks stays pending).
        scripted.heldHeaders.push(() => reply({ type: 'gsi-headers-result', requestId: data.requestId, authData: scripted.auth }));
        return;
      }
      if (scripted.headersError) {
        reply({ type: 'gsi-headers-result', requestId: data.requestId, error: scripted.headersError });
        return;
      }
      reply({
        type: 'gsi-headers-result',
        requestId: data.requestId,
        authData: (scripted.authById && scripted.authById[data.messageId]) || scripted.auth,
      });
    } else if (data.type === 'gsi-fetch-thread-participants') {
      if (scripted.participantsNoReply) return; // page-fetch never answers: content-side timeout fires
      reply(scripted.participantsError
        ? { type: 'gsi-thread-participants-result', requestId: data.requestId, participants: null, error: scripted.participantsError }
        : {
          type: 'gsi-thread-participants-result',
          requestId: data.requestId,
          participants: scripted.participants || [],
        });
    } else if (data.type === 'gsi-check-ai') {
      reply(scripted.aiUnavailable
        ? { type: 'gsi-ai-available-result', requestId: data.requestId, available: false, hasApi: false, status: 'unavailable' }
        : {
          type: 'gsi-ai-available-result',
          requestId: data.requestId,
          available: true,
          hasApi: true,
          status: 'available',
        });
    } else if (data.type === 'gsi-analyze-email') {
      scripted.analyzed.push(data.data);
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
        if (msg && msg.action === 'checkDomain') {
          scripted.domainChecks.push(msg.domain);
          // checkDomainMode scripts the transport failures requestDomainCheck maps to null.
          const mode = scripted.checkDomainMode;
          if (mode === 'throw') throw new Error('Extension context invalidated.');
          if (mode === 'lastError') {
            setTimeout(() => {
              window.chrome.runtime.lastError = { message: 'Could not establish connection.' };
              try { if (cb) cb(undefined); } finally { window.chrome.runtime.lastError = undefined; }
            }, 0);
            return;
          }
          const acceptsMail = scripted.noMail.indexOf(msg.domain) === -1;
          const answer = mode === 'undefined' ? undefined
            : mode === 'error' ? { error: 'Invalid domain' }
            : mode === 'null' ? { acceptsMail: null }
            : mode === 'string' ? { acceptsMail: 'false' }
            : { acceptsMail };
          if (scripted.holdDomainChecks) {
            scripted.heldDomainChecks.push(() => { if (cb) cb(answer); });
            return;
          }
          setTimeout(() => { if (cb) cb(answer); }, 0);
          return;
        }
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
  vm.runInContext(source, context);
  return { window, skips, scripted, pipelineErrors };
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

async function openEmail(session, { email, messageId, auth, ai, noMessageId = false }) {
  const { window, skips, scripted } = session;
  const before = skips.length;
  scripted.auth = auth;
  scripted.ai = ai;
  const doc = window.document;
  doc.body.textContent = '';
  const subject = doc.createElement('div');
  subject.className = 'hP';
  subject.textContent = 'Subject';
  const sender = doc.createElement('span');
  sender.className = 'gD';
  sender.setAttribute('email', email);
  doc.body.append(subject);
  if (!noMessageId) {
    // As in Gmail, the sender header sits inside its message container.
    const msg = doc.createElement('div');
    msg.setAttribute('data-legacy-message-id', messageId);
    msg.appendChild(sender);
    doc.body.appendChild(msg);
  } else {
    doc.body.appendChild(sender);
  }

  const settled = await waitFor(() => {
    const banner = doc.getElementById('gsi-banner');
    if (!banner) return false;
    const pill = banner.querySelector('.gsi-pill-verdict');
    if (!pill || pill.textContent === 'Checking') return false;
    const aiLine = banner.querySelector('.gsi-ai-line-text');
    const aiText = aiLine ? aiLine.textContent : '';
    if (!aiText || /Analyz|Retrying/.test(aiText)) return false;
    const prompt = banner.querySelector('.gsi-review-prompt');
    const fresh = skips.slice(before);
    const decisive = fresh.some((line) => line.indexOf('ai-pending') === -1 && line.indexOf('auth-pending') === -1);
    if (prompt || decisive) return { prompt: !!prompt, skips: fresh, banner };
    return false;
  }, 4000);
  return settled || { prompt: false, skips: skips.slice(before), banner: doc.getElementById('gsi-banner') };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Gmail print-view date ("Mon, Dec 28, 2026 at 10:15 AM", local time). */
function printViewDate(d) {
  const h = d.getHours();
  const mm = String(d.getMinutes()).padStart(2, '0');
  return WEEKDAYS[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear()
    + ' at ' + ((h % 12) || 12) + ':' + mm + ' ' + (h < 12 ? 'AM' : 'PM');
}

/**
 * Open a thread: every message is expanded in the DOM (so its raw headers are
 * fetched), the print view lists the same messages plus To/Cc, and the banner
 * sender is the first message. Waits for the banner, the AI line and the
 * people chip to settle, then reports the final prompt state.
 * messages: [{ id, email, name, date: Date, ar: 'Authentication-Results: ...' }]
 * pvDate: formats a message Date as the print view shows it (default printViewDate).
 */
async function openThread(session, {
  messages, to, cc, ai, noMail, participantsError = null, participantsNoReply = false, noPermId = false,
  expectRows = true, pvDate = printViewDate, collapsed = [], expectPipelineError = false, settleMs = 4000,
}) {
  const { window, skips, scripted, pipelineErrors } = session;
  const before = skips.length;
  const errorsBefore = pipelineErrors.length;
  scripted.ai = ai;
  scripted.participantsError = participantsError;
  scripted.participantsNoReply = participantsNoReply;
  scripted.noMail = noMail || [];
  scripted.authById = {};
  for (const m of messages) {
    scripted.authById[m.id] = {
      rawHeaderBlock: 'From: ' + m.name + ' <' + m.email + '>\nDate: ' + m.date.toUTCString() + '\n' + m.ar,
      fromHeader: m.name + ' <' + m.email + '>',
      deliveredTo: m.deliveredTo || '',
    };
  }
  scripted.auth = scripted.authById[messages[0].id];
  scripted.participants = messages.map((m) => ({
    from: { name: m.name, email: m.email },
    date: pvDate(m.date),
    to: to || [],
    cc: cc || [],
  }));

  const doc = window.document;
  doc.body.textContent = '';
  const subject = doc.createElement('h2');
  subject.className = 'hP';
  if (!noPermId) subject.setAttribute('data-thread-perm-id', 'thread-f:' + messages[0].id);
  subject.textContent = 'Thread subject';
  const sender = doc.createElement('span');
  sender.className = 'gD';
  sender.setAttribute('email', messages[0].email);
  doc.body.append(subject);
  // collapsed: message ids left out of the DOM (not expanded, so not fetched).
  // The strip's sender (.gD) lives inside its own message container, as in
  // Gmail, so getMessageId() resolves the banner to that message (issue #81).
  let senderPlaced = false;
  for (const m of messages) {
    if (collapsed.indexOf(m.id) !== -1) continue;
    const el = doc.createElement('div');
    el.setAttribute('data-legacy-message-id', m.id);
    if (!senderPlaced && m.id === messages[0].id) { el.appendChild(sender); senderPlaced = true; }
    doc.body.appendChild(el);
  }
  if (!senderPlaced) doc.body.insertBefore(sender, subject.nextSibling);

  const settled = await waitFor(() => {
    const banner = doc.getElementById('gsi-banner');
    if (!banner) return false;
    const pill = banner.querySelector('.gsi-pill-verdict');
    if (!pill || pill.textContent === 'Checking') return false;
    const aiLine = banner.querySelector('.gsi-ai-line-text');
    const aiText = aiLine ? aiLine.textContent : '';
    if (!aiText || /Analyz|Retrying/.test(aiText)) return false;
    if (!expectRows) return banner;
    const chip = banner.querySelector('.gsi-people-chip');
    if (!chip || chip.classList.contains('gsi-people-chip-loading')) return false;
    if (!banner.querySelector('.gsi-people-row')) return false;
    return banner;
  }, settleMs);
  // Let any warning raised by the people rows reach the review prompt.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const newErrors = pipelineErrors.slice(errorsBefore);
  if (!expectPipelineError) check('openThread: participants pipeline logged no error', newErrors.length === 0);
  const banner = settled || doc.getElementById('gsi-banner');
  const rowEls = banner ? Array.from(banner.querySelectorAll('.gsi-people-row')) : [];
  const rowStates = rowEls.map((r) => r.getAttribute('data-state'));
  const rowByDomain = {};
  for (const r of rowEls) {
    const d = r.querySelector('.gsi-people-domain');
    if (d) rowByDomain[d.textContent] = r.getAttribute('data-state');
  }
  return {
    settled: !!settled,
    prompt: !!(banner && banner.querySelector('.gsi-review-prompt')),
    rowStates,
    rowByDomain,
    skips: skips.slice(before),
    banner,
    pipelineErrors: newErrors,
  };
}

(async () => {
  console.log('same tab: show once, then not again');
  {
    const store = eligibleStore();
    const session = boot(store);
    const trusted = { rawHeaderBlock: PASS_AR };
    const caution = { rawHeaderBlock: 'Authentication-Results: mx.google.com; spf=neutral; dkim=neutral; dmarc=none' };

    const a = await openEmail(session, {
      email: 'a@alpha.test', messageId: 'aaa111', auth: trusted, ai: 'Ok',
    });
    check('A Trusted+OK shows the prompt', a.prompt === true);

    const b = await openEmail(session, {
      email: 'b@beta.test', messageId: 'bbb222', auth: caution, ai: 'Caution',
    });
    check('B with a warning shows nothing', b.prompt === false);

    const c = await openEmail(session, {
      email: 'c@gamma.test', messageId: 'ccc333', auth: trusted, ai: 'Ok',
    });
    check('C Trusted+OK in the same tab does not show', c.prompt === false);
    check('C was skipped because it was already shown this tab',
      c.skips.some((line) => line.indexOf('shown-this-tab') !== -1));

    const reloaded = boot(store);
    const again = await openEmail(reloaded, {
      email: 'd@delta.test', messageId: 'ddd444', auth: trusted, ai: 'Ok',
    });
    check('fresh tab shows the prompt again', again.prompt === true);

    const unseen = boot(eligibleStore());
    const onlyBad = await openEmail(unseen, {
      email: 'b@beta.test', messageId: 'bbb222', auth: caution, ai: 'Caution',
    });
    check('a warning before any showing shows nothing', onlyBad.prompt === false);
    const afterUnseen = await openEmail(unseen, {
      email: 'a@alpha.test', messageId: 'aaa111', auth: trusted, ai: 'Ok',
    });
    check('Trusted+OK shows when this tab has not shown the prompt yet', afterUnseen.prompt === true);
  }

  console.log('envelope matches no sender: AI is skipped (unavailable), the banner settles');
  {
    // The strip's sender leaves the DOM while getSenderInfo is in flight, so
    // extractEmailData(envelope) finds no .gD[email] and returns null. The AI
    // must not analyze another message: no gsi-analyze-email is sent, the AI
    // line is hidden, and the review prompt is skipped (sender-unmatched).
    const session = boot(eligibleStore());
    const { window, scripted, skips } = session;
    scripted.auth = { rawHeaderBlock: PASS_AR };
    scripted.ai = 'Ok';
    const runtime = window.chrome.runtime;
    const realSend = runtime.sendMessage;
    runtime.sendMessage = (msg, cb) => {
      if (msg && msg.action === 'getSenderInfo') {
        for (const g of window.document.querySelectorAll('.gD[email]')) g.remove();
      }
      return realSend(msg, cb);
    };
    const doc = window.document;
    doc.body.textContent = '';
    const subject = doc.createElement('div');
    subject.className = 'hP';
    subject.textContent = 'Subject';
    const msgEl = doc.createElement('div');
    msgEl.setAttribute('data-legacy-message-id', 'eee555');
    const sender = doc.createElement('span');
    sender.className = 'gD';
    sender.setAttribute('email', 'gone@epsilon.test');
    msgEl.appendChild(sender);
    doc.body.append(subject, msgEl);

    const banner = await waitFor(() => {
      const b = doc.getElementById('gsi-banner');
      if (!b) return false;
      const pill = b.querySelector('.gsi-pill-verdict');
      const aiLine = b.querySelector('.gsi-ai-line');
      if (!pill || pill.textContent === 'Checking') return false;
      if (!aiLine || aiLine.style.display !== 'none') return false;
      return b;
    }, 4000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    check('no-sender: banner settles with the AI line hidden', !!banner);
    check('no-sender: no gsi-analyze-email request was sent', scripted.analyzed.length === 0);
    const pill = banner && banner.querySelector('.gsi-pill-verdict');
    check('no-sender: verdict pill settled', !!pill && pill.textContent !== 'Checking');
    const sparkle = banner && banner.querySelector('.gsi-gemini-icon');
    check('no-sender: Gemini sparkle hidden', !sparkle || sparkle.style.display === 'none');
    // Eligible store + Trusted auth, but the sender was never matched to a
    // message (#81 review): the AI was skipped for that reason, not because
    // it is unavailable, so the rating prompt must not show.
    check('no-sender: review prompt does not show when the sender is unmatched',
      !!banner && !banner.querySelector('.gsi-review-prompt'));
    check('no-sender: skip logged as sender-unmatched',
      skips.includes('[GSI review] sender-unmatched'));
  }

  console.log('own latest reply confirmed: banner switches once, no refetch loop; expanding another message rebuilds');
  {
    const session = boot(eligibleStore()); // account me@mine.test (ACCOUNT_TITLE)
    const { window, scripted } = session;
    const doc = window.document;
    scripted.ai = 'Ok';
    // External message: inbound (Authentication-Results). Your reply: no
    // Authentication-Results and no Delivered-To, so isSentByMeHeaders confirms it.
    scripted.authById = {
      ext001: { rawHeaderBlock: 'From: Ann <ann@alpha.test>\nDelivered-To: me@mine.test\n' + PASS_AR },
      own002: { rawHeaderBlock: 'From: Me <me@mine.test>\nTo: ann@alpha.test\nDate: Mon, 28 Dec 2026 13:00:00 +0000' },
      ext003: { rawHeaderBlock: 'From: Cy <cy@gamma.test>\nDelivered-To: me@mine.test\n' + PASS_AR },
    };
    scripted.auth = scripted.authById.ext001;
    const fetches = {};
    window.addEventListener('message', (event) => {
      const d = event.data || {};
      if (d.type === 'gsi-fetch-headers') fetches[d.messageId] = (fetches[d.messageId] || 0) + 1;
    });
    let bannersInserted = 0;
    new window.MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n.id === 'gsi-banner') bannersInserted++;
    }).observe(doc.body, { childList: true, subtree: true });

    const msg = (id, email, name) => {
      const el = doc.createElement('div');
      el.setAttribute('data-legacy-message-id', id);
      const g = doc.createElement('span');
      g.className = 'gD';
      g.setAttribute('email', email);
      g.textContent = name;
      el.appendChild(g);
      return el;
    };
    doc.body.textContent = '';
    const subject = doc.createElement('h2');
    subject.className = 'hP';
    subject.setAttribute('data-legacy-thread-id', 'ext001');
    subject.textContent = 'Thread subject';
    doc.body.append(subject, msg('ext001', 'ann@alpha.test', 'Ann'), msg('own002', 'me@mine.test', 'Me'));

    const domainText = () => {
      const b = doc.getElementById('gsi-banner');
      const d = b && b.querySelector('.gsi-strip-domain');
      return d ? d.textContent : '';
    };
    const switched = await waitFor(() => /alpha\.test/.test(domainText()), 4000);
    check('own reply confirmed: banner switches to the external sender', !!switched, domainText());
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const afterSettle = { ...fetches };
    const bannersAfterSettle = bannersInserted;
    check('own reply confirmed: each message id fetched at most twice (no confirm/rebuild/refetch loop)',
      Object.values(afterSettle).every((n) => n <= 2), afterSettle);
    check('own reply confirmed: banner rebuilt a bounded number of times (<= 2)', bannersAfterSettle <= 2, bannersAfterSettle);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    check('own reply confirmed: no further fetches once settled', JSON.stringify(fetches) === JSON.stringify(afterSettle), fetches);
    check('own reply confirmed: no further rebuilds once settled', bannersInserted === bannersAfterSettle, bannersInserted);

    // Expanding a newer message from another sender changes the banner key.
    doc.body.appendChild(msg('ext003', 'cy@gamma.test', 'Cy'));
    const moved = await waitFor(() => /gamma\.test/.test(domainText()), 4000);
    check('expanding another sender\'s message rebuilds the banner for it', !!moved, domainText());
    check('that rebuild added exactly one banner', bannersInserted === bannersAfterSettle + 1, bannersInserted - bannersAfterSettle);
  }

  console.log('HTML path: spoofed pass values on authData are ignored by the banner');
  {
    const session = boot(eligibleStore());
    const failAr = 'Authentication-Results: mx.google.com; spf=fail smtp.mailfrom=a@evil.test; '
      + 'dkim=fail header.i=@evil.test; dmarc=fail header.from=evil.test';
    const spoofed = await openEmail(session, {
      email: 'a@evil.test', messageId: 'fff666', ai: 'Ok',
      auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass', rawHeaderBlock: 'From: a@evil.test\n' + failAr },
    });
    const verdict = spoofed.banner && spoofed.banner.querySelector('.gsi-pill-verdict');
    check('verdict pill is not Trusted', !!verdict && !verdict.classList.contains('gsi-pill-trusted'));
    check('verdict pill is Dangerous', !!verdict && verdict.classList.contains('gsi-pill-dangerous'));
    const failPills = spoofed.banner ? spoofed.banner.querySelectorAll('.gsi-pill-fail').length : 0;
    check('SPF, DKIM and DMARC pills show fail', failPills >= 3);
    check('no review prompt on the spoofed email', spoofed.prompt === false);
  }

  console.log('review prompt waits for the people pass (AI unavailable, late flagged row)');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const replyMsg = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    const session = boot(eligibleStore());
    session.scripted.aiUnavailable = true;
    session.scripted.holdDomainChecks = true;
    const r = await openThread(session, {
      messages: [opener, replyMsg], to: [{ name: 'Me', email: 'me@mine.test' }],
      cc: [{ name: 'Ghost', email: 'ghost@nomail.test' }], noMail: ['nomail.test'], ai: 'Ok',
      expectRows: false, settleMs: 800,
    });
    const banner = r.banner;
    check('late row: MX lookup is held open', session.scripted.heldDomainChecks.length > 0);
    check('late row: no review prompt while the people pass is pending',
      !!banner && !banner.querySelector('.gsi-review-prompt'));
    check('late row: skip reason people-pending was logged', session.skips.some((l) => l.indexOf('people-pending') !== -1), session.skips);
    for (const deliver of session.scripted.heldDomainChecks.splice(0)) deliver();
    await waitFor(() => banner && banner.querySelector('.gsi-people-row[data-state="flagged"]'), 2000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    check('late row: the flagged row arrives', !!banner && !!banner.querySelector('.gsi-people-row[data-state="flagged"]'));
    check('late row: the tab\'s one ask was not used up (no prompt shown)', !!banner && !banner.querySelector('.gsi-review-prompt'));
  }

  console.log('people pass error after rows came only from the cache');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const replyMsg = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    const to = [{ name: 'Me', email: 'me@mine.test' }];
    const GROUP = 'const orgs = groupByOrg(participants, userEmail);';
    const throwing = contentSource.replace(GROUP,
      "if (typeof window.__gsiTestThrow === 'function' && window.__gsiTestThrow()) throw new Error('injected pipeline failure');\n      " + GROUP);
    const session = boot(eligibleStore(), { source: throwing });
    let throwNow = false;
    session.window.__gsiTestThrow = () => throwNow;
    const warm = await openThread(session, { messages: [opener, replyMsg], to, ai: 'Ok' });
    const warmRows = warm.rowStates.length;
    throwNow = true;
    const cachedOpen = await openThread(session, { messages: [opener, replyMsg], to, ai: 'Ok', expectRows: false, expectPipelineError: true, settleMs: 1500 });
    await waitFor(() => session.pipelineErrors.some((l) => /injected pipeline failure/.test(l)), 2000);
    const chip = cachedOpen.banner && cachedOpen.banner.querySelector('.gsi-people-chip');
    check('cached-only error: the error is logged', session.pipelineErrors.some((l) => /injected pipeline failure/.test(l)), session.pipelineErrors);
    check('cached-only error: cached rows stay visible',
      warmRows > 0 && !!cachedOpen.banner && cachedOpen.banner.querySelectorAll('.gsi-people-row').length === warmRows);
    check('cached-only error: the chip stays shown', !!chip && chip.style.display !== 'none');
    check('cached-only error: no INTRO line from cached rows',
      !!cachedOpen.banner && !cachedOpen.banner.querySelector('.gsi-ai-line .gsi-intro-tag'));
  }

  console.log('AI request still goes out when the header fetch fails or there is no message id');
  for (const variant of ['headers-error', 'no-message-id']) {
    const session = boot(eligibleStore());
    if (variant === 'headers-error') session.scripted.headersError = 'HTTP 500';
    const before = session.scripted.analyzed.length;
    const res = await openEmail(session, {
      email: 'h@hdr.test', messageId: 'hhh888', ai: 'Ok', auth: null, noMessageId: variant === 'no-message-id',
    });
    const sent = session.scripted.analyzed[session.scripted.analyzed.length - 1];
    check(variant + ': the AI request is still sent', session.scripted.analyzed.length > before && !!sent);
    check(variant + ': no recipientStatus or replyToMismatch in the AI request',
      !!sent && sent.recipientStatus === undefined && sent.replyToMismatch === undefined, sent);
    const lineText = res.banner && res.banner.querySelector('.gsi-ai-line-text');
    check(variant + ': the AI line settles', !!lineText && lineText.textContent !== '' && !/Analyz|Retrying/.test(lineText.textContent),
      lineText && lineText.textContent);
  }

  console.log('HTML path: Debug says auth is unknown when Authentication-Results is missing');
  {
    const session = boot(eligibleStore());
    const spfLine = 'Received-SPF: pass (google.com: domain of a@noar.test designates 1.2.3.4 as permitted sender)';
    const noAr = await openEmail(session, {
      email: 'a@noar.test', messageId: 'ggg777', ai: 'Ok',
      auth: { rawHeaderBlock: spfLine + '\nFrom: a@noar.test', rawHeaderLines: { 'Received-SPF': [spfLine] } },
    });
    const debug = await waitFor(() => {
      const el = noAr.banner && noAr.banner.querySelector('.gsi-debug-section');
      return el && el.textContent.indexOf('Received-SPF: pass') !== -1 ? el : null;
    }, 4000);
    check('Debug lists the extracted Received-SPF line', !!debug);
    check('Debug says Authentication-Results was not found',
      !!debug && debug.textContent.indexOf('Authentication-Results: not found in raw header block') !== -1);
  }

  console.log('Debug Reply-To block follows the listForwarded gate (#86 review)');
  {
    const debugOf = async (res) => waitFor(() => {
      const el = res.banner && res.banner.querySelector('.gsi-debug-section');
      return el && el.textContent.indexOf('--- Reply-To ---') !== -1 ? el.textContent : null;
    }, 4000);
    const forged = await openEmail(boot(eligibleStore()), {
      email: 'ceo@attacker.example', messageId: 'dbg001', ai: 'Ok',
      auth: { rawHeaderBlock: PASS_AR + '\nFrom: ceo@attacker.example\nReply-To: pay@bank.example', originalSender: 'ceo@bank.example', replyTo: 'pay@bank.example' },
    });
    const fText = await debugOf(forged);
    check('forged: Debug reports the Reply-To mismatch on the claimed domain',
      !!fText && /Mismatch: YES — replies go to bank\.example instead of attacker\.example/.test(fText), fText);
    check('forged: Debug says the message is not list-forwarded', !!fText && /List-forwarded: no/.test(fText), fText);
    const genuine = await openEmail(boot(eligibleStore()), {
      email: 'team@googlegroups.com', messageId: 'dbg002', ai: 'Ok',
      auth: {
        rawHeaderBlock: PASS_AR + '\nX-Original-Authentication-Results: mx.google.com; dmarc=pass (p=NONE) header.from=orig.example\nFrom: team@googlegroups.com',
        originalSender: 'alice@orig.example', replyTo: 'alice@orig.example', googleGroup: true,
      },
    });
    const gText = await debugOf(genuine);
    check('genuine: Debug says the message is list-forwarded', !!gText && /List-forwarded: yes/.test(gText), gText);
    check('genuine: Debug reports no Reply-To mismatch', !!gText && /Mismatch: no/.test(gText), gText);
  }

  console.log('warning on the visible prompt leaves the tab consumed');
  {
    const store = eligibleStore();
    const session = boot(store);
    const trusted = { rawHeaderBlock: PASS_AR };
    const shown = await openEmail(session, {
      email: 'a@alpha.test', messageId: 'aaa111', auth: trusted, ai: 'Ok',
    });
    check('prompt is up before the warning', shown.prompt === true);
    const snoozeBefore = store.gsi_review_snoozed_at;
    const dismissBefore = store.gsi_review_dismiss_count;

    session.scripted.ai = 'Caution';
    const refresh = shown.banner.querySelector('.gsi-ai-refresh-btn');
    check('AI refresh control is present', !!refresh);
    const skipsBefore = session.skips.length;
    refresh.click();

    const removed = await waitFor(() => {
      const banner = session.window.document.getElementById('gsi-banner');
      if (!banner) return false;
      if (banner.querySelector('.gsi-review-prompt')) return false;
      const logged = session.skips.slice(skipsBefore).some((line) => line.indexOf('warning') !== -1);
      return logged ? true : false;
    }, 4000);
    check('warning removes the prompt', removed === true);
    check('warning writes no snooze or dismiss count',
      store.gsi_review_snoozed_at === snoozeBefore && store.gsi_review_dismiss_count === dismissBefore);

    const next = await openEmail(session, {
      email: 'e@epsilon.test', messageId: 'eee555', auth: trusted, ai: 'Ok',
    });
    check('next Trusted+OK stays hidden after the warning removed the prompt', next.prompt === false);
    check('that next email is skipped as already shown this tab',
      next.skips.some((line) => line.indexOf('shown-this-tab') !== -1));
  }

  console.log('DELAYED (timestamp anomaly) pill wiring');
  {
    // Eligible except no warning yet (first use 40 days ago still allows the prompt)
    const store = eligibleStore();
    delete store.gsi_warned_at;
    const session = boot(store);
    const block = (sent, received) => 'Received: by mx.google.com with SMTP id q;\n        ' + received
      + '\nDate: ' + sent + '\nFrom: a@alpha.test';
    const delayedAuth = {
      rawHeaderBlock: block('Mon, 21 Dec 2026 10:00:00 +0000', 'Wed, 23 Dec 2026 12:00:00 +0000') + '\n' + PASS_AR,
    };
    const delayed = await openEmail(session, {
      email: 'a@alpha.test', messageId: 'aaa111', auth: delayedAuth, ai: 'Ok',
    });
    const pill = delayed.banner && Array.from(delayed.banner.querySelectorAll('.gsi-pill-warn'))
      .find((el) => el.textContent.indexOf('DELAYED') === 0);
    check('50h delay shows a visible DELAYED 2d pill', !!pill && pill.textContent === 'DELAYED 2d' && pill.style.display === '');
    check('pill tooltip carries the delay and sent/received times',
      !!pill && pill.title.indexOf('Delivered 50h after its Date header') === 0 && pill.title.indexOf('Received:') !== -1);
    check('verdict stays Trusted (DELAYED is a warning, not an auth result)',
      delayed.banner.querySelector('.gsi-pill-verdict').textContent.indexOf('Trusted') !== -1);
    check('DELAYED email does not show the review prompt', delayed.prompt === false);
    check('DELAYED email is skipped as a warning', delayed.skips.some((line) => line.indexOf('warning') !== -1));
    check('DELAYED email sets gsi_warned_at', store.gsi_warned_at != null);
    check('shared header result is not mutated for concurrent callers', 'rawHeaderBlock' in delayedAuth);
    check('cached auth entry is a copy without the raw header text or raw header lines',
      /const \{ rawHeaderBlock, rawHeaderLines, \.\.\.computed \} = parsed;[\s\S]{0,200}securityCache\.set\(messageId, authResults\)/.test(contentSource)
      && !/delete authResults\.rawHeaderBlock/.test(contentSource));

    // Reopen the same message: the cached entry must still produce the pill,
    // even though the scripted reply no longer contains a delayed header block.
    const reopened = await openEmail(session, {
      email: 'a@alpha.test', messageId: 'aaa111', auth: { rawHeaderBlock: PASS_AR }, ai: 'Ok',
    });
    const cachedPill = reopened.banner && Array.from(reopened.banner.querySelectorAll('.gsi-pill-warn'))
      .find((el) => el.textContent.indexOf('DELAYED') === 0);
    check('reopened message reuses the cached anomaly', !!cachedPill && cachedPill.style.display === '');

    const fresh = boot(eligibleStore());
    const onTime = await openEmail(fresh, {
      email: 'b@beta.test', messageId: 'bbb222', ai: 'Ok',
      auth: { rawHeaderBlock: block('Wed, 23 Dec 2026 11:00:00 +0000', 'Wed, 23 Dec 2026 12:00:00 +0000') + '\n' + PASS_AR },
    });
    const hiddenPill = onTime.banner && Array.from(onTime.banner.querySelectorAll('.gsi-pill-warn'))
      .find((el) => el.textContent.indexOf('DELAYED') === 0);
    check('1h delay keeps the DELAYED pill hidden', !!hiddenPill && hiddenPill.style.display === 'none');
    check('on-time Trusted email still shows the review prompt', onTime.prompt === true);
  }

  console.log('thread participants: failed / unverified-sender / flagged rows block the prompt');
  {
    // The banner sender (first message) always passes and AI says Ok, so only
    // the people rows can block the prompt. No gsi_warned_at yet (first use
    // 40 days ago keeps the store otherwise eligible).
    const noWarnStore = () => {
      const store = eligibleStore();
      delete store.gsi_warned_at;
      return store;
    };
    const FAIL_AR = 'Authentication-Results: mx.google.com; spf=fail; dkim=fail; dmarc=fail';
    const NEUTRAL_AR = 'Authentication-Results: mx.google.com; spf=neutral; dkim=none; dmarc=none';
    const opener = {
      id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha',
      date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR,
    };
    const reply = (ar) => ({
      id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta',
      date: new Date(2026, 11, 28, 11, 40), ar,
    });
    const to = [{ name: 'Me', email: 'me@mine.test' }];
    const cc = [{ name: 'Cat Gamma', email: 'cat@gamma.test' }];

    const cleanStore = noWarnStore();
    const clean = await openThread(boot(cleanStore), {
      messages: [opener, reply(PASS_AR)], to, cc, ai: 'Ok',
    });
    check('clean thread settles with people rows', clean.settled);
    check('clean thread has no failed / unverified-sender / flagged row',
      clean.rowStates.length > 0
      && !clean.rowStates.some((s) => s === 'failed' || s === 'unverified-sender' || s === 'flagged'));
    check('clean thread: the reply org is verified (print-view / raw Date join works)', clean.rowByDomain['beta.test'] === 'verified');
    const cleanChip = clean.banner && clean.banner.querySelector('.gsi-people-chip');
    check('clean thread: chip reads "all checks pass"', !!cleanChip && cleanChip.textContent.indexOf('all checks pass') !== -1);
    const introTag = clean.banner && clean.banner.querySelector('.gsi-ai-line .gsi-intro-tag');
    check('clean thread: INTRO tag takes the AI line (two verified orgs, AI Ok)', !!introTag && introTag.textContent === 'INTRO');
    check('clean thread: INTRO text names the other org',
      !!introTag && /Replies come from 1 other org \(beta\.test\)\. All senders verified\./.test(introTag.parentNode.textContent));
    check('clean thread still shows the review prompt', clean.prompt === true);
    check('clean thread does not set gsi_warned_at', cleanStore.gsi_warned_at == null);

    const cases = [
      { label: 'failed', state: 'failed', messages: [opener, reply(FAIL_AR)], cc },
      { label: 'unverified-sender', state: 'unverified-sender', messages: [opener, reply(NEUTRAL_AR)], cc },
      {
        label: 'flagged', state: 'flagged', messages: [opener, reply(PASS_AR)],
        cc: [{ name: 'Ghost', email: 'ghost@nomail.test' }], noMail: ['nomail.test'],
      },
    ];
    for (const c of cases) {
      const store = noWarnStore();
      const result = await openThread(boot(store), {
        messages: c.messages, to, cc: c.cc, ai: 'Ok', noMail: c.noMail,
      });
      check(c.label + ' thread settles with people rows', result.settled);
      check(c.label + ' thread has a ' + c.state + ' row', result.rowStates.indexOf(c.state) !== -1);
      check(c.label + ' row keeps the banner verdict Trusted (warning comes from people only)',
        !!result.banner && result.banner.querySelector('.gsi-pill-verdict').classList.contains('gsi-pill-trusted'));
      check(c.label + ' row blocks the review prompt', result.prompt === false);
      check(c.label + ' row is logged as a warning skip',
        result.skips.some((line) => line.indexOf('warning') !== -1));
      check(c.label + ' row sets gsi_warned_at', store.gsi_warned_at != null);
    }
  }

  console.log('thread participants: INTRO stays hidden when AI says Caution');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const replyMsg = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    const r = await openThread(boot(eligibleStore()), {
      messages: [opener, replyMsg], to: [{ name: 'Me', email: 'me@mine.test' }], ai: 'Caution',
    });
    check('AI Caution thread settles with people rows', r.settled);
    check('AI Caution keeps the slot: no INTRO tag', !!r.banner && !r.banner.querySelector('.gsi-intro-tag'));
    const verdict = r.banner && r.banner.querySelector('.gsi-ai-line .gsi-ai-verdict');
    check('AI Caution verdict stays in the AI line', !!verdict);
  }

  console.log('thread participants: INTRO with AI unavailable (hidden AI line) follows people updates');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const replyMsg = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    const catMsg = { id: 'c3c3c3', email: 'cat@gamma.test', name: 'Cat Gamma', date: new Date(2026, 11, 28, 13, 15), ar: PASS_AR };
    const to = [{ name: 'Me', email: 'me@mine.test' }];
    const introOf = (banner) => banner && banner.querySelector('.gsi-ai-line .gsi-intro-tag');

    const clean = boot(eligibleStore());
    clean.scripted.aiUnavailable = true;
    const r = await openThread(clean, { messages: [opener, replyMsg], to, ai: 'Ok' });
    check('AI unavailable: clean two-org thread settles', r.settled);
    const tag = introOf(r.banner);
    check('AI unavailable: INTRO tag renders in the (previously hidden) AI line', !!tag && tag.textContent === 'INTRO');
    check('AI unavailable: INTRO text names the other org',
      !!tag && /Replies come from 1 other org \(beta\.test\)\. All senders verified\./.test(tag.parentNode.textContent));
    check('AI unavailable: the AI line is shown for INTRO',
      !!r.banner && r.banner.querySelector('.gsi-ai-line').style.display !== 'none');
    check('AI unavailable: no AI request was sent', clean.scripted.analyzed.length === 0);

    // gamma.test's only message is collapsed: its row is sender-unchecked, so
    // the first pass has no INTRO. Expanding it re-runs the pass (onChecked)
    // and the INTRO line must follow the new rows.
    const later = boot(eligibleStore());
    later.scripted.aiUnavailable = true;
    const first = await openThread(later, {
      messages: [opener, replyMsg, catMsg], to, ai: 'Ok', collapsed: ['c3c3c3'], settleMs: 1500,
    });
    check('AI unavailable: collapsed gamma message leaves its row sender-unchecked', first.rowByDomain['gamma.test'] === 'sender-unchecked', first.rowByDomain);
    check('AI unavailable: no INTRO while a sender is unchecked', !!first.banner && !introOf(first.banner));
    const expanded = later.window.document.createElement('div');
    expanded.setAttribute('data-legacy-message-id', 'c3c3c3');
    later.window.document.body.appendChild(expanded);
    const updated = await waitFor(() => {
      const t = introOf(first.banner);
      return t && /2 other orgs/.test(t.parentNode.textContent) ? t : false;
    }, 3000);
    check('AI unavailable: expanding the message updates INTRO to the new rows',
      !!updated && /Replies come from 2 other orgs \(beta\.test, gamma\.test\)\. All senders verified\./.test(updated.parentNode.textContent),
      updated && updated.parentNode.textContent);
    check('AI unavailable: gamma row is verified after the expand',
      !!first.banner && Array.from(first.banner.querySelectorAll('.gsi-people-row'))
        .some((row) => row.querySelector('.gsi-people-domain').textContent === 'gamma.test' && row.getAttribute('data-state') === 'verified'));
    check('AI unavailable: still exactly one INTRO tag', !!first.banner && first.banner.querySelectorAll('.gsi-intro-tag').length === 1);
    check('AI unavailable: expand pass logged no pipeline error', later.pipelineErrors.length === 0);
  }

  console.log('thread participants: a pipeline error is logged and never leaves the chip loading');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const replyMsg = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    const catMsg = { id: 'c3c3c3', email: 'cat@gamma.test', name: 'Cat Gamma', date: new Date(2026, 11, 28, 13, 15), ar: PASS_AR };
    const to = [{ name: 'Me', email: 'me@mine.test' }];
    const GROUP = 'const orgs = groupByOrg(participants, userEmail);';
    check('content.js recompute calls groupByOrg (injection point)', contentSource.indexOf(GROUP) !== -1);
    const throwing = contentSource.replace(GROUP,
      "if (typeof window.__gsiTestThrow === 'function' && window.__gsiTestThrow()) throw new Error('injected pipeline failure');\n      " + GROUP);
    const unhandled = [];
    const onUnhandled = (reason) => { unhandled.push(String(reason && reason.message || reason)); };
    process.on('unhandledRejection', onUnhandled);

    // First pass throws with no cached rows: the chip must not keep saying
    // "Checking people…".
    const failing = boot(eligibleStore(), { source: throwing });
    failing.window.__gsiTestThrow = () => true;
    const r = await openThread(failing, {
      messages: [opener, replyMsg], to, ai: 'Ok', expectRows: false, expectPipelineError: true, settleMs: 1500,
    });
    const chip = r.banner && r.banner.querySelector('.gsi-people-chip');
    await waitFor(() => chip && chip.style.display === 'none', 2000);
    check('pipeline error: chip is hidden, not stuck on "Checking people…"', !!chip && chip.style.display === 'none',
      chip && chip.textContent);
    check('pipeline error: the error is logged as [GSI people]',
      failing.pipelineErrors.some((line) => /injected pipeline failure/.test(line)), failing.pipelineErrors);
    check('pipeline error: review prompt is unaffected', r.prompt === true);

    // First pass works; the pass run by expanding a message (onChecked) throws.
    const later = boot(eligibleStore(), { source: throwing });
    let throwNow = false;
    later.window.__gsiTestThrow = () => throwNow;
    const first = await openThread(later, {
      messages: [opener, replyMsg, catMsg], to, ai: 'Ok', collapsed: ['c3c3c3'], settleMs: 1500,
    });
    const rowsBefore = first.rowStates.length;
    throwNow = true;
    const expanded = later.window.document.createElement('div');
    expanded.setAttribute('data-legacy-message-id', 'c3c3c3');
    later.window.document.body.appendChild(expanded);
    const logged = await waitFor(() => later.pipelineErrors.some((line) => /injected pipeline failure/.test(line)), 2000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    check('onChecked error: the error is logged as [GSI people]', !!logged, later.pipelineErrors);
    check('onChecked error: no unhandled rejection', unhandled.length === 0, unhandled);
    const laterChip = first.banner && first.banner.querySelector('.gsi-people-chip');
    check('onChecked error: rows from the earlier pass stay visible',
      rowsBefore > 0 && first.banner.querySelectorAll('.gsi-people-row').length === rowsBefore
      && !!laterChip && laterChip.style.display !== 'none');
    process.removeListener('unhandledRejection', onUnhandled);
  }

  console.log('thread participants: navigating away while MX lookups are pending');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const replyMsg = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    const otherA = { id: 'd4d4d4', email: 'dan@delta.test', name: 'Dan Delta', date: new Date(2026, 11, 28, 9, 30), ar: PASS_AR };
    const otherB = { id: 'e5e5e5', email: 'eve@epsilon.test', name: 'Eve Epsilon', date: new Date(2026, 11, 28, 12, 0), ar: PASS_AR };
    const to = [{ name: 'Me', email: 'me@mine.test' }];
    const session = boot(eligibleStore());
    session.scripted.holdDomainChecks = true;
    // Thread A: gamma.test is CC-only, so its MX lookup is held open.
    const a = await openThread(session, {
      messages: [opener, replyMsg], to, cc: [{ name: 'Cat Gamma', email: 'cat@gamma.test' }], ai: 'Ok',
      expectRows: false, settleMs: 800,
    });
    check('race: thread A has a pending MX lookup', session.scripted.heldDomainChecks.length > 0, session.scripted.domainChecks);
    const chipA = a.banner && a.banner.querySelector('.gsi-people-chip');
    check('race: thread A chip is still loading', !!chipA && chipA.classList.contains('gsi-people-chip-loading'));
    // Open thread B (different message ids). Its print view fails, so B
    // writes no rows of its own.
    const b = await openThread(session, {
      messages: [otherA, otherB], to, ai: 'Ok', participantsError: 'HTTP 500', expectRows: false, settleMs: 800,
    });
    check('race: thread A banner is detached', !!a.banner && !a.banner.isConnected);
    // Release thread A's MX lookup now that thread B is open.
    for (const deliver of session.scripted.heldDomainChecks.splice(0)) deliver();
    await new Promise((resolve) => setTimeout(resolve, 200));
    check('race: detached thread A chip was not updated', !!chipA && chipA.classList.contains('gsi-people-chip-loading')
      && chipA.parentNode && chipA.parentNode.querySelectorAll('.gsi-people-row').length === 0);
    const bRows = b.banner ? Array.from(b.banner.querySelectorAll('.gsi-people-domain')).map((d) => d.textContent) : [];
    check('race: thread B banner shows no rows from thread A', bRows.length === 0, bRows);
    // Reopen thread B (print view still failing): only cached rows could show.
    const again = await openThread(session, {
      messages: [otherA, otherB], to, ai: 'Ok', participantsError: 'HTTP 500', expectRows: false, settleMs: 800,
    });
    const againDomains = again.banner ? Array.from(again.banner.querySelectorAll('.gsi-people-domain')).map((d) => d.textContent) : [];
    check('race: thread A rows were not cached under thread B',
      !againDomains.some((d) => d === 'alpha.test' || d === 'beta.test' || d === 'gamma.test'), againDomains);
  }

  console.log('thread participants: print-view failure paths');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const replyMsg = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    const to = [{ name: 'Me', email: 'me@mine.test' }];
    const chipOf = (r) => r.banner && r.banner.querySelector('.gsi-people-chip');

    const errored = await openThread(boot(eligibleStore()), {
      messages: [opener, replyMsg], to, ai: 'Ok', participantsError: 'HTTP 500', expectRows: false,
    });
    await waitFor(() => chipOf(errored) && chipOf(errored).style.display === 'none', 2000);
    check('print-view error: chip is hidden', !!chipOf(errored) && chipOf(errored).style.display === 'none');
    check('print-view error: no people rows (re-queried after the chip settles)',
      !!errored.banner && errored.banner.querySelectorAll('.gsi-people-row').length === 0);
    check('print-view error: review prompt is unaffected', errored.prompt === true);

    const noPerm = await openThread(boot(eligibleStore()), {
      messages: [opener, replyMsg], to, ai: 'Ok', noPermId: true, expectRows: false,
    });
    check('no data-thread-perm-id: chip is hidden', !!chipOf(noPerm) && chipOf(noPerm).style.display === 'none');
    check('no data-thread-perm-id: review prompt is unaffected', noPerm.prompt === true);

    // Warm the thread cache, then reopen while the print view fails.
    const session = boot(eligibleStore());
    const warm = await openThread(session, { messages: [opener, replyMsg], to, ai: 'Ok' });
    check('warm open renders rows', warm.settled && warm.rowStates.length > 0);
    const cachedOpen = await openThread(session, {
      messages: [opener, replyMsg], to, ai: 'Ok', participantsError: 'timeout',
    });
    check('cached rows stay visible when the fresh print-view fetch fails',
      cachedOpen.settled && cachedOpen.rowStates.length === warm.rowStates.length
      && !!chipOf(cachedOpen) && chipOf(cachedOpen).style.display !== 'none');
  }

  console.log('thread participants: print-view dates with U+202F / nbsp still join');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const replyMsg = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    // Newer Gmail/ICU output: narrow no-break space before AM/PM, nbsp elsewhere, relative suffix.
    const unicodeDate = (d) => printViewDate(d).replace(' AM', ' AM').replace(' PM', ' PM')
      .replace(' at ', ' at ') + ' (2 days ago)';
    const r = await openThread(boot(eligibleStore()), {
      messages: [opener, replyMsg], to: [{ name: 'Me', email: 'me@mine.test' }], ai: 'Ok', pvDate: unicodeDate,
    });
    check('U+202F print-view dates: thread settles', r.settled);
    check('U+202F print-view dates: reply org is verified', r.rowByDomain['beta.test'] === 'verified', r.rowByDomain);
  }

  console.log('thread participants: MX lookups are capped per thread');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const manyCc = [];
    for (let i = 0; i < 30; i++) manyCc.push({ name: 'Cc ' + i, email: 'x@cc' + i + '-org.test' });
    const session = boot(eligibleStore());
    const allNoMail = manyCc.map((c) => c.email.split('@')[1]);
    const r = await openThread(session, { messages: [opener], to: [{ name: 'Me', email: 'me@mine.test' }], cc: manyCc, ai: 'Ok', noMail: allNoMail });
    check('30 CC domains: thread settles', r.settled);
    const looked = session.scripted.domainChecks;
    check('exactly 20 CC-only domains are sent to the MX lookup', looked.length === 20, looked.length);
    check('no domain is looked up twice', new Set(looked).size === looked.length);
    const flaggedN = r.rowStates.filter((s) => s === 'flagged').length;
    const domainOnlyN = r.rowStates.filter((s) => s === 'domain-only').length;
    check('every looked-up no-MX domain is flagged (20 rows)', flaggedN === 20, r.rowStates);
    check('the 10 domains past the cap stay unflagged (acceptsMail unknown)', domainOnlyN === 10, r.rowStates);
  }

  console.log('thread participants: checkDomain transport failures map to unknown, never flagged');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const replyMsg = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    for (const mode of ['undefined', 'error', 'null', 'string', 'lastError', 'throw']) {
      const session = boot(eligibleStore());
      session.scripted.checkDomainMode = mode;
      // noMail would flag gamma.test if a failure were read as "no MX".
      const r = await openThread(session, {
        messages: [opener, replyMsg], to: [{ name: 'Me', email: 'me@mine.test' }],
        cc: [{ name: 'Cat Gamma', email: 'cat@gamma.test' }], noMail: ['gamma.test'], ai: 'Ok',
      });
      check('checkDomain ' + mode + ': thread settles', r.settled);
      check('checkDomain ' + mode + ': lookup was attempted', session.scripted.domainChecks.indexOf('gamma.test') !== -1);
      check('checkDomain ' + mode + ': CC-only org is domain-only, not flagged', r.rowByDomain['gamma.test'] === 'domain-only', r.rowByDomain);
      check('checkDomain ' + mode + ': review prompt is not blocked', r.prompt === true);
    }
  }

  console.log('thread participants: print-view fetch that never replies times out');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const replyMsg = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    const TIMEOUT_RE = /const THREAD_FETCH_TIMEOUT_MS = \d+;/;
    check('content.js names the print-view timeout THREAD_FETCH_TIMEOUT_MS', TIMEOUT_RE.test(contentSource));
    const fast = contentSource.replace(TIMEOUT_RE, 'const THREAD_FETCH_TIMEOUT_MS = 150;');
    const session = boot(eligibleStore(), { source: fast });
    const r = await openThread(session, {
      messages: [opener, replyMsg], to: [{ name: 'Me', email: 'me@mine.test' }], ai: 'Ok',
      participantsNoReply: true, expectRows: false,
    });
    const chip = r.banner && r.banner.querySelector('.gsi-people-chip');
    await waitFor(() => chip && chip.style.display === 'none', 2000);
    check('no reply: chip is hidden after the timeout', !!chip && chip.style.display === 'none');
    check('no reply: no people rows', !!r.banner && r.banner.querySelectorAll('.gsi-people-row').length === 0);
    // peopleSettled resolved, so the AI request was not held back.
    const sent = await waitFor(() => session.scripted.analyzed.length > 0, 2000);
    check('no reply: the AI request is still sent', !!sent);
    check('no reply: AI request carries no thread context', !!sent && !session.scripted.analyzed[0].thread);
    check('no reply: review prompt is unaffected', r.prompt === true);
  }

  console.log('AI thread-context wait: cap fires while the people pass hangs');
  {
    // Review round 1: peopleSettled never resolves within the wait (print-view
    // timeout left at 10s, page never answers). The AI request must still go
    // out once PEOPLE_CONTEXT_WAIT_MS passes, with no thread field.
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const replyMsg = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    const WAIT_RE = /const PEOPLE_CONTEXT_WAIT_MS = [^;]+;/;
    check('content.js names the AI wait cap PEOPLE_CONTEXT_WAIT_MS', WAIT_RE.test(contentSource));
    const shortWait = contentSource.replace(WAIT_RE, 'const PEOPLE_CONTEXT_WAIT_MS = 150;');
    const session = boot(eligibleStore(), { source: shortWait });
    const started = Date.now();
    await openThread(session, {
      messages: [opener, replyMsg], to: [{ name: 'Me', email: 'me@mine.test' }], ai: 'Ok',
      participantsNoReply: true, expectRows: false,
    });
    const sent = await waitFor(() => session.scripted.analyzed.length > 0, 3000);
    check('wait cap: AI request is sent while the people pass is still pending', !!sent && Date.now() - started < 9000);
    check('wait cap: AI request carries no thread context', !!sent && !session.scripted.analyzed[0].thread);
  }

  console.log('AI thread-context wait: banner removed during the wait sends nothing');
  {
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const WAIT_RE = /const PEOPLE_CONTEXT_WAIT_MS = [^;]+;/;
    const midWait = contentSource.replace(WAIT_RE, 'const PEOPLE_CONTEXT_WAIT_MS = 800;');
    const session = boot(eligibleStore(), { source: midWait });
    const { window, scripted } = session;
    scripted.ai = 'Ok';
    scripted.participantsNoReply = true;
    scripted.authById = {
      [opener.id]: {
        rawHeaderBlock: 'From: ' + opener.name + ' <' + opener.email + '>\nDate: ' + opener.date.toUTCString() + '\n' + opener.ar,
        fromHeader: opener.name + ' <' + opener.email + '>',
        deliveredTo: '',
      },
    };
    scripted.auth = scripted.authById[opener.id];
    const doc = window.document;
    doc.body.textContent = '';
    const subject = doc.createElement('h2');
    subject.className = 'hP';
    subject.setAttribute('data-thread-perm-id', 'thread-f:' + opener.id);
    subject.textContent = 'Thread subject';
    const sender = doc.createElement('span');
    sender.className = 'gD';
    sender.setAttribute('email', opener.email);
    const msg = doc.createElement('div');
    msg.setAttribute('data-legacy-message-id', opener.id);
    // A non-empty body, so the empty-body retry (its own isConnected guard)
    // is skipped and only the thread-context wait can stop the request.
    const body = doc.createElement('div');
    body.className = 'ii';
    const bodyText = doc.createElement('div');
    bodyText.className = 'a3s';
    bodyText.textContent = 'Hello, here is the agenda for tomorrow.';
    // jsdom has no innerText; extractEmailData reads it.
    Object.defineProperty(bodyText, 'innerText', { get() { return this.textContent; } });
    body.appendChild(bodyText);
    msg.append(sender, body);
    doc.body.append(subject, msg);
    const analyzing = await waitFor(() => {
      const t = doc.querySelector('#gsi-banner .gsi-ai-line-text');
      return t && /Analyz/.test(t.textContent) ? t : false;
    }, 3000);
    check('disconnect: AI line is waiting (Analyzing) before navigation', !!analyzing);
    doc.body.textContent = ''; // user navigates away: banner leaves the DOM
    await new Promise((resolve) => setTimeout(resolve, 1300));
    check('disconnect: no gsi-analyze-email is posted after the banner is gone', scripted.analyzed.length === 0);
  }

  // Records every extractEmailData(envelopeEmail, linkSenderEmail) call in
  // window.__extractCalls, so flow tests check what the AI flow passes.
  const EXTRACT_SIG = 'function extractEmailData(envelopeEmail, linkSenderEmail) {';
  if (contentSource.indexOf(EXTRACT_SIG) === -1) throw new Error('extractEmailData signature not found');
  const spySource = contentSource.replace(EXTRACT_SIG, EXTRACT_SIG + '\n    (window.__extractCalls = window.__extractCalls || []).push([envelopeEmail, linkSenderEmail]);');

  function mountMessage(doc, { id, email, bodyEl }) {
    doc.body.textContent = '';
    const subject = doc.createElement('div');
    subject.className = 'hP';
    subject.textContent = 'Subject';
    const msg = doc.createElement('div');
    msg.setAttribute('data-legacy-message-id', id);
    const sender = doc.createElement('span');
    sender.className = 'gD';
    sender.setAttribute('email', email);
    msg.append(sender, bodyEl);
    doc.body.append(subject, msg);
  }

  console.log('mailing list: X-Original-Sender is passed to every AI extraction and scored (#84 review)');
  {
    const session = boot(eligibleStore(), { source: spySource });
    const { window, scripted } = session;
    scripted.auth = { rawHeaderBlock: PASS_AR + '\nX-Original-Authentication-Results: mx.google.com; dmarc=pass (p=NONE) header.from=x0.example', originalSender: 'orig@x0.example', googleGroup: true };
    scripted.ai = 'Ok';
    const doc = window.document;
    const body = doc.createElement('div');
    body.className = 'a3s';
    body.textContent = 'Withheld at first';
    let shown = false;
    // Not rendered on the first extraction, so the 500 ms retry runs too.
    body.checkVisibility = () => shown;
    Object.defineProperty(body, 'innerText', { get() { return this.textContent; } });
    mountMessage(doc, { id: 'ccc888', email: 'list@googlegroups.com', bodyEl: body });
    await waitFor(() => (window.__extractCalls || []).length >= 1, 4000);
    shown = true;
    const sent = await waitFor(() => scripted.analyzed[0] || false, 4000);
    const calls = window.__extractCalls || [];
    check('mailing list: the AI request is sent', !!sent);
    check('mailing list: the first extraction and the 500 ms retry both ran', calls.length === 2);
    check('mailing list: every extraction gets the envelope and the X-Original-Sender',
      calls.length > 0 && calls.every(([env, linkSender]) => env === 'list@googlegroups.com' && linkSender === 'orig@x0.example'));
    check('mailing list: emailData.senderEmail is the X-Original-Sender', !!sent && sent.senderEmail === 'orig@x0.example');
    check('mailing list: envelopeEmail is the group address', !!sent && sent.envelopeEmail === 'list@googlegroups.com');
    check('mailing list: scoredOriginalSender is true', !!sent && sent.scoredOriginalSender === true);
    check('mailing list: claimedOriginalSender is the X-Original-Sender', !!sent && sent.claimedOriginalSender === 'orig@x0.example');
  }

  console.log('forged X-Original-Sender with no list evidence: the envelope is scored (#85)');
  {
    const session = boot(eligibleStore(), { source: spySource });
    const { window, scripted } = session;
    scripted.auth = { rawHeaderBlock: PASS_AR, originalSender: 'ceo@bank.example' };
    scripted.ai = 'Ok';
    const doc = window.document;
    const body = doc.createElement('div');
    body.className = 'a3s';
    body.textContent = 'Please wire the funds today.';
    Object.defineProperty(body, 'innerText', { get() { return this.textContent; } });
    mountMessage(doc, { id: 'fff777', email: 'ceo@attacker.example', bodyEl: body });
    const sent = await waitFor(() => scripted.analyzed[0] || false, 4000);
    const calls = window.__extractCalls || [];
    check('forged: the AI request is sent', !!sent);
    check('forged: extraction ranks links against the envelope',
      calls.length > 0 && calls.every(([env, linkSender]) => env === 'ceo@attacker.example' && linkSender === 'ceo@attacker.example'));
    check('forged: emailData.senderEmail is the envelope', !!sent && sent.senderEmail === 'ceo@attacker.example');
    check('forged: envelopeEmail is sent', !!sent && sent.envelopeEmail === 'ceo@attacker.example');
    check('forged: the claim is sent separately', !!sent && sent.claimedOriginalSender === 'ceo@bank.example');
    check('forged: scoredOriginalSender is not set', !!sent && !('scoredOriginalSender' in sent));
  }

  console.log('banner removed while recipient checks are pending: no extraction, no AI request (#84 review)');
  {
    const session = boot(eligibleStore(), { source: spySource });
    const { window, scripted } = session;
    scripted.auth = { rawHeaderBlock: PASS_AR, originalSender: 'orig@x0.example' };
    scripted.ai = 'Ok';
    scripted.holdHeaders = true;
    const doc = window.document;
    const body = doc.createElement('div');
    body.className = 'a3s';
    body.textContent = 'Hello, here is the agenda for tomorrow.';
    Object.defineProperty(body, 'innerText', { get() { return this.textContent; } });
    mountMessage(doc, { id: 'ddd999', email: 'pending@checks.example', bodyEl: body });
    // The AI flow shows the Gemini icon right before it awaits recipientChecks.
    const waiting = await waitFor(() => {
      const icon = doc.querySelector('#gsi-banner .gsi-gemini-icon');
      return icon && icon.style.display === '' && scripted.heldHeaders.length > 0 ? icon : false;
    }, 4000);
    check('pending checks: the AI flow is waiting on the held header fetch', !!waiting);
    const aiLine = doc.querySelector('#gsi-banner .gsi-ai-line-text');
    const aiTextBefore = aiLine ? aiLine.textContent : null;
    doc.body.textContent = ''; // user navigates away: banner leaves the DOM
    for (const release of scripted.heldHeaders.splice(0)) release();
    await new Promise((resolve) => setTimeout(resolve, 900));
    check('pending checks: extractEmailData never runs after the banner is gone', (window.__extractCalls || []).length === 0);
    check('pending checks: no gsi-analyze-email is posted', scripted.analyzed.length === 0);
    check('pending checks: the detached AI line is not updated', !!aiLine && aiLine.textContent === aiTextBefore);
  }

  console.log('withheld body (not rendered): re-extracted once, no EMPTY pill, no empty-body signal to the AI');
  {
    const session = boot(eligibleStore());
    const { window, scripted } = session;
    scripted.auth = { rawHeaderBlock: PASS_AR };
    scripted.ai = 'Ok';
    const doc = window.document;
    doc.body.textContent = '';
    const subject = doc.createElement('div');
    subject.className = 'hP';
    subject.textContent = 'Subject';
    const msg = doc.createElement('div');
    msg.setAttribute('data-legacy-message-id', 'bbb777');
    const sender = doc.createElement('span');
    sender.className = 'gD';
    sender.setAttribute('email', 'body@withheld.test');
    const body = doc.createElement('div');
    body.className = 'a3s';
    body.textContent = 'Text that is in the DOM but not rendered';
    let bodyChecks = 0;
    // checkVisibility false: the body is withheld (bodyUnavailable)
    body.checkVisibility = () => { bodyChecks++; return false; };
    msg.append(sender, body);
    doc.body.append(subject, msg);
    const sent = await waitFor(() => scripted.analyzed[0] || false, 4000);
    check('withheld body: the AI request is sent', !!sent);
    check('withheld body: extractEmailData ran again after the 500 ms retry', bodyChecks >= 2);
    check('withheld body: payload marks bodyUnavailable', !!sent && sent.bodyUnavailable === true);
    check('withheld body: payload carries no empty-body signal', !!sent && sent.isEmptyBody === false && sent.bodyText === '');
    const empty = Array.from(doc.querySelectorAll('#gsi-banner .gsi-pill-warn')).find((p) => p.textContent === 'EMPTY');
    check('withheld body: EMPTY pill stays hidden', !!empty && empty.style.display === 'none');
  }

  console.log('thread participants: Gmail display timezone differs from the browser timezone');
  {
    // Print view shows Gmail-account local time, raw Date is the sender's
    // clock. Shift the print view 5h: no minute join is possible, and a
    // sender with two messages cannot fall back to the address-only match.
    const shifted = (d) => printViewDate(new Date(d.getTime() + 5 * 3600000));
    const opener = { id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha', date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR };
    const bob1 = { id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR };
    const bob2 = { id: 'b3b3b3', email: 'bob@beta.test', name: 'Bob Beta', date: new Date(2026, 11, 28, 14, 10), ar: PASS_AR };
    const store = eligibleStore();
    delete store.gsi_warned_at;
    const r = await openThread(boot(store), {
      messages: [opener, bob1, bob2], to: [{ name: 'Me', email: 'me@mine.test' }], ai: 'Ok', pvDate: shifted,
    });
    check('tz shift: thread settles', r.settled);
    check('tz shift: two-message sender is sender-unchecked (not verified, not failed)',
      r.rowByDomain['beta.test'] === 'sender-unchecked', r.rowByDomain);
    const chip = r.banner && r.banner.querySelector('.gsi-people-chip');
    check('tz shift: chip reads "not checked"', !!chip && /not checked/.test(chip.textContent), chip && chip.textContent);
    check('tz shift: no INTRO line (not every sender verified)', !!r.banner && !r.banner.querySelector('.gsi-intro-tag'));
    check('tz shift: unchecked is not a warning, review prompt still shows', r.prompt === true);
    check('tz shift: gsi_warned_at is not set', store.gsi_warned_at == null);
  }

  console.log('thread participants: own identity comes from the Gmail account, not Delivered-To');
  {
    const opener = {
      id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha',
      date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR,
    };
    // A participant's message forges Delivered-To naming their own domain.
    const forged = {
      id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta',
      date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR, deliveredTo: 'bob@beta.test',
    };
    const to = [{ name: 'Me', email: 'me@mine.test' }];
    const cc = [{ name: 'Cat Gamma', email: 'cat@gamma.test' }];

    const session = boot(eligibleStore());
    const r = await openThread(session, { messages: [opener, forged], to, cc, ai: 'Ok' });
    check('identity: thread settles', r.settled);
    check('identity: forged Delivered-To does not make beta.test your org', r.rowByDomain['beta.test'] === 'verified', r.rowByDomain);
    check('identity: the account domain (from the Gmail title) is your org', r.rowByDomain['mine.test'] === 'own', r.rowByDomain);
    check('identity: your own domain is never sent to the MX lookup',
      session.scripted.domainChecks.indexOf('mine.test') === -1, session.scripted.domainChecks);
    check('identity: CC-only foreign domain is still MX-checked',
      session.scripted.domainChecks.indexOf('gamma.test') !== -1, session.scripted.domainChecks);

    const unknown = boot(eligibleStore(), { title: 'Gmail' });
    const u = await openThread(unknown, { messages: [opener, forged], to, cc, ai: 'Ok' });
    check('unknown identity: thread settles', u.settled);
    check('unknown identity: no domain is sent to the MX lookup', unknown.scripted.domainChecks.length === 0, unknown.scripted.domainChecks);
  }

  console.log('AI request carries thread context (verified senders, flagged participants)');
  {
    const opener = {
      id: 'a1a1a1', email: 'ann@alpha.test', name: 'Ann Alpha',
      date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR,
    };
    const replyMsg = {
      id: 'b2b2b2', email: 'bob@beta.test', name: 'Bob Beta',
      date: new Date(2026, 11, 28, 11, 40), ar: PASS_AR,
    };
    const to = [{ name: 'Me', email: 'me@mine.test' }];
    const session = boot(eligibleStore());
    await openThread(session, {
      messages: [opener, replyMsg], to, cc: [{ name: 'Ghost', email: 'ghost@nomail.test' }], ai: 'Ok', noMail: ['nomail.test'],
    });
    const sent = session.scripted.analyzed[session.scripted.analyzed.length - 1] || {};
    const thread = sent.thread || {};
    const verified = (thread.verifiedSenders || []).map((v) => v.domain);
    check('AI request has a thread field', !!sent.thread);
    const openDomain = String(sent.senderEmail || '').split('@').pop();
    const otherDomain = openDomain === 'beta.test' ? 'alpha.test' : 'beta.test';
    check('verifiedSenders never lists the open message\'s own sender domain', verified.indexOf(openDomain) === -1, { openDomain, verified });
    check('verifiedSenders lists the other verified org', verified.indexOf(otherDomain) !== -1, { otherDomain, verified });
    check('verifiedSenders entries carry a sent count',
      (thread.verifiedSenders || []).every((v) => Number.isFinite(v.count) && v.count >= 1));
    const flagged = (thread.flagged || []).find((f) => f.domain === 'nomail.test');
    check('flagged lists the no-MX CC domain with a structured noMail flag', !!flagged && flagged.noMail === true && !('reason' in flagged), flagged);
    check('your own org is neither verified nor flagged',
      verified.indexOf('mine.test') === -1 && !(thread.flagged || []).some((f) => f.domain === 'mine.test'));
  }

  console.log('single-message thread: no verified-senders context');
  {
    const solo = {
      id: 'c3c3c3', email: 'ceo@paypa1-secure.test', name: 'PayPal Security',
      date: new Date(2026, 11, 28, 9, 5), ar: PASS_AR,
    };
    const session = boot(eligibleStore());
    await openThread(session, { messages: [solo], to: [{ name: 'Me', email: 'me@mine.test' }], ai: 'Ok' });
    const sent = session.scripted.analyzed[session.scripted.analyzed.length - 1] || {};
    const verified = ((sent.thread || {}).verifiedSenders || []);
    check('a single DMARC-passing message is never its own verified sender', verified.length === 0, sent.thread);
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
