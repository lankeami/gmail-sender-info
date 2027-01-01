// Gmail Sender Info — Content Script
// Adds hover tooltips on inbox rows and a banner in email view.

(() => {
  'use strict';

  // --- In-memory dedup for concurrent requests ---
  const pendingRequests = new Map(); // email → Promise<info>
  const CAUTION_URL = chrome.runtime.getURL('images/caution.svg');

  // --- Sender extraction ---

  /**
   * Extract sender email from an inbox row (.zA element).
   * Tries multiple selectors that Gmail uses across layouts.
   */
  function getEmailFromRow(row) {
    // Try participant spans with email attribute
    const selectors = [
      '.yW span[email]',
      '[email]',
      '.yX .yW span[email]',
    ];
    for (const sel of selectors) {
      const el = row.querySelector(sel);
      if (el) {
        const email = el.getAttribute('email');
        if (email && email.includes('@')) return email.toLowerCase().trim();
      }
    }
    return null;
  }

  /** An expanded message container: carries a legacy (hex) or data-message-id. */
  const MESSAGE_CONTAINER_SEL = '[data-legacy-message-id], [data-message-id]';

  /** Normalized (lowercased, trimmed) address; '' for null/undefined. */
  function normEmail(v) {
    return String(v || '').toLowerCase().trim();
  }

  /** Normalized `email` attribute of a sender element (.gD[email]); '' when absent. */
  function senderAddr(el) {
    return normEmail(el && el.getAttribute('email'));
  }

  /**
   * Hex id from an element's data-message-id, or null. The only parser of
   * that attribute: "#msg-f:<decimal>" / "#msg-a:r<decimal>" (10+ digits) and
   * a bare decimal are converted to hex; a hex value with a letter (10+
   * chars, e.g. "18c0000000000003") is returned as-is, never read as its
   * digit run. Shared by getMessageId, getThreadMessageIds and
   * getBannerSenderEl so every caller keys a message the same way.
   */
  function messageIdHex(el) {
    const v = el && el.getAttribute('data-message-id');
    if (!v) return null;
    const toHex = (digits) => { try { return BigInt(digits).toString(16); } catch { return null; } };
    if (/msg-[a-z]:/i.test(v)) {
      const m = v.match(/(\d{10,})/);
      return m ? toHex(m[1]) : null;
    }
    if (/^\d{10,}$/.test(v)) return toHex(v);
    return /^[0-9a-f]{10,}$/i.test(v) ? v : null;
  }

  /**
   * The key a message container is stored under in expandedMessageChecks:
   * its data-legacy-message-id, else its messageIdHex(). getThreadMessageIds
   * emits these keys and getBannerSenderEl looks them up, so both must use
   * this one function.
   */
  function messageKey(el) {
    return el.getAttribute('data-legacy-message-id') || messageIdHex(el);
  }

  /**
   * True only when this message's fetched raw headers (expandedMessageChecks)
   * show it was sent by you (isSentByMeHeaders). Missing, failed or inbound
   * results are false.
   */
  function confirmedSentByMe(id) {
    const result = id && expandedMessageChecks.results.get(id);
    return !!result && isSentByMeHeaders(result) === true;
  }

  /**
   * The .gD[email] the banner describes: the sender of the latest expanded
   * message (MESSAGE_CONTAINER_SEL: [data-legacy-message-id] or [data-message-id], last in DOM order), not the first .gD
   * in the DOM, which can sit in a collapsed opener with no message id.
   * A message from your address (getAccountEmail()) is skipped only when
   * confirmedSentByMe() holds for it, so a thread you replied to last
   * describes the latest other sender; an unconfirmed one is described. When
   * every expanded message is yours, the latest one is used. Falls back to
   * the first .gD[email] only when no expanded message has one.
   */
  function getBannerSenderEl() {
    const me = getAccountEmail();
    const expanded = document.querySelectorAll(MESSAGE_CONTAINER_SEL);
    let latestOwn = null;
    for (let i = expanded.length - 1; i >= 0; i--) {
      const el = expanded[i].querySelector('.gD[email]');
      if (!el) continue;
      if (me && senderAddr(el) === me
        && confirmedSentByMe(messageKey(expanded[i]))) {
        if (!latestOwn) latestOwn = el;
        continue;
      }
      return el;
    }
    return latestOwn || document.querySelector('.gD[email]');
  }

  /**
   * The .gD[email] for `email`, matched case-insensitively (Gmail's attribute
   * casing can differ from the lowercased envelope). Prefers the latest match
   * inside a message container, then any match. Null when none matches.
   */
  function findSenderEl(email) {
    const want = normEmail(email);
    if (!want) return null;
    const all = Array.from(document.querySelectorAll('.gD[email]'))
      .filter(el => senderAddr(el) === want);
    for (let i = all.length - 1; i >= 0; i--) {
      if (all[i].closest(MESSAGE_CONTAINER_SEL)) return all[i];
    }
    return all[0] || null;
  }

  /**
   * The sender element for `envelopeEmail`: the banner's own element when it
   * has that address (carries the selected message's identity, so a spoofed
   * own-address message is not swapped for your confirmed reply), else the
   * case-insensitive findSenderEl() match.
   */
  function resolveSenderEl(envelopeEmail) {
    const want = normEmail(envelopeEmail);
    if (!want) return getBannerSenderEl();
    const bannerEl = getBannerSenderEl();
    // Trusted only when it sits in an expanded message container.
    if (bannerEl && bannerEl.closest(MESSAGE_CONTAINER_SEL)
      && senderAddr(bannerEl) === want) return bannerEl;
    return findSenderEl(want);
  }

  /**
   * Extract sender email from the currently open email view.
   */
  function getEmailFromView() {
    const el = getBannerSenderEl();
    if (el) {
      const email = el.getAttribute('email');
      if (email && email.includes('@')) return email.toLowerCase().trim();
    }
    return null;
  }

  // --- Context validity check ---
  // After extension reload/update, the old content script is orphaned.
  // All chrome.runtime calls will throw "Extension context invalidated".
  // Detect this and stop the observer so the stale script goes quiet.

  let contextValid = true;

  function isContextValid() {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  }

  function invalidateContext() {
    contextValid = false;
    hideTooltip();
    showStaleNudge();
  }

  function showStaleNudge() {
    let banner = document.getElementById('gsi-banner');
    if (banner && banner.querySelector('.gsi-stale-nudge')) return;
    if (!banner) {
      const subjectEl = document.querySelector('.hP');
      if (!subjectEl) return;
      banner = document.createElement('div');
      banner.id = 'gsi-banner';
      subjectEl.parentElement.insertBefore(banner, subjectEl);
    }
    banner.classList.add('gsi-stale');
    const nudge = document.createElement('div');
    nudge.classList.add('gsi-stale-nudge');
    nudge.append('⚠️ Extension updated — ');
    const link = document.createElement('a');
    link.href = '#';
    link.classList.add('gsi-stale-nudge-link');
    link.textContent = 'refresh page';
    link.addEventListener('click', (e) => {
      e.preventDefault();
      location.reload();
    });
    nudge.append(link, ' to restore live data');
    const strip = banner.querySelector('.gsi-strip-row');
    if (strip) strip.after(nudge);
    else banner.append(nudge);
  }

  // --- Message passing with dedup ---

  function requestSenderInfo(email) {
    if (!contextValid) return Promise.resolve(null);
    if (pendingRequests.has(email)) return pendingRequests.get(email);

    const promise = new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ action: 'getSenderInfo', email }, (resp) => {
          pendingRequests.delete(email);
          if (chrome.runtime.lastError || !resp || resp.error) {
            // Check if context died during the call
            if (!isContextValid()) invalidateContext();
            resolve(null);
          } else {
            resolve(resp);
          }
        });
      } catch {
        pendingRequests.delete(email);
        invalidateContext();
        resolve(null);
      }
    });

    pendingRequests.set(email, promise);
    return promise;
  }

  // --- Logo source labels ---
  const SOURCE_BIMI = 'bimi';
  const SOURCE_FAVICON = 'favicon';
  const SOURCE_UNKNOWN = 'unknown';

  const SOURCE_LABELS = {
    [SOURCE_BIMI]: 'BIMI verified',
    [SOURCE_FAVICON]: 'favicon',
    [SOURCE_UNKNOWN]: 'unknown',
  };

  // --- Logo image with onerror fallback chain ---

  /**
   * Create an <img> that walks the fallback chain:
   * BIMI logo → root domain favicon → caution SVG
   *
   * Skips subdomain favicons — Google's favicon service returns a generic
   * gray globe for missing favicons (no error), so onerror never fires.
   * Root domain is almost always the correct favicon anyway.
   *
   * Calls onSourceResolved(sourceKey) once the image loads, so the
   * caller can update the badge with the correct color/label.
   */
  function createLogoImg(info, onSourceResolved) {
    const img = document.createElement('img');
    img.classList.add('gsi-logo');
    img.width = 20;
    img.height = 20;
    img.alt = info.rootDomain;

    // Build fallback chain as [{url, source}, ...]
    const chain = [];
    if (info.logoUrl) chain.push({ url: info.logoUrl, source: SOURCE_BIMI });

    // Skip Google favicon if background detected it's the generic gray globe
    if (info.faviconRootUrl && !info.faviconRootIsGlobe) {
      chain.push({ url: info.faviconRootUrl, source: SOURCE_FAVICON });
    }
    if (info.faviconDirectUrl) chain.push({ url: info.faviconDirectUrl, source: SOURCE_FAVICON });
    chain.push({ url: CAUTION_URL, source: SOURCE_UNKNOWN });

    let idx = 0;
    img.onload = () => {
      if (onSourceResolved) onSourceResolved(chain[idx].source);
    };
    img.onerror = () => {
      idx++;
      if (idx < chain.length) {
        img.src = chain[idx].url;
      }
    };
    img.src = chain[0].url;
    return img;
  }

  /**
   * Apply the correct class and label to a badge element based on resolved source.
   */
  function updateBadge(badge, sourceKey) {
    if (sourceKey === SOURCE_FAVICON) {
      badge.style.display = 'none';
      return;
    }
    badge.className = 'gsi-source-badge gsi-badge-' + sourceKey;
    if (sourceKey === SOURCE_BIMI) {
      // For BIMI: hide by default, security section will show with failures if any
      badge.textContent = '';
      badge.style.display = 'none';
    } else {
      badge.style.display = '';
      badge.textContent = SOURCE_LABELS[sourceKey] || sourceKey;
    }
  }


  // --- Email security header checks ---

  const securityCache = new SecurityCache(); // messageId → authResults (5 min TTL, 20 max)
  // Computed thread-participant rows, keyed by threadCacheKey(ids) (5 min TTL,
  // 10 max). Kept apart from securityCache so a long thread cannot push out
  // the open message's auth entry; never holds raw headers.
  const threadCache = new SecurityCache({ maxSize: 10 });

  // Most messages / domains checked per thread: message ids for view=om,
  // raw messages joined to the print view, and MX lookups. page-fetch.js
  // (MAIN world) mirrors it as THREAD_LIST_CAP for the AI prompt lists.
  const THREAD_MESSAGE_CAP = 20;

  /**
   * Cache key for a thread: FNV-1a hash of the sorted, de-duplicated message
   * ID list. Returns null for an empty list.
   */
  function threadCacheKey(ids) {
    const list = [...new Set((ids || []).filter(Boolean).map(String))].sort();
    if (!list.length) return null;
    let h = 0x811c9dc5;
    const str = list.join(',');
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `thread:${list.length}:${h.toString(16).padStart(8, '0')}`;
  }

  /**
   * Store computed org rows for a thread. Copies whitelisted fields only, so
   * raw headers and auth results never enter the cache.
   */
  function setThreadRows(cache, ids, rows) {
    const key = threadCacheKey(ids);
    if (!key) return;
    const person = (p) => ({ email: p.email, name: p.name, label: p.label, isYou: !!p.isYou });
    const copy = (rows || []).map(r => ({
      domain: r.domain,
      state: r.state,
      facts: [...(r.facts || [])],
      isOwn: !!r.isOwn,
      senders: (r.senders || []).map(s => ({
        ...person(s), sentCount: s.sentCount || 0, checks: [...(s.checks || [])], confirmedSent: s.confirmedSent || 0,
      })),
      recipients: (r.recipients || []).map(person),
      unreadable: !!r.unreadable,
      // Domain checks feed the AI's flagged reasons on a cached reopen.
      checks: r.checks ? {
        acceptsMail: r.checks.acceptsMail,
        lookalikeOf: r.checks.lookalikeOf || null,
        nameMismatches: [...(r.checks.nameMismatches || [])],
      } : null,
    }));
    cache.set(key, copy);
  }

  /** Cached org rows for this exact ID set, or undefined. */
  function getThreadRows(cache, ids) {
    const key = threadCacheKey(ids);
    return key ? cache.get(key) : undefined;
  }

  function getAccountNumber() {
    const match = window.location.pathname.match(/\/mail\/u\/(\d+)/);
    return match ? match[1] : '0';
  }

  /**
   * Extract the message ID for the currently viewed email.
   * Gmail's view=om endpoint needs a hex message ID.
   *
   * Strategies (fail closed: never another sender's message):
   * 1. resolveSenderEl(envelopeEmail) — the banner's own sender element when
   *    it has that address and sits in an expanded message, else the
   *    case-insensitive findSenderEl() match — then the data-legacy-message-id
   *    of its closest container.
   * 2. Walk up from that sender for data-message-id (#msg-f:DECIMAL, converted
   *    to hex via BigInt; see messageIdHex()).
   * 3. The single expanded message — 3a one data-legacy-message-id, else 3b
   *    one data-message-id — only when contradicts() is false: the matched
   *    sender is inside it and it holds no other sender's .gD[email]. With
   *    several expanded messages, a contradicted one, or a sole
   *    data-message-id that messageIdHex() cannot parse, return null
   *    (verdict Caution).
   * 4. URL hash — only when no message element exists; a thread token that
   *    may not work with view=om.
   */
  function getMessageId(envelopeEmail) {
    // The message the strip describes: its sender, matched case-insensitively
    // (findSenderEl), or the latest expanded sender with no envelope.
    const senderEl = resolveSenderEl(envelopeEmail);

    // Strategy 1: walk up from the strip's sender to its message container
    if (senderEl) {
      const container = senderEl.closest('[data-legacy-message-id]');
      const id = container && container.getAttribute('data-legacy-message-id');
      if (id) return { id, source: 'legacy-sender' };
    }

    // Strategy 2: Walk up from sender to find data-message-id
    if (senderEl) {
      let el = senderEl;
      while (el && el !== document.body) {
        const id = messageIdHex(el);
        if (id) return { id, source: 'data-msg-id' };
        el = el.parentElement;
      }
    }

    // Strategy 3: broad fallbacks only when they cannot pick another sender's message:
    // exactly one expanded message. With several open, return null (Caution).
    // The sole message is used only when nothing contradicts that it is the
    // strip sender's: the matched sender sits outside it, or it holds a
    // different sender's .gD[email] -> null (Caution).
    const want = normEmail(envelopeEmail);
    const contradicts = (container) => {
      if (senderEl && !container.contains(senderEl)) return true;
      if (!want) return false;
      return Array.from(container.querySelectorAll('.gD[email]'))
        .some(g => senderAddr(g) !== want);
    };
    const legacyEls = Array.from(document.querySelectorAll('[data-legacy-message-id]'))
      .filter(el => el.getAttribute('data-legacy-message-id'));
    // Strategy 3a: the only data-legacy-message-id element (several: fail closed)
    if (legacyEls.length > 1) return null;
    if (legacyEls.length === 1) {
      if (contradicts(legacyEls[0])) return null;
      return { id: legacyEls[0].getAttribute('data-legacy-message-id'), source: 'legacy' };
    }

    // Strategy 3b: the only data-message-id element (several: fail closed)
    const allMsgEls = Array.from(document.querySelectorAll('[data-message-id]'))
      .filter(el => el.getAttribute('data-message-id'));
    if (allMsgEls.length > 1) return null;
    if (allMsgEls.length === 1 && contradicts(allMsgEls[0])) return null;
    if (allMsgEls.length === 1) {
      const id = messageIdHex(allMsgEls[0]);
      // Unparseable id: fail closed rather than fall through to the hash
      return id ? { id, source: 'data-msg-id-broad' } : null;
    }

    // Strategy 4: URL hash (last resort, only with no message element — a
    // thread ID, often doesn't work)
    const hash = window.location.hash;
    const hashMatch = hash.match(/[/#]([A-Za-z0-9_-]{10,})$/);
    if (hashMatch) return { id: hashMatch[1], source: 'hash' };

    return null;
  }

  // --- Header fetch via MAIN world page-fetch.js (postMessage) ---

  let headerRequestId = 0;
  const pendingHeaderRequests = new Map(); // requestId → resolve
  const pendingHeaderFetches = new Map();  // messageId → Promise (dedup)
  const pendingAiRequests = new Map();
  const pendingThreadRequests = new Map(); // requestId → resolve (print-view participants)

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const { type, requestId } = event.data || {};
    if (type === 'gsi-headers-result') {
      const resolve = pendingHeaderRequests.get(requestId);
      if (resolve) {
        pendingHeaderRequests.delete(requestId);
        const { headers, authData, error } = event.data;
        if (error) resolve({ error });
        else if (authData) resolve({ authData });
        else resolve({ headers });
      }
    } else if (type === 'gsi-thread-participants-result') {
      const resolve = pendingThreadRequests.get(requestId);
      if (resolve) {
        pendingThreadRequests.delete(requestId);
        const { participants, error } = event.data;
        resolve(error ? { error } : { participants: Array.isArray(participants) ? participants : [] });
      }
    } else if (type === 'gsi-ai-available-result' || type === 'gsi-ai-analysis-result' || type === 'gsi-ai-download-result') {
      const resolve = pendingAiRequests.get(requestId);
      if (resolve) {
        pendingAiRequests.delete(requestId);
        resolve(event.data);
      }
    }
  });

  /**
   * Fetch raw email headers via the MAIN world script.
   * The MAIN world script runs in Gmail's page context, so its fetch()
   * is same-origin with session cookies — no extra permissions needed.
   * Deduplicates by messageId: concurrent callers share one postMessage
   * and one promise until it resolves.
   */
  function fetchEmailHeaders(messageId) {
    if (pendingHeaderFetches.has(messageId)) return pendingHeaderFetches.get(messageId);

    const promise = new Promise((resolve) => {
      const requestId = ++headerRequestId;
      pendingHeaderRequests.set(requestId, (result) => {
        pendingHeaderFetches.delete(messageId);
        resolve(result);
      });
      window.postMessage({ type: 'gsi-fetch-headers', messageId, requestId }, window.location.origin);

      // Timeout after 10 seconds
      setTimeout(() => {
        if (pendingHeaderRequests.has(requestId)) {
          pendingHeaderRequests.delete(requestId);
          pendingHeaderFetches.delete(messageId);
          resolve({ error: 'timeout' });
        }
      }, 10000);
    });

    pendingHeaderFetches.set(messageId, promise);
    return promise;
  }

  /**
   * Message IDs in the open thread that view=om can authenticate.
   * Sources: every expanded [data-legacy-message-id] (a [data-message-id]-only
   * message as its messageIdHex() hex id; the latest message is
   * the last in DOM order) and the thread's first message
   * (h2.hP[data-legacy-thread-id]). Never expands collapsed messages.
   * Returns { ids }: newest first, deduped, at most THREAD_MESSAGE_CAP.
   * The first message always keeps one slot, so on a long thread the result
   * is the latest THREAD_MESSAGE_CAP - 1 expanded messages plus the first.
   */
  function getThreadMessageIds(root = document) {
    const subject = root.querySelector('h2.hP[data-legacy-thread-id]');
    const threadId = subject ? String(subject.getAttribute('data-legacy-thread-id') || '').trim() : '';
    const room = threadId ? THREAD_MESSAGE_CAP - 1 : THREAD_MESSAGE_CAP;
    const seen = new Set();
    const ordered = [];
    // messageKey(): a message with only data-message-id is emitted as its hex
    // id, the same key getBannerSenderEl looks up.
    const expanded = Array.from(root.querySelectorAll(MESSAGE_CONTAINER_SEL))
      .map(messageKey);
    for (let i = expanded.length - 1; i >= 0 && ordered.length < room; i--) {
      const v = String(expanded[i] || '').trim();
      if (!v || v === threadId || seen.has(v)) continue;
      seen.add(v);
      ordered.push(v);
    }
    if (threadId) ordered.push(threadId);
    return { ids: ordered };
  }

  /**
   * Fetch raw headers for several thread messages, at most `concurrency` at
   * a time. Each id is fetched once (fetchEmailHeaders also dedupes in-flight
   * requests and times out after 10s). Resolves to [{ id, result }] in input
   * order; a fetcher error becomes { error } for that id only.
   */
  async function fetchThreadMessageHeaders(ids, fetcher = fetchEmailHeaders, concurrency = 3) {
    const unique = [...new Set((ids || []).filter(Boolean))];
    const out = new Array(unique.length);
    let next = 0;
    const worker = async () => {
      while (next < unique.length) {
        const i = next++;
        const id = unique[i];
        let result;
        try {
          result = await fetcher(id);
        } catch (err) {
          result = { error: (err && err.message) || String(err) };
        }
        out[i] = { id, result };
      }
    };
    const n = Math.max(1, Math.min(concurrency, unique.length));
    await Promise.all(Array.from({ length: unique.length ? n : 0 }, worker));
    return out;
  }

  /**
   * Raw-header results for thread messages, filled as messages appear in the
   * DOM. The MutationObserver scan() calls checkExpandedMessages() so a
   * message the user expands is checked once it gains data-legacy-message-id.
   * onChecked(entries, state) lets the people rows upgrade from "not checked".
   */
  const expandedMessageChecks = { threadId: null, results: new Map(), pending: new Set(), failures: new Map(), onChecked: null };

  /**
   * Fetch raw headers for thread message IDs that have not been checked yet.
   * Candidates come from getThreadMessageIds() (the latest 19 expanded
   * messages plus the first message, 20 in all). Resets when the thread ID changes. Returns null when nothing is
   * new, otherwise a promise of the newly checked [{ id, result }].
   * Reads the DOM only: it never clicks or expands a message.
   */
  function checkExpandedMessages(state, root = document, fetcher = fetchEmailHeaders) {
    const subject = root.querySelector('h2.hP[data-legacy-thread-id]');
    const threadId = subject ? subject.getAttribute('data-legacy-thread-id') : null;
    const MAX_TRIES = 3;
    if (threadId !== state.threadId || !state.failures) {
      if (threadId !== state.threadId) {
        state.results = new Map();
        state.pending = new Set();
      }
      state.threadId = threadId;
      state.failures = new Map();
    }
    const now = Date.now();
    const failures = state.failures;
    // A failed fetch waits for an exponential backoff and stops after
    // MAX_TRIES, so a re-render (which triggers another scan) never loops.
    const fresh = getThreadMessageIds(root).ids
      .filter(id => !state.results.has(id) && !state.pending.has(id))
      .filter(id => {
        const f = failures.get(id);
        return !f || (f.count < MAX_TRIES && now >= f.nextAt);
      });
    if (!fresh.length) return null;
    fresh.forEach(id => state.pending.add(id));
    const results = state.results;
    const pending = state.pending;
    return fetchThreadMessageHeaders(fresh, fetcher).then((entries) => {
      let succeeded = 0;
      for (const { id, result } of entries) {
        pending.delete(id);
        if (result && !result.error) {
          results.set(id, result);
          failures.delete(id);
          succeeded++;
        } else {
          const count = ((failures.get(id) || {}).count || 0) + 1;
          failures.set(id, { count, nextAt: Date.now() + 2000 * 2 ** (count - 1) });
        }
      }
      // Thread changed mid-fetch: these results belong to the old thread.
      if (state.results !== results) return entries;
      // Re-render only when something new was checked.
      if (succeeded > 0 && typeof state.onChecked === 'function') {
        try { state.onChecked(entries, state); } catch (_) { /* render errors stay local */ }
      }
      return entries;
    });
  }

  /**
   * Every value of header `name` in a raw header block, in order (topmost
   * first), unfolded. The name matches case-insensitively at line start with
   * optional whitespace before the colon (RFC 5322 obs-optional), so a
   * topmost `Authentication-Results :` is read rather than skipped in favour
   * of a lower, sender-written one. The one header-name rule for
   * parseAuthResults(), parseOriginalAuthDmarc() and parseGoogleArcProof(),
   * so they all pick the same topmost header.
   */
  function headerValues(headerText, name) {
    if (typeof headerText !== 'string' || !headerText) return [];
    const re = new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&') + '[ \\t]*:', 'i');
    const out = [];
    for (const line of headerText.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
      const m = line.match(re);
      if (m) out.push(line.slice(m[0].length));
    }
    return out;
  }

  /** The topmost value of header `name` (see headerValues()), or null. */
  function topmostHeaderValue(headerText, name) {
    const values = headerValues(headerText, name);
    return values.length ? values[0] : null;
  }

  /**
   * Parse Authentication-Results header from raw email headers.
   * Returns { spf, dkim, dmarc, gatewaySpf } with string result values, or null.
   */
  function parseAuthResults(headerText) {
    const authLine = (topmostHeaderValue(headerText, 'authentication-results') || '').trim();
    if (!authLine) return null;

    // Sanitize before splitting: RFC 7601 allows ';' inside quoted strings
    // and parenthesized comments, so a per-segment strip would sever pairs
    // and let their contents be parsed as results. Quoted-pairs (\" and \))
    // are valid inside both and must not act as closing delimiters.
    let sanitized = authLine.replace(/"(?:\\.|[^"\\])*"/g, '');
    // An unterminated quote swallows the rest of the header rather than
    // letting its contents be parsed as results.
    const danglingQuote = sanitized.indexOf('"');
    if (danglingQuote !== -1) sanitized = sanitized.slice(0, danglingQuote);
    // Strip (possibly nested) comments with an escape-aware scanner; an
    // unterminated comment discards the rest of the field.
    let stripped = '';
    let depth = 0;
    for (let i = 0; i < sanitized.length; i++) {
      const ch = sanitized[i];
      if (ch === '\\') {
        if (depth === 0) stripped += sanitized.substr(i, 2);
        i++; // quoted-pair: next char is literal inside or outside a comment
      } else if (ch === '(') {
        depth++;
      } else if (ch === ')' && depth > 0) {
        depth--;
        if (depth === 0) stripped += ' ';
      } else if (depth === 0) {
        stripped += ch;
      }
    }
    sanitized = stripped;

    // Value lists are per-method (e.g. softfail is SPF-only, bestguesspass
    // is DMARC-only) so nonstandard combinations are not parsed.
    const SPF_VALUES = '(pass|fail|softfail|neutral|none|temperror|permerror)';
    const DKIM_VALUES = '(pass|fail|neutral|none|temperror|permerror)';
    const DMARC_VALUES = '(pass|fail|bestguesspass|none|temperror|permerror)';
    const matchers = [
      ['gatewaySpf', new RegExp('(?:^|\\s)gateway\\.spf=' + SPF_VALUES + '\\b', 'i')],
      ['spf', new RegExp('(?:^|\\s)spf=' + SPF_VALUES + '\\b', 'i')],
      ['dkim', new RegExp('(?:^|\\s)dkim=' + DKIM_VALUES + '\\b', 'i')],
      ['dmarc', new RegExp('(?:^|\\s)dmarc=' + DMARC_VALUES + '\\b', 'i')],
    ];

    const results = {};
    for (const seg of sanitized.split(';').map(s => s.trim())) {
      for (const [key, re] of matchers) {
        if (results[key]) continue; // first result wins when a method repeats
        const m = seg.match(re);
        if (m) results[key] = m[1].toLowerCase();
      }
    }

    return Object.keys(results).length > 0 ? results : null;
  }

  /**
   * Auth results for a fetchEmailHeaders() result. Raw path: parse the headers.
   * HTML path: SPF/DKIM/DMARC come only from the topmost Authentication-Results
   * in authData.rawHeaderBlock (the raw-message <pre>), never from page text, so
   * a sender cannot set them via the summary-table Subject or the body. Any
   * spf/dkim/dmarc/gatewaySpf already on authData is ignored. Returns the other
   * authData fields merged with the parsed results, or null when none are found.
   */
  function resolveAuthResults(result) {
    if (!result) return null;
    if (!result.authData) return result.headers ? parseAuthResults(result.headers) : null;
    const { spf, dkim, dmarc, gatewaySpf, ...rest } = result.authData;
    const parsed = rest.rawHeaderBlock ? parseAuthResults(rest.rawHeaderBlock) : null;
    return parsed ? { ...rest, ...parsed } : null;
  }

  /**
   * The header block of raw message text: everything before the first empty
   * line, so header-like lines in the body cannot act as headers. A
   * whitespace-only line is folding whitespace (RFC 5322 obs-FWS), not the end
   * of the headers: stopping there would let a sender hide later headers such
   * as Reply-To. This is the one header-block rule in content.js
   * (isSentByMeHeaders() uses it too), and it must match page-fetch.js
   * extractRawHeaderBlock(); tests/header-block-parity.js checks both.
   * This function only fixes where the block ends; how a repeated header is
   * read is up to each parser.
   */
  function rawHeaderBlockOf(text) {
    if (typeof text !== 'string') return '';
    const m = text.match(/\r?\n\r?\n/);
    return m ? text.slice(0, m.index) : text;
  }

  /**
   * DMARC result and its header.from domain from one authentication-results
   * value (everything after `Name:`). Returns { dmarc, headerFrom } (dmarc
   * null and headerFrom '' when absent). Quoted strings and comments are
   * removed first, so a dmarc= or header.from inside them is ignored.
   */
  function dmarcOfResultsValue(value) {
    const parsed = parseAuthResults('Authentication-Results:' + value);
    let bare = value.replace(/"(?:\\.|[^"\\])*"/g, ' ');
    let prev;
    do { prev = bare; bare = bare.replace(/\([^()]*\)/g, ' '); } while (bare !== prev);
    // An unterminated quote or comment discards the rest of the field.
    const cut = bare.search(/["()]/);
    if (cut !== -1) bare = bare.slice(0, cut);
    let headerFrom = '';
    const dmarcSeg = bare.split(';').find(seg => /(?:^|\s)dmarc=/i.test(seg));
    if (dmarcSeg) {
      const m = dmarcSeg.match(/(?:^|\s)header\.from=([a-z0-9.-]+)(?=\s|$)/i);
      if (m) headerFrom = m[1].toLowerCase();
    }
    return { dmarc: (parsed && parsed.dmarc) || null, headerFrom };
  }

  /**
   * DMARC result and its header.from domain from the topmost
   * X-Original-Authentication-Results (added by Google Groups for the post it
   * relays) in a raw header block. Returns { dmarc, headerFrom } (headerFrom
   * '' when absent) or null when the header is missing. Quoted strings and
   * comments are removed first, so a header.from inside them is ignored.
   */
  function parseOriginalAuthDmarc(headerText) {
    if (typeof headerText !== 'string') return null;
    const value = topmostHeaderValue(headerText, 'x-original-authentication-results');
    if (value === null) return null;
    return dmarcOfResultsValue(value);
  }

  /** RFC 8617 section 4.2.1: ARC instance values run from 1 to 50. */
  const ARC_MAX_INSTANCE = 50;

  /**
   * Google's ARC proof for a Workspace custom-domain Google Group (#94).
   * Reads only the topmost Authentication-Results (same selection as
   * parseAuthResults(): Gmail prepends it on delivery) of an unfolded raw
   * header block and takes its one top-level `arc=` result, which must be
   * `arc=pass (i=N ... dmarc=pass fromdomain=D)`: the comment is read with a
   * balanced-paren, escape-aware scan, nested comments are dropped, and it
   * must hold exactly one i=N, exactly one fromdomain=D and only dmarc=pass.
   * N must be 1..ARC_MAX_INSTANCE (RFC 8617). The ARC-Seal with that i=N
   * must be the only one with that instance in the same header block and
   * carry tag d=google.com (RFC 6376 tag-list parsing, duplicate tags fail).
   * As defence in depth the summary must agree with the ARC-Authentication-
   * Results it names: exactly one with i=N, authserv-id mx.google.com, and a
   * top-level (not commented) dmarc=pass whose header.from is on D's root
   * domain. Header names are matched by headerValues(). Returns
   * { instance, fromDomain } (lowercased) or null; anything ambiguous fails
   * closed.
   */
  function parseGoogleArcProof(headerBlock) {
    if (typeof headerBlock !== 'string' || !headerBlock) return null;
    const value = topmostHeaderValue(headerBlock, 'authentication-results');
    if (value === null) return null;

    // Split on top-level ';' (outside quoted strings and comments).
    const segments = [];
    let seg = '';
    let depth = 0;
    let inQuote = false;
    for (let i = 0; i < value.length; i++) {
      const ch = value[i];
      if (ch === '\\') { seg += value.substr(i, 2); i++; continue; }
      if (inQuote) { if (ch === '"') inQuote = false; seg += ch; continue; }
      if (depth === 0 && ch === '"') inQuote = true;
      else if (ch === '(') depth++;
      else if (ch === ')') { if (depth === 0) return null; depth--; }
      else if (ch === ';' && depth === 0) { segments.push(seg); seg = ''; continue; }
      seg += ch;
    }
    if (depth !== 0 || inQuote) return null;
    segments.push(seg);

    const arcSegs = segments.filter(s => /^\s*arc\s*=/i.test(s));
    if (arcSegs.length !== 1) return null;
    const m = arcSegs[0].match(/^\s*arc\s*=\s*pass\s*\(/i);
    if (!m) return null;
    // Balanced scan of the comment that follows arc=pass; nested comments
    // are left out of its top-level text.
    const rest = arcSegs[0].slice(m[0].length);
    let text = '';
    let level = 1;
    let end = -1;
    for (let i = 0; i < rest.length; i++) {
      const ch = rest[i];
      if (ch === '\\') { if (level === 1) text += ' '; i++; continue; }
      if (ch === '(') { level++; text += ' '; continue; }
      if (ch === ')') {
        level--;
        if (level === 0) { end = i; break; }
        continue;
      }
      if (level === 1) text += ch;
    }
    if (end === -1 || rest.slice(end + 1).trim() !== '' || text.includes('"')) return null;

    let instance = null;
    let fromDomain = null;
    let dmarcPass = false;
    for (const tok of text.trim().split(/\s+/)) {
      const kv = tok.match(/^([a-z0-9.-]+)=(.*)$/i);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      const val = kv[2];
      if (key === 'i') {
        if (instance !== null || !/^[1-9][0-9]?$/.test(val) || Number(val) > ARC_MAX_INSTANCE) return null;
        instance = Number(val);
      } else if (key === 'fromdomain') {
        if (fromDomain !== null || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(val)) return null;
        fromDomain = val.toLowerCase();
      } else if (key === 'dmarc') {
        if (val.toLowerCase() !== 'pass') return null;
        dmarcPass = true;
      }
    }
    if (instance === null || !fromDomain || !dmarcPass) return null;

    // The ARC-Seal for that instance, parsed as a tag-list.
    const seals = [];
    for (const sealValue of headerValues(headerBlock, 'arc-seal')) {
      const tags = new Map();
      let ok = true;
      for (const part of sealValue.split(';')) {
        if (!part.trim()) continue;
        const eq = part.indexOf('=');
        if (eq === -1) { ok = false; break; }
        const name = part.slice(0, eq).trim().toLowerCase();
        if (!/^[a-z][a-z0-9_]*$/.test(name) || tags.has(name)) { ok = false; break; }
        tags.set(name, part.slice(eq + 1).replace(/\s+/g, ''));
      }
      // A seal that cannot be parsed might be the one for this instance.
      if (!ok) return null;
      if (tags.get('i') === String(instance)) seals.push(tags);
    }
    if (seals.length !== 1 || (seals[0].get('d') || '').toLowerCase() !== 'google.com') return null;

    // Google's ARC-Authentication-Results for that instance must agree.
    const aarRe = new RegExp('^\\s*i\\s*=\\s*' + instance + '\\s*;');
    const aars = headerValues(headerBlock, 'arc-authentication-results').filter(v => aarRe.test(v));
    if (aars.length !== 1) return null;
    const aarRest = aars[0].replace(aarRe, '');
    const authservId = aarRest.split(';')[0].trim().toLowerCase();
    if (authservId !== 'mx.google.com') return null;
    const aarDmarc = dmarcOfResultsValue(aarRest);
    if (aarDmarc.dmarc !== 'pass' || !aarDmarc.headerFrom
      || getRootDomain(aarDmarc.headerFrom) !== getRootDomain(fromDomain)) return null;
    return { instance, fromDomain };
  }

  /**
   * Parse X-Original-Sender from raw email headers (non-HTML path).
   * Returns { originalSender } or null.
   */
  function parseMailingListHeaders(headerText) {
    const unfolded = headerText.replace(/\r?\n[ \t]+/g, ' ');
    const lines = unfolded.split(/\r?\n/);
    for (const line of lines) {
      if (line.toLowerCase().startsWith('x-original-sender:')) {
        const value = line.substring('x-original-sender:'.length).trim().toLowerCase();
        if (value && value.includes('@')) return { originalSender: value };
      }
    }
    return null;
  }

  /**
   * Parse From, To, Cc, Bcc, Delivered-To, Reply-To and mailing-list headers
   * from a raw header block (pass rawHeaderBlockOf(), never the whole message).
   * Returns { from, to, cc, bcc, deliveredTo, replyTo, replyToAll,
   * isMailingList, googleGroup } with raw (unfolded, trimmed) header values,
   * or null when none is present. deliveredTo is lowercased.
   * First occurrence wins for from/to/cc/bcc/deliveredTo/replyTo (same as
   * page-fetch.js firstHeader()): Gmail prepends its own Delivered-To, so a
   * sender-added one lower in the block must not replace it (#90).
   * replyToAll keeps every Reply-To value in order for the mismatch check
   * (detectAnyReplyToMismatch()). isMailingList is true when List-Id,
   * X-Google-Group-Id or Mailing-List appears on any line; googleGroup when
   * X-Google-Group-Id does.
   */
  function parseRecipientHeaders(headerText) {
    const unfolded = headerText.replace(/\r?\n[ \t]+/g, ' ');
    const lines = unfolded.split(/\r?\n/);
    const result = {};
    for (const line of lines) {
      const lower = line.toLowerCase();
      if (lower.startsWith('from:')) {
        if (result.from === undefined) result.from = line.substring('from:'.length).trim();
      } else if (lower.startsWith('to:')) {
        if (result.to === undefined) result.to = line.substring('to:'.length).trim();
      } else if (lower.startsWith('cc:')) {
        if (result.cc === undefined) result.cc = line.substring('cc:'.length).trim();
      } else if (lower.startsWith('bcc:')) {
        if (result.bcc === undefined) result.bcc = line.substring('bcc:'.length).trim();
      } else if (lower.startsWith('delivered-to:')) {
        if (result.deliveredTo === undefined) result.deliveredTo = line.substring('delivered-to:'.length).trim().toLowerCase();
      } else if (lower.startsWith('reply-to:')) {
        const value = line.substring('reply-to:'.length).trim();
        if (result.replyTo === undefined) result.replyTo = value;
        // Every Reply-To is kept for the mismatch check: unlike Delivered-To,
        // no server prepends one, so the first is not more trustworthy.
        (result.replyToAll = result.replyToAll || []).push(value);
      } else if (lower.startsWith('list-id:') || lower.startsWith('x-google-group-id:') || lower.startsWith('mailing-list:')) {
        result.isMailingList = true;
        if (lower.startsWith('x-google-group-id:')) result.googleGroup = true;
      }
    }
    return Object.keys(result).length > 0 ? result : null;
  }

  /**
   * Parse an RFC 5322 address-list header value (From, To, Cc, Reply-To).
   * Handles quoted display names (commas, colons, escaped quotes), RFC 2047
   * encoded words, group syntax, bare and <addr>-only addresses, folded values,
   * and case-insensitive de-duplication (first position, first non-empty name).
   * Self-contained so tests can extract it on its own (EMAIL_RE stays local;
   * it matches PRINT_VIEW_EMAIL_RE in page-fetch.js, keep them in step).
   * Why page-fetch.js parsePrintViewAddressList() is separate: this parser
   * reads raw header values from view=om and trusts RFC 5322 structure; that
   * one reads Gmail's rendered print-view text, where quotes and brackets come
   * from sender-chosen display names, so it uses heuristics and fails closed
   * (`ambiguous`). They run in different worlds and cannot share code; check a
   * fix to one against the other.
   * Optional `report` object: set `report.unreadable = true` when the value
   * holds an address this parser could not read unambiguously, so a caller
   * that must fail closed (detectReplyToMismatch()) can do so without its own
   * tokenizer: an unclosed quote or angle bracket, a `(` or `)` outside a
   * quoted string or angle address (an RFC 5322 comment, inside which `"` is
   * ordinary text), a rejected token that contains `@`, a token with two
   * angle addresses, or an unquoted `@` beside an angle address (other than
   * the address itself), or an `@` or `<` before a top-level colon (text a
   * group name would drop). A token with no `@` (a group name, a bare display
   * name) is skipped without setting the flag.
   * These flag conditions are a contract for Reply-To (fail closed); the
   * From/To/Cc callers ignore `report`. tests/address-list.js
   * ("report.unreadable") pins each trigger and the readable cases, and
   * tests/reply-to-address-list.js sections 8, 10 and 15 pin them end to end,
   * so a change to this shared tokenizer cannot silently weaken Reply-To.
   * @param {string} value - raw header value
   * @param {{unreadable?: boolean}} [report]
   * @returns {Array<{name: string, email: string}>}
   */
  function parseAddressList(value, report) {
    if (typeof value !== 'string' || !value.trim()) return [];
    const flag = () => { if (report) report.unreadable = true; };
    const input = value.replace(/\r?\n[ \t]+/g, ' ');
    const EMAIL_RE = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+$/;
    const ENCODED_WORD = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g;

    function decodeBytes(bytes, charset) {
      try {
        return new TextDecoder(charset.toLowerCase(), { fatal: false }).decode(bytes);
      } catch (e) {
        return new TextDecoder('utf-8').decode(bytes);
      }
    }

    function decodeEncodedWords(text) {
      // Whitespace between adjacent encoded words is not part of the text.
      const joined = text.replace(/(=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)\s+(?==\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)/g, '$1');
      return joined.replace(ENCODED_WORD, (match, charset, encoding, payload) => {
        try {
          let bytes;
          if (encoding.toUpperCase() === 'B') {
            const bin = atob(payload);
            bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          } else {
            const raw = payload.replace(/_/g, ' ');
            const out = [];
            for (let i = 0; i < raw.length; i++) {
              const hex = raw.substr(i + 1, 2);
              if (raw[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(hex)) {
                out.push(parseInt(hex, 16));
                i += 2;
              } else {
                out.push(raw.charCodeAt(i) & 0xff);
              }
            }
            bytes = new Uint8Array(out);
          }
          return decodeBytes(bytes, charset);
        } catch (e) {
          return match;
        }
      });
    }

    // Split into address tokens at top-level commas/semicolons, dropping
    // group names (text before a top-level colon).
    const tokens = [];
    let buf = '';
    let inQuote = false;
    let inAngle = false;
    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      if (inQuote) {
        buf += ch;
        if (ch === '\\' && i + 1 < input.length) {
          buf += input[++i];
        } else if (ch === '"') {
          inQuote = false;
        }
        continue;
      }
      if (ch === '"') { inQuote = true; buf += ch; continue; }
      if (inAngle) { if (ch === '>') inAngle = false; buf += ch; continue; }
      if (ch === '<') { inAngle = true; buf += ch; continue; }
      if (ch === '(' || ch === ')') flag();
      if (ch === ',' || ch === ';') { tokens.push(buf); buf = ''; continue; }
      // A group name never holds an address: an `@` or `<` before a top-level
      // colon is an address the drop would hide, so fail closed (#92 review).
      if (ch === ':') { if (/[@<]/.test(buf)) flag(); buf = ''; continue; }
      buf += ch;
    }
    if (inQuote || inAngle) flag();
    tokens.push(buf);

    function parseToken(token) {
      let display = '';
      let unquoted = '';
      let angle = null;
      let angles = 0;
      let q = false;
      for (let i = 0; i < token.length; i++) {
        const ch = token[i];
        if (q) {
          if (ch === '\\' && i + 1 < token.length) { display += token[++i]; continue; }
          if (ch === '"') { q = false; continue; }
          display += ch;
          continue;
        }
        if (ch === '"') { q = true; continue; }
        if (ch === '<') {
          const end = token.indexOf('>', i + 1);
          angle = token.slice(i + 1, end === -1 ? token.length : end);
          angles++;
          i = end === -1 ? token.length : end;
          continue;
        }
        display += ch;
        unquoted += ch;
      }
      if (angles > 1) flag();
      let email;
      let name = '';
      if (angle !== null) {
        email = angle;
        name = decodeEncodedWords(display.replace(/\s+/g, ' ').trim()).replace(/\s+/g, ' ').trim();
      } else {
        email = display;
      }
      email = email.trim().toLowerCase();
      if (!EMAIL_RE.test(email)) {
        if (token.includes('@')) flag();
        return null;
      }
      if (angle !== null && unquoted.includes('@') && unquoted.trim().toLowerCase() !== email) flag();
      return { name, email };
    }

    const result = [];
    const byEmail = new Map();
    for (const token of tokens) {
      if (!token.trim()) continue;
      const addr = parseToken(token);
      if (!addr) continue;
      const existing = byEmail.get(addr.email);
      if (existing) {
        if (!existing.name && addr.name) existing.name = addr.name;
        continue;
      }
      byEmail.set(addr.email, addr);
      result.push(addr);
    }
    return result;
  }

  /**
   * Determine if the current user was BCC'd on this email.
   * Priority: explicit Bcc header > mailing list detection > To/Cc absence heuristic.
   * @param {Object} recipientHeaders - from parseRecipientHeaders or authData
   * @returns {'bcc'|'direct'|null} - bcc if BCC'd, direct if in To/Cc, null if unknown
   */
  function detectBccStatus(recipientHeaders) {
    if (!recipientHeaders) return null;
    const userEmail = recipientHeaders.deliveredTo;

    // 1. Explicit Bcc header — definitive signal
    if (recipientHeaders.bcc) {
      const bccLower = recipientHeaders.bcc.toLowerCase();
      if (userEmail && bccLower.includes(userEmail)) return 'bcc';
      // Bcc header present but doesn't contain user — still BCC'd if user not in To/Cc
      // (Bcc header may be redacted to just the current user's entry)
    }

    // 2. Mailing list — email arrived via group expansion, not BCC
    if (recipientHeaders.isMailingList) return 'direct';

    if (!userEmail) return null;

    const toCc = ((recipientHeaders.to || '') + ' ' + (recipientHeaders.cc || '')).toLowerCase();
    if (!toCc.trim()) return null;

    // 3. Check if user's email appears in To or Cc
    if (toCc.includes(userEmail)) return 'direct';
    // Also check without +alias: user+tag@gmail.com → user@gmail.com
    const atIdx = userEmail.indexOf('@');
    if (atIdx > 0) {
      const plusIdx = userEmail.indexOf('+');
      if (plusIdx > 0 && plusIdx < atIdx) {
        const baseEmail = userEmail.substring(0, plusIdx) + userEmail.substring(atIdx);
        if (toCc.includes(baseEmail)) return 'direct';
      }
    }
    return 'bcc';
  }

  /**
   * Extract full raw header lines by name from email header text.
   * Returns an object mapping header names to their full unfolded line(s).
   * Collects all occurrences for headers that may appear multiple times.
   */
  function extractRawHeaderLines(headerText, names) {
    const unfolded = headerText.replace(/\r?\n[ \t]+/g, ' ');
    const lines = unfolded.split(/\r?\n/);
    const result = {};
    const lowerNames = names.map(n => n.toLowerCase());

    for (const line of lines) {
      const colonIdx = line.indexOf(':');
      if (colonIdx === -1) continue;
      const name = line.substring(0, colonIdx).trim().toLowerCase();
      const idx = lowerNames.indexOf(name);
      if (idx !== -1) {
        const key = names[idx];
        if (!result[key]) result[key] = [];
        result[key].push(line);
      }
    }
    return result;
  }

  // --- Header timestamp anomaly detection ---

  /** Parse an RFC 5322 date-time (trailing "(PST)"-style comments allowed). Returns Date or null. */
  function parseHeaderDate(value) {
    if (!value) return null;
    const cleaned = String(value).replace(/\([^)]*\)\s*$/, '').trim();
    if (!cleaned) return null;
    const date = new Date(cleaned);
    return isNaN(date.getTime()) ? null : date;
  }

  /**
   * Collect all Date values and Received values from a fetchEmailHeaders()
   * result. Both paths go through extractRawHeaderLines: result.headers on the
   * raw path, authData.rawHeaderBlock (raw-message header block from
   * page-fetch.js) on the HTML path. Received values are topmost hop first.
   */
  function getTimestampHeaders(result) {
    const block = (result && result.headers) || (result && result.authData && result.authData.rawHeaderBlock);
    if (!block) return { dates: [], received: [] };
    const raw = extractRawHeaderLines(block, ['Date', 'Received']);
    const valueOf = (line) => line.substring(line.indexOf(':') + 1).trim();
    return {
      dates: (raw['Date'] || []).map(valueOf),
      received: (raw['Received'] || []).map(valueOf),
    };
  }

  /**
   * Flag delayed delivery / replay: compares the Date header (sent time) with the
   * timestamp on the topmost Received header (final delivery hop). If several
   * Date headers exist, the oldest parseable one is used, so a prepended
   * unsigned Date cannot mask a replayed DKIM-signed one. Returns
   * { delayHours, sentTime, receivedTime } when the delay exceeds 24h, else null.
   */
  function detectTimestampAnomaly(dateValues, receivedValues) {
    const a = analyzeTimestamps(dateValues, receivedValues);
    return a.flagged ? { delayHours: a.delayHours, sentTime: a.sentTime, receivedTime: a.receivedTime } : null;
  }

  /** Delays above this are flagged. Tolerates moderation queues and scheduled sends. */
  function timestampDelayThresholdHours() {
    return 24;
  }

  /**
   * Single analysis path used by the pill and the Debug section, so they can
   * never disagree. Returns the oldest parseable Date used (sentTime), the
   * topmost Received hop's time (receivedTime), the rounded-up delay in hours
   * (delayHours, null when unknown) and whether it exceeds the threshold.
   */
  function analyzeTimestamps(dateValues, receivedValues) {
    const none = { sentTime: null, receivedTime: null, delayHours: null, flagged: false };
    const candidates = (Array.isArray(dateValues) ? dateValues : [dateValues])
      .map(parseHeaderDate)
      .filter(Boolean);
    if (candidates.length === 0) return none;
    const sentTime = candidates.reduce((x, y) => (y < x ? y : x));
    const lastReceived = receivedValues && receivedValues[0];
    if (!lastReceived) return { ...none, sentTime };
    const semi = lastReceived.lastIndexOf(';');
    if (semi === -1) return { ...none, sentTime };
    const receivedTime = parseHeaderDate(lastReceived.substring(semi + 1));
    if (!receivedTime) return { ...none, sentTime };
    const exactHours = (receivedTime - sentTime) / (1000 * 60 * 60);
    return {
      sentTime,
      receivedTime,
      // Round up so a flagged delay never reads as "24h"
      delayHours: Math.ceil(exactHours),
      flagged: exactHours > timestampDelayThresholdHours(),
    };
  }

  /** Compact delay label for the pill: "30h" under two days, otherwise "3d". */
  function formatDelay(delayHours) {
    return delayHours < 48 ? `${delayHours}h` : `${Math.round(delayHours / 24)}d`;
  }

  // --- Root domain extraction (mirrors background.js) ---

  const MULTI_PART_TLDS = new Set([
    'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk',
    'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
    'co.nz', 'net.nz', 'org.nz',
    'co.in', 'net.in', 'org.in', 'gen.in', 'firm.in', 'ind.in',
    'co.za', 'org.za', 'web.za',
    'co.jp', 'or.jp', 'ne.jp', 'ac.jp',
    'com.br', 'net.br', 'org.br',
    'com.mx', 'org.mx', 'net.mx',
    'com.cn', 'net.cn', 'org.cn',
    'co.kr', 'or.kr', 'ne.kr',
    'com.sg', 'org.sg', 'net.sg',
    'com.hk', 'org.hk', 'net.hk',
    'co.il', 'org.il', 'net.il',
    'com.tw', 'org.tw', 'net.tw',
    'com.ar', 'org.ar', 'net.ar',
    'co.th', 'or.th', 'in.th',
    'com.tr', 'org.tr', 'net.tr',
    // Further public second-level suffixes under country TLDs (ICANN section of
    // the Public Suffix List). Only listed pairs get a 3-label root: a
    // registrable pair such as go.tv or co.nu must collapse to 2 labels, or its
    // owner could mint one root per recipient and get per-recipient DNS queries.
    'ltd.uk', 'plc.uk', 'nhs.uk', 'sch.uk', 'police.uk',
    'ac.nz', 'govt.nz',
    'gov.in', 'ac.in', 'edu.in', 'res.in',
    'gov.za', 'ac.za', 'edu.za',
    'go.jp',
    'gov.br', 'edu.br',
    'gob.mx', 'edu.mx',
    'gov.cn', 'edu.cn', 'ac.cn',
    'ac.kr', 'go.kr',
    'gov.sg', 'edu.sg',
    'gov.hk', 'edu.hk', 'idv.hk',
    'gov.il', 'ac.il',
    'gov.tw', 'edu.tw', 'idv.tw',
    'gob.ar', 'gov.ar', 'edu.ar',
    'go.th', 'ac.th',
    'gov.tr', 'edu.tr',
    'com.my', 'net.my', 'org.my', 'gov.my', 'edu.my',
    'com.co', 'net.co', 'org.co', 'gov.co', 'edu.co',
    'co.id', 'or.id', 'ac.id', 'go.id', 'net.id', 'web.id',
    'com.pk', 'net.pk', 'org.pk', 'gov.pk', 'edu.pk',
    'com.ph', 'net.ph', 'org.ph', 'gov.ph', 'edu.ph',
    'com.vn', 'net.vn', 'gov.vn', 'edu.vn',
    'com.eg', 'gov.eg', 'edu.eg',
    'com.sa', 'gov.sa', 'edu.sa',
    'com.pe', 'gob.pe', 'edu.pe',
    'com.ec', 'com.ve', 'gob.ve', 'com.uy', 'com.py', 'com.bo', 'gob.cl',
    'com.ng', 'gov.ng', 'edu.ng', 'com.gh', 'gov.gh',
    'co.ke', 'or.ke', 'go.ke', 'ac.ke', 'co.tz', 'co.ug', 'co.zw',
    'com.kw', 'com.qa', 'com.bd', 'com.lb', 'com.np', 'com.ua', 'gov.ua',
    'com.pl', 'net.pl', 'org.pl', 'gov.pl',
    'com.es', 'org.es', 'gob.es', 'edu.es',
    'com.gr', 'gov.gr',
    'co.at', 'or.at', 'ac.at', 'gv.at',
    'com.ly', 'org.ly', 'net.ly', 'gov.ly',
    'com.io', 'net.io', 'org.io', 'gov.io',
    'com.ai', 'net.ai', 'org.ai', 'off.ai',
    'co.me', 'ac.me', 'net.me', 'org.me', 'gov.me',
  ]);


  function getRootDomain(domain) {
    const parts = domain.toLowerCase().split('.');
    if (parts.length <= 2) return domain.toLowerCase();
    const lastTwo = parts.slice(-2).join('.');
    if (MULTI_PART_TLDS.has(lastTwo)) return parts.slice(-3).join('.');
    return parts.slice(-2).join('.');
  }

  // --- Lookalike domain detection (thread participants) ---

  /**
   * Decode one punycode label (`xn--...`, RFC 3492) to Unicode.
   * Returns null for a label that is not valid punycode.
   */
  function punycodeDecodeLabel(label) {
    if (!/^xn--/i.test(label)) return label;
    const input = label.slice(4).toLowerCase();
    const base = 36, tMin = 1, tMax = 26, skew = 38, damp = 700;
    const basicEnd = input.lastIndexOf('-');
    const output = [];
    for (let j = 0; j < Math.max(basicEnd, 0); j++) {
      const c = input.charCodeAt(j);
      if (c >= 0x80) return null;
      output.push(c);
    }
    const digit = (c) => {
      if (c >= 0x30 && c <= 0x39) return c - 22; // 0-9 → 26-35
      if (c >= 0x61 && c <= 0x7a) return c - 0x61; // a-z → 0-25
      return -1;
    };
    const adapt = (delta, numPoints, first) => {
      delta = first ? Math.floor(delta / damp) : delta >> 1;
      delta += Math.floor(delta / numPoints);
      let k = 0;
      while (delta > ((base - tMin) * tMax) >> 1) { delta = Math.floor(delta / (base - tMin)); k += base; }
      return k + Math.floor(((base - tMin + 1) * delta) / (delta + skew));
    };
    let n = 128, i = 0, bias = 72;
    for (let pos = basicEnd >= 0 ? basicEnd + 1 : 0; pos < input.length;) {
      const oldi = i;
      for (let w = 1, k = base; ; k += base) {
        if (pos >= input.length) return null;
        const d = digit(input.charCodeAt(pos++));
        if (d < 0) return null;
        i += d * w;
        const t = k <= bias ? tMin : (k >= bias + tMax ? tMax : k - bias);
        if (d < t) break;
        w *= base - t;
        if (i > 0x10ffff * 4) return null;
      }
      bias = adapt(i - oldi, output.length + 1, oldi === 0);
      n += Math.floor(i / (output.length + 1));
      i %= output.length + 1;
      if (n > 0x10ffff) return null;
      output.splice(i++, 0, n);
    }
    return String.fromCodePoint(...output);
  }

  /**
   * Fold a label to a confusables skeleton: Cyrillic а/е/о/р/с/х to Latin,
   * rn→m, 0→o, 1→l, hyphens removed.
   */
  function lookalikeSkeleton(label) {
    const map = { 'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', '0': 'o', '1': 'l' };
    return Array.from(label.toLowerCase(), ch => map[ch] || ch).join('').replace(/rn/g, 'm').replace(/-/g, '');
  }

  /** Levenshtein distance between two labels. */
  function labelEditDistance(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }

  /** Root domains of real consumer mail providers: never lookalikes of each other. */
  const CONSUMER_MAIL_DOMAINS = new Set([
    'gmail.com', 'googlemail.com', 'ymail.com', 'rocketmail.com', 'yahoo.com', 'yahoo.co.uk',
    'yahoo.ca', 'yahoo.fr', 'yahoo.de', 'yahoo.co.in', 'yahoo.co.jp', 'yahoo.com.au',
    'hotmail.com', 'hotmail.co.uk', 'hotmail.fr', 'hotmail.de', 'outlook.com', 'live.com',
    'msn.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com',
    'pm.me', 'gmx.com', 'gmx.de', 'gmx.net', 'mail.com', 'zoho.com', 'yandex.com', 'yandex.ru',
  ]);

  /** Split a domain into its root domain, registrable label and public suffix. */
  function splitRegistrableDomain(domain) {
    const root = getRootDomain(String(domain || '').trim().replace(/\.$/, ''));
    const dot = root.indexOf('.');
    if (dot <= 0) return null;
    return { root, label: root.slice(0, dot), suffix: root.slice(dot + 1) };
  }

  /**
   * Check whether `domain` looks like (but is not) one of `references`.
   * Compares registrable labels: hyphen removal, TLD swap, edit distance
   * (≤2 when both labels have 5+ chars, ≤1 when only the longer does, none when both are short), and the punycode confusables
   * skeleton. Same root domain is never flagged.
   * Returns { lookalikeOf: <reference root domain> } or null.
   */
  function findLookalike(domain, references) {
    const cand = splitRegistrableDomain(domain);
    if (!cand || !Array.isArray(references)) return null;
    let refs = references.map(splitRegistrableDomain).filter(Boolean);
    if (refs.some(r => r.root === cand.root)) return null;
    // Real consumer mail providers (gmail.com vs ymail.com, yahoo.co.uk vs
    // yahoo.com) are near each other by edit distance but are not spoofs.
    if (CONSUMER_MAIL_DOMAINS.has(cand.root)) refs = refs.filter(r => !CONSUMER_MAIL_DOMAINS.has(r.root));
    // Skeleton every label (ASCII 0/1 swaps, raw Unicode and punycode alike);
    // punycodeDecodeLabel returns non-xn-- labels unchanged.
    const decoded = punycodeDecodeLabel(cand.label);
    const candSkeleton = decoded ? lookalikeSkeleton(decoded) : null;
    for (const ref of refs) {
      if (cand.label === ref.label) return { lookalikeOf: ref.root };
      if (cand.label.replace(/-/g, '') === ref.label.replace(/-/g, '')) return { lookalikeOf: ref.root };
      // Edit distance: ≤2 when both labels have 5+ chars, ≤1 when only the
      // longer one does (appl vs apple), none when both are short (ups/usps,
      // ibm/ibn collide too often). Short labels still match on TLD swap,
      // hyphens and the confusables skeleton.
      const shorter = Math.min(cand.label.length, ref.label.length);
      const longer = Math.max(cand.label.length, ref.label.length);
      const maxEdits = shorter >= 5 ? 2 : (longer >= 5 ? 1 : 0);
      if (maxEdits > 0 && labelEditDistance(cand.label, ref.label) <= maxEdits) return { lookalikeOf: ref.root };
      const refDecoded = punycodeDecodeLabel(ref.label);
      if (candSkeleton && refDecoded && candSkeleton === lookalikeSkeleton(refDecoded)) return { lookalikeOf: ref.root };
    }
    return null;
  }

  /**
   * Check whether a display name claims a different domain than its address.
   * Looks for an email address or a `something.tld` domain inside the name and
   * compares root domains. A bare domain counts only when its last label is a
   * 2-letter ccTLD or a common gTLD, so a plain personal name ("Dr. Jane Doe",
   * "A.J. Smith", "john.smith") is never flagged.
   * Returns { claimedDomain, actualDomain } (lowercase root domains) or null.
   */
  function displayNameMismatch(name, email) {
    if (typeof name !== 'string' || typeof email !== 'string') return null;
    const addr = email.trim().toLowerCase().match(/^[^@\s]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/);
    if (!addr) return null;
    const actualDomain = getRootDomain(addr[1]);
    let text = name.toLowerCase();
    const claimed = [];
    const emailRe = /[^\s@<>()"',;|[\]]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)/g;
    let m;
    while ((m = emailRe.exec(text))) claimed.push(m[1]);
    text = text.replace(emailRe, ' ');
    const domainRe = /(?:^|[^a-z0-9.@-])((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24})(?![a-z0-9-]|\.[a-z0-9])/g;
    // A first.last local-part ("john.smith") is not a domain claim: the TLD
    // must be a 2-letter ccTLD or a common gTLD.
    const GTLDS = new Set(['com', 'net', 'org', 'edu', 'gov', 'mil', 'int', 'info', 'biz',
      'xyz', 'app', 'dev', 'online', 'site', 'shop', 'store', 'tech', 'cloud', 'email',
      'live', 'top', 'club', 'link', 'click', 'support', 'services', 'company', 'pro', 'mobi']);
    while ((m = domainRe.exec(text))) {
      const tld = m[1].slice(m[1].lastIndexOf('.') + 1);
      if (tld.length === 2 || GTLDS.has(tld)) claimed.push(m[1]);
    }
    for (const domain of claimed) {
      const claimedDomain = getRootDomain(domain.replace(/\.$/, ''));
      if (claimedDomain !== actualDomain) return { claimedDomain, actualDomain };
    }
    return null;
  }

  /**
   * Detect Reply-To domain mismatch against the sender domain.
   * Checks every address in the value: RFC 5322 allows several in one
   * Reply-To, and many clients reply to all of them, so a same-domain address
   * first must not hide an off-domain one after it (#92). Addresses come from
   * parseAddressList(), and the first one whose root domain differs from the
   * sender's is returned.
   * When originalSenderEmail is provided (gated mailing-list forwarding), an
   * address on the original sender's root domain is not a mismatch either.
   * Fails closed: when parseAddressList() reports the value unreadable (an
   * unclosed quote, a comment, a token it rejects that holds an `@`, ...),
   * the result is a mismatch with `unreadable: true` and the fixed sentinel
   * '(unreadable)' in replyToEmail and replyToDomain; the sender-written value
   * goes only in `rawValue`: whitespace collapsed, control, format (bidi,
   * zero-width) and line/paragraph separator characters replaced with U+FFFD
   * so a tooltip cannot be visually reordered, then capped at 120
   * characters (`rawMax`). A value
   * with no address at all routes no reply and is not a mismatch.
   * Returns { replyToEmail, replyToDomain, senderDomain[, unreadable, rawValue] }
   * if mismatched, or null.
   */
  function detectReplyToMismatch(replyTo, senderEmail, originalSenderEmail) {
    if (!replyTo || !senderEmail) return null;
    const rawMax = 120;
    const senderDomain = getRootDomain(senderEmail.split('@')[1]);
    const originalDomain = originalSenderEmail && originalSenderEmail.includes('@')
      ? getRootDomain(originalSenderEmail.split('@')[1])
      : null;
    const report = {};
    const addresses = parseAddressList(replyTo, report);
    for (const { email } of addresses) {
      const replyToDomain = getRootDomain(email.split('@')[1]);
      if (replyToDomain === senderDomain) continue;
      if (originalDomain && replyToDomain === originalDomain) continue;
      return { replyToEmail: email, replyToDomain, senderDomain };
    }
    if (report.unreadable) {
      const flat = replyTo.replace(/\s+/g, ' ').trim().replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '\uFFFD');
      const rawValue = flat.length > rawMax ? `${flat.slice(0, rawMax)}\u2026` : flat;
      return { replyToEmail: '(unreadable)', replyToDomain: '(unreadable)', senderDomain, unreadable: true, rawValue };
    }
    return null;
  }

  /**
   * BCC and Reply-To checks from a fetchEmailHeaders() result. Header parsing
   * only (not AI), so the pills work when Gemini Nano is unavailable.
   * Returns computed values only, never raw header text, so it is safe to cache:
   * { origSender, isMailingList, listForwarded, recipientStatus: 'bcc'|'direct'|null, replyToMismatch }.
   * origSender (X-Original-Sender) is sender-controlled, and so are List-Id and
   * X-Google-Group-Id. listForwarded is true only for a Google Groups message
   * (X-Google-Group-Id in the raw header block) whose envelope (From) root
   * domain is googlegroups.com and passes DMARC in the topmost
   * Authentication-Results: only Google can pass DMARC for googlegroups.com,
   * so an attacker's own DMARC-passing domain never qualifies. A relay does
   * not prove authorship (anyone can post to a public group as a p=none
   * domain), so the topmost X-Original-Authentication-Results must also show
   * dmarc=pass with a header.from on the X-Original-Sender's root domain
   * (parseOriginalAuthDmarc()). Custom-domain
   * Groups cannot be told apart from that forgery and fail closed (the
   * envelope is scored, the claim is sent as unverified). Only when
   * listForwarded does the AI score origSender.
   */
  /** The only list relay whose DMARC pass lets X-Original-Sender be scored (#85). */
  const GOOGLE_GROUPS_RELAY_DOMAIN = 'googlegroups.com';

  function computeRecipientChecks(headerResult, envelopeEmail) {
    const headerBlock = headerResult.headers ? rawHeaderBlockOf(headerResult.headers) : '';
    let origSender = null;
    if (headerResult.authData?.originalSender) {
      origSender = headerResult.authData.originalSender;
    } else if (headerBlock) {
      const ml = parseMailingListHeaders(headerBlock);
      if (ml) origSender = ml.originalSender;
    }

    let recipientHeaders = null;
    if (headerResult.authData) {
      recipientHeaders = {
        to: headerResult.authData.toHeader || '',
        cc: headerResult.authData.ccHeader || '',
        bcc: headerResult.authData.bccHeader || '',
        deliveredTo: headerResult.authData.deliveredTo || '',
        isMailingList: headerResult.authData.isMailingList || false,
        googleGroup: headerResult.authData.googleGroup === true,
        replyTo: headerResult.authData.replyTo || '',
        replyToAll: Array.isArray(headerResult.authData.replyToAll) ? headerResult.authData.replyToAll : [],
      };
    } else if (headerBlock) {
      recipientHeaders = parseRecipientHeaders(headerBlock);
    }

    const isMailingList = !!(recipientHeaders && recipientHeaders.isMailingList);
    const envelopeHost = addressDomain(envelopeEmail);
    const envelopeDomain = envelopeHost ? getRootDomain(envelopeHost) : '';
    // The topmost Authentication-Results, resolved once for both list terms
    // (googlegroups.com and custom-domain ARC) so they agree on what
    // "envelope DMARC pass" means.
    const topAuth = origSender && recipientHeaders && recipientHeaders.googleGroup === true
      ? resolveAuthResults(headerResult)
      : null;
    const envelopeDmarcPass = !!(topAuth && topAuth.dmarc === 'pass');
    const rawBlock = headerResult.authData ? (headerResult.authData.rawHeaderBlock || '') : headerBlock;
    // Google relaying the post does not prove who wrote it: anyone can post
    // to a public group with a From they do not own (e.g. on a p=none
    // domain). The original sender counts only when Google's topmost
    // X-Original-Authentication-Results passed DMARC for its own domain.
    const origHost = addressDomain(origSender);
    const origAuth = envelopeDmarcPass && envelopeDomain === GOOGLE_GROUPS_RELAY_DOMAIN && origHost
      ? parseOriginalAuthDmarc(rawBlock)
      : null;
    const googleGroupsForwarded = !!(origAuth && origAuth.dmarc === 'pass' && origAuth.headerFrom
      && getRootDomain(origAuth.headerFrom) === getRootDomain(origHost));
    // Workspace custom-domain Group (#94): the envelope is the group's own
    // domain, so the googlegroups.com term above cannot apply. Gmail's topmost
    // Authentication-Results must carry an arc=pass whose original DMARC pass
    // is for X-Original-Sender's root domain, sealed by Google
    // (parseGoogleArcProof()). A separate term, so the googlegroups.com path
    // is unchanged.
    const arcProof = envelopeDmarcPass && origHost ? parseGoogleArcProof(rawBlock) : null;
    const customGroupForwarded = !!(arcProof && getRootDomain(arcProof.fromDomain) === getRootDomain(origHost));
    const listForwarded = googleGroupsForwarded || customGroupForwarded;

    // Reply-To mismatch is suppressed for mailing-list forwarding (origSender),
    // but only when listForwarded: a forged X-Original-Sender on the Reply-To
    // domain must not hide the mismatch.
    return {
      origSender,
      isMailingList,
      listForwarded,
      recipientStatus: detectBccStatus(recipientHeaders),
      replyToMismatch: detectAnyReplyToMismatch(recipientHeaders, envelopeEmail, listForwarded ? origSender : null),
    };
  }

  /**
   * Reply-To mismatch over every Reply-To header (replyToAll), falling back to
   * the single replyTo. A sender writes every Reply-To line, so a same-domain
   * one first must not hide an off-domain one below it, and every address in
   * each line is checked (detectReplyToMismatch()). Returns the first
   * mismatch, or null.
   */
  function detectAnyReplyToMismatch(recipientHeaders, senderEmail, originalSenderEmail) {
    if (!recipientHeaders) return null;
    const values = Array.isArray(recipientHeaders.replyToAll) && recipientHeaders.replyToAll.length
      ? recipientHeaders.replyToAll
      : [recipientHeaders.replyTo];
    for (const value of values) {
      const mismatch = detectReplyToMismatch(value, senderEmail, originalSenderEmail);
      if (mismatch) return mismatch;
    }
    return null;
  }

  // --- Verdict logic ---

  function getVerdict(authResults, info) {
    if (!authResults) return 'caution';
    const spf = authResults.spf;
    const dkim = authResults.dkim;
    const dmarc = authResults.dmarc;

    if (spf === 'pass' && dkim === 'pass' && dmarc === 'pass') return 'trusted';
    if (dmarc === 'fail' || dkim === 'fail') return 'dangerous';
    if (spf === 'fail' && dkim !== 'pass') return 'dangerous';
    return 'caution';
  }

  // --- Thread participants (issue #79) ---

  /**
   * Merge the print-view participant list with raw-header (view=om) auth.
   * printView:   [{ from: { name, email }, to: [...], cc: [...], date }]
   * rawMessages: [{ id, fromEmail, date, authResults }]; only the latest
   *              THREAD_MESSAGE_CAP by date are used; messages left unchecked
   *              show per row as "k of n checked" (classifyOrg).
   * A raw message counts toward a sender's `checks` only when it matches one of
   * that sender's print-view messages by address and Date to the minute.
   * Returns { senders, recipients, uniqueCount, unparsedCount, ambiguousCount }.
   */
  function buildThreadParticipants({ printView = [], rawMessages = [], userEmail = '' } = {}) {
    const me = String(userEmail || '').trim().toLowerCase();
    const norm = (email) => String(email || '').trim().toLowerCase();
    const minuteOf = (date) => {
      const t = date instanceof Date ? date.getTime() : Date.parse(date);
      return Number.isFinite(t) ? Math.floor(t / 60000) : null;
    };
    const person = (entry) => {
      const email = norm(entry && entry.email);
      const name = String((entry && entry.name) || '').trim();
      return { email, name, label: email === me ? 'You' : (name || email), isYou: email === me };
    };

    const senders = new Map();
    const sentMessages = []; // { email, minute, sender }
    let unparsedCount = 0;
    let ambiguousCount = 0;
    let recipientsUncheckedCount = 0;
    for (const msg of printView) {
      if (msg && msg.ambiguous) ambiguousCount++;
      if (msg && msg.recipientsUnchecked) recipientsUncheckedCount++;
      const from = person(msg && msg.from);
      if (!from.email) { unparsedCount++; continue; }
      let sender = senders.get(from.email);
      if (!sender) {
        sender = { ...from, sentCount: 0, checks: [], confirmedSent: 0 };
        senders.set(from.email, sender);
      } else if (!sender.name && from.name) {
        sender.name = from.name;
        if (!sender.isYou) sender.label = from.name;
      }
      sender.sentCount++;
      sentMessages.push({ email: from.email, minute: minuteOf(msg.date), sender, matched: false });
    }

    const recipients = new Map();
    for (const msg of printView) {
      for (const entry of [...((msg && msg.to) || []), ...((msg && msg.cc) || [])]) {
        const r = person(entry);
        if (!r.email || senders.has(r.email)) continue;
        const existing = recipients.get(r.email);
        if (!existing) recipients.set(r.email, r);
        else if (!existing.name && r.name) {
          existing.name = r.name;
          if (!existing.isYou) existing.label = r.name;
        }
      }
    }

    const dated = rawMessages
      .map(m => ({ m, t: minuteOf(m && m.date) }))
      .sort((a, b) => (b.t === null ? -Infinity : b.t) - (a.t === null ? -Infinity : a.t));
    const kept = dated.slice(0, THREAD_MESSAGE_CAP);
    // Print view shows Gmail's receive time with no offset (read as local
    // time); the raw Date is the sender's clock. Match the closest unmatched
    // message from the same address within MATCH_WINDOW minutes, then fall
    // back to the address alone when it has exactly one unmatched message.
    const MATCH_WINDOW = 2;
    // A message you sent (raw headers read, no Authentication-Results and no
    // Delivered-To: isSentByMeHeaders) adds no verdict. Anything else from
    // your address, including one whose auth could not be read, is checked:
    // a spoof can fail, and an unknown result stays "caution".
    const credit = (s, m) => {
      s.matched = true;
      if (s.sender.isYou && m.sentByMe === true) { s.sender.confirmedSent = (s.sender.confirmedSent || 0) + 1; return; }
      s.sender.checks.push(getVerdict(m.authResults || null));
    };
    const leftover = [];
    for (const { m, t } of kept) {
      const email = norm(m.fromEmail);
      let best = null;
      if (t !== null) {
        for (const s of sentMessages) {
          if (s.matched || s.email !== email || s.minute === null) continue;
          const delta = Math.abs(s.minute - t);
          if (delta <= MATCH_WINDOW && (!best || delta < Math.abs(best.minute - t))) best = s;
        }
      }
      if (best) credit(best, m);
      else leftover.push({ m, email });
    }
    for (const { m, email } of leftover) {
      const open = sentMessages.filter(s => !s.matched && s.email === email);
      if (open.length === 1) credit(open[0], m);
    }

    return {
      senders: [...senders.values()],
      recipients: [...recipients.values()],
      uniqueCount: senders.size + recipients.size,
      unparsedCount,
      ambiguousCount,
      recipientsUncheckedCount,
    };
  }

  /**
   * Neutral row when Gmail's To/Cc labels were not recognized (localized UI),
   * or null. State `recipients-unchecked` is not a review warning and not in
   * renderPeople's problem set; it counts as "not checked" on the chip.
   */
  function recipientsUncheckedRow(participants) {
    const n = (participants && participants.recipientsUncheckedCount) || 0;
    if (n <= 0) return null;
    return {
      domain: 'Recipients not checked',
      isOwn: false,
      senders: [],
      recipients: [],
      state: 'recipients-unchecked',
      facts: ["Gmail's To/Cc labels were not recognized (non-English Gmail)"],
    };
  }

  /**
   * Warning row for print-view messages whose sender could not be read, or
   * whose To/Cc list was ambiguous (fail closed); null when all parsed. It counts as a problem
   * row: the chip turns amber and the INTRO line is suppressed.
   */
  function unreadableSenderRow(participants) {
    const n = (participants && participants.unparsedCount) || 0;
    const a = (participants && participants.ambiguousCount) || 0;
    if (n <= 0 && a <= 0) return null;
    const facts = [];
    if (n > 0) facts.push(`${n} message${n === 1 ? '' : 's'} with a sender that could not be read`);
    if (a > 0) facts.push(`${a} recipient list${a === 1 ? '' : 's'} could not be read unambiguously`);
    return {
      domain: n > 0 ? 'Unreadable sender' : 'Unreadable recipients',
      isOwn: false,
      senders: [],
      recipients: [],
      unreadable: true,
      state: 'unverified-sender',
      facts,
    };
  }

  /**
   * Group buildThreadParticipants() output by root domain.
   * Returns [{ domain, isOwn, senders, recipients }]. isOwn marks the signed-in
   * account's root domain, except a consumer mail provider (gmail.com,
   * outlook.com, ...): other people there are strangers, not your org, so that
   * row is classified and checked like any other org.
   */
  function groupByOrg(participants, userEmail) {
    const domainOf = (email) => {
      const at = String(email || '').lastIndexOf('@');
      return at === -1 ? '' : getRootDomain(email.slice(at + 1));
    };
    const ownDomain = domainOf(String(userEmail || '').trim().toLowerCase());
    const ownIsOrg = !!ownDomain && !CONSUMER_MAIL_DOMAINS.has(ownDomain);
    const orgs = new Map();
    const orgFor = (email) => {
      const domain = domainOf(email);
      if (!domain) return null;
      if (!orgs.has(domain)) orgs.set(domain, { domain, isOwn: ownIsOrg && domain === ownDomain, senders: [], recipients: [] });
      return orgs.get(domain);
    };
    for (const s of (participants && participants.senders) || []) {
      const org = orgFor(s.email);
      if (org) org.senders.push(s);
    }
    for (const r of (participants && participants.recipients) || []) {
      const org = orgFor(r.email);
      if (org) org.recipients.push(r);
    }
    return [...orgs.values()];
  }

  /**
   * True when an org row gets the To/Cc-only domain checks (MX, lookalike,
   * display-name): not your own org, and nobody but you sent from it. On a
   * consumer-provider account your provider's row qualifies, so a stranger
   * CC'd there is still name-checked.
   */
  function orgNeedsDomainChecks(org) {
    if (!org || org.isOwn) return false;
    return !(org.senders || []).some(s => !s.isYou);
  }

  /**
   * Classify one org row. `checks` holds the To/Cc-only domain checks:
   * { acceptsMail: true|false|null, lookalikeOf, nameMismatches: [email] }.
   * Returns { state, facts } with state one of 'verified', 'failed',
   * 'sender-unchecked', 'unverified-sender', 'domain-only', 'flagged', 'own'.
   * Failed and caution senders outrank `own`, so a spoofed own-domain message
   * (a common BEC vector) still shows as a problem row.
   */
  function classifyOrg(org, checks) {
    const c = checks || {};
    const senders = (org && org.senders) || [];
    const verdicts = senders.flatMap(s => s.checks || []);
    const sentTotal = senders.reduce((n, s) => n + (s.sentCount || 0), 0);

    if (verdicts.includes('dangerous')) return { state: 'failed', facts: ['auth failed'] };
    if (verdicts.includes('caution')) {
      return { state: 'unverified-sender', facts: org && org.isOwn ? ['your org', 'auth incomplete'] : ['auth incomplete'] };
    }
    if (org && org.isOwn) {
      // Same partial-check rule as other orgs: an unchecked own-domain message
      // could be a spoof.
      // Your own messages count too: each must be checked or confirmed sent
      // (isSentByMeHeaders), since a collapsed one could spoof your address.
      const checked = senders.reduce((n, s) => n + (s.checks || []).length + (s.isYou ? (s.confirmedSent || 0) : 0), 0);
      const total = senders.reduce((n, s) => n + (s.sentCount || 0), 0);
      if (checked < total) {
        return { state: 'sender-unchecked', facts: ['your org', `${checked} of ${total} checked`] };
      }
      return { state: 'own', facts: ['your org'] };
    }
    // Your confirmed-sent messages (consumer-provider account, where your
    // domain is not isOwn) count as checked, like in the own-org branch.
    const confirmed = senders.reduce((n, s) => n + (s.isYou ? (s.confirmedSent || 0) : 0), 0);
    const checkedTotal = verdicts.length + confirmed;
    const onlyYou = senders.length > 0 && senders.every(s => s.isYou);
    if (onlyYou) {
      if (checkedTotal < sentTotal) {
        return { state: 'sender-unchecked', facts: [`${checkedTotal} of ${sentTotal} checked`] };
      }
      // Fully accounted for: judge the row by its To/Cc people below.
    } else if (verdicts.length > 0) {
      // Partly checked: an unchecked (collapsed) message from the same address
      // could be a spoof, so the row is not green 'verified'.
      if (checkedTotal < sentTotal) {
        return { state: 'sender-unchecked', facts: ['DMARC pass', `${checkedTotal} of ${sentTotal} checked`] };
      }
      return { state: 'verified', facts: ['DMARC pass'] };
    } else if (senders.length > 0) {
      return { state: 'sender-unchecked', facts: [`sent ${sentTotal} · open a message to verify`] };
    }

    const flags = [];
    if (c.lookalikeOf) flags.push(`looks like ${c.lookalikeOf}`);
    if (c.acceptsMail === false) flags.push("doesn't accept mail");
    if (Array.isArray(c.nameMismatches) && c.nameMismatches.length > 0) flags.push("name doesn't match address");
    if (flags.length > 0) return { state: 'flagged', facts: flags };
    if (onlyYou && !((org && org.recipients) || []).length) return { state: 'own', facts: ['you'] };
    return { state: 'domain-only', facts: ['CC only'] };
  }

  // --- Thread participants UI: chip, org list, INTRO line ---

  /** Strip chip in its loading state ("Checking people…"). */
  function createPeopleChip() {
    const chip = document.createElement('span');
    chip.classList.add('gsi-people-chip', 'gsi-people-chip-loading');
    chip.setAttribute('role', 'button');
    chip.tabIndex = 0;
    chip.title = 'Everyone on this thread, grouped by organization';
    chip.textContent = 'Checking people…';
    return chip;
  }

  /** Empty org list, hidden until renderPeople() fills it. */
  function createPeopleList() {
    const list = document.createElement('div');
    list.classList.add('gsi-people-list');
    list.hidden = true;
    return list;
  }

  /** True when any people row is failed, unverified-sender or flagged (a review warning). */
  function peopleRowsWarning(rows) {
    if (!Array.isArray(rows)) return false;
    return rows.some(r => !!r && (r.state === 'failed' || r.state === 'unverified-sender' || r.state === 'flagged'));
  }

  /**
   * Thread context for the AI request (`gsi-analyze-email` data.thread):
   * verified rows → verifiedSenders [{ domain, count }] (count = messages
   * sent; other orgs only, and only when 2+ orgs sent messages), flagged rows
   * → flagged [{ domain, lookalikeOf, noMail, nameMismatch }] (structured
   * flags, never free text). Returns null when neither list has entries.
   */
  function buildAiThreadContext(rows, ownSenderDomains = []) {
    if (!Array.isArray(rows)) return null;
    // Only OTHER orgs count as verified thread senders: the open message's own
    // sender domain is never listed (a single DMARC-passing phish must not
    // exempt itself), and the list is sent only when 2+ orgs sent messages.
    const own = new Set((ownSenderDomains || []).filter(Boolean).map(d => String(d).toLowerCase()));
    const senderOrgs = rows.filter(r => r && !r.unreadable && (r.senders || []).length > 0);
    const verifiedSenders = senderOrgs.length < 2 ? [] : rows
      .filter(r => r && r.state === 'verified' && r.domain && !own.has(r.domain))
      .map(r => ({ domain: r.domain, count: (r.senders || []).reduce((n, x) => n + (x.sentCount || 0), 0) || 1 }));
    const flagged = rows
      .filter(r => r && r.state === 'flagged' && r.domain)
      .map(r => {
        const c = r.checks || {};
        return {
          domain: r.domain,
          lookalikeOf: c.lookalikeOf || null,
          noMail: c.acceptsMail === false,
          nameMismatch: Array.isArray(c.nameMismatches) && c.nameMismatches.length > 0,
        };
      });
    return verifiedSenders.length || flagged.length ? { verifiedSenders, flagged } : null;
  }

  /**
   * Render the chip state/text and rebuild the org rows (one per root domain).
   * Collapsed by default; failed / unverified-sender / flagged rows show
   * without a click. Clicking the chip toggles all rows. DOM is built with
   * createElement/textContent only.
   */
  function renderPeople(chip, list, { rows = [], uniqueCount } = {}) {
    const PROBLEM = ['failed', 'unverified-sender', 'flagged'];
    const ICONS = {
      verified: '✓', own: '✓', failed: '✗',
      'sender-unchecked': '○', 'domain-only': '○', 'recipients-unchecked': '○',
      'unverified-sender': '⚠', flagged: '⚠',
    };
    const count = Number.isFinite(uniqueCount) ? uniqueCount
      : rows.reduce((n, r) => n + (r.senders || []).length + (r.recipients || []).length, 0);
    const countOf = (states) => rows.filter(r => states.includes(r.state)).length;
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const failedN = countOf(['failed']);
    const warnN = countOf(['flagged', 'unverified-sender']);
    const uncheckedN = countOf(['sender-unchecked', 'recipients-unchecked']);

    chip.classList.remove('gsi-people-chip-loading', 'gsi-people-chip-ok', 'gsi-people-chip-neutral', 'gsi-people-chip-warn', 'gsi-people-chip-fail');
    let label;
    if (failedN > 0) {
      chip.classList.add('gsi-people-chip-fail');
      label = `${plural(count, 'person', 'people')} · ${failedN} failed`;
    } else if (warnN > 0) {
      chip.classList.add('gsi-people-chip-warn');
      label = `${plural(count, 'person', 'people')} · ${warnN} to check`;
    } else {
      // Recipients not checked (localized Gmail): neutral grey, never the blue ok.
      chip.classList.add(countOf(['recipients-unchecked']) > 0 ? 'gsi-people-chip-neutral' : 'gsi-people-chip-ok');
      label = `${plural(count, 'person', 'people')} · ${plural(rows.length, 'org', 'orgs')} · `
        + (uncheckedN > 0 ? `${uncheckedN} not checked` : 'all checks pass');
    }
    // The chip may be truncated with an ellipsis in a narrow strip, so the
    // tooltip always carries the full participant text.
    chip.title = label;

    while (list.firstChild) list.removeChild(list.firstChild);
    for (const row of rows) {
      const el = document.createElement('div');
      el.classList.add('gsi-people-row');
      el.dataset.state = row.state || '';

      const status = document.createElement('span');
      status.classList.add('gsi-people-status');
      status.textContent = ICONS[row.state] || '○';
      el.appendChild(status);

      const domain = document.createElement('span');
      domain.classList.add('gsi-people-domain');
      domain.textContent = row.domain || '';
      el.appendChild(domain);

      const names = document.createElement('span');
      names.classList.add('gsi-people-names');
      const people = [
        ...(row.senders || []).map(s => ({ ...s, sent: s.sentCount || 0 })),
        ...(row.recipients || []).map(r => ({ ...r, sent: 0 })),
      ];
      people.forEach((person, i) => {
        if (i > 0) names.appendChild(document.createTextNode(', '));
        const name = document.createElement('span');
        name.classList.add('gsi-people-name');
        name.title = person.email || '';
        const text = person.isYou ? 'You' : (person.label || person.name || person.email || '');
        name.textContent = person.sent > 0 ? `${text} · sent ${person.sent}` : text;
        names.appendChild(name);
      });
      el.appendChild(names);

      const facts = document.createElement('span');
      facts.classList.add('gsi-people-facts');
      facts.textContent = (row.facts || []).join(' · ');
      el.appendChild(facts);

      list.appendChild(el);
    }

    const apply = () => {
      const expanded = chip.dataset.gsiExpanded === 'true';
      let visible = 0;
      for (const el of list.querySelectorAll('.gsi-people-row')) {
        const show = expanded || PROBLEM.includes(el.dataset.state);
        el.hidden = !show;
        if (show) visible++;
      }
      list.hidden = visible === 0;
      chip.textContent = `${label} ${expanded ? '▲' : '▼'}`;
      chip.setAttribute('aria-expanded', String(expanded));
    };
    const toggle = () => {
      chip.dataset.gsiExpanded = chip.dataset.gsiExpanded === 'true' ? 'false' : 'true';
      apply();
    };
    // Property handlers (not addEventListener) so re-renders never stack them.
    chip.onclick = (e) => { e.stopPropagation(); toggle(); };
    chip.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    };
    apply();
  }

  /**
   * INTRO line text, or null. Shown only when no row failed, every message
   * each sender sent was checked and trusted, and verified senders come from
   * 2+ orgs.
   */
  function introLineText(rows, openerDomain) {
    const list = rows || [];
    // Recipients not checked (localized Gmail) also suppresses INTRO: the
    // thread was not fully checked, so it must not read as all clear.
    if (peopleRowsWarning(list) || list.some(r => r.unreadable || r.state === 'recipients-unchecked')) return null;
    const senderOrgs = list.filter(r => (r.senders || []).length > 0);
    const allVerified = (r) => {
      // Your own sent messages cannot be authenticated and are not a risk:
      // they never block INTRO. An org whose only sender is you counts as
      // verified when it is your own org.
      const covered = (s) => (s.checks || []).length + (s.isYou ? (s.confirmedSent || 0) : 0) >= (s.sentCount || 0);
      if (!r.senders.every(covered)) return false;
      const verdicts = r.senders.flatMap(s => s.checks || []);
      if (!verdicts.every(v => v === 'trusted')) return false;
      const others = r.senders.filter(s => !s.isYou);
      // Only you sent from this domain (your own org, or your consumer
      // provider's row): every message is covered and trusted.
      if (!others.length) return true;
      // Deliberate guard: `covered` already implies this for every sender
      // with sentCount >= 1 (all print-view senders today). It keeps a row
      // whose sentCount is missing or 0 from counting as verified with no
      // authentication result at all.
      return others.every(s => (s.checks || []).length > 0);
    };
    if (senderOrgs.length < 2 || !senderOrgs.every(allVerified)) return null;
    const others = senderOrgs.map(r => r.domain).filter(d => d && d !== openerDomain);
    if (!others.length) return null;
    const n = others.length;
    return `Replies come from ${n} other org${n === 1 ? '' : 's'} (${others.join(', ')}). All senders verified.`;
  }

  /**
   * Put the INTRO tag and text in the AI line slot. Only while the AI verdict
   * is Ok or AI is unavailable (null); a Caution/Reject result keeps the slot.
   * Returns true when the line was rendered.
   */
  function renderIntroLine(aiLine, text, aiVerdict) {
    if (!aiLine || !text) return false;
    if (aiVerdict !== 'Ok' && aiVerdict !== null && aiVerdict !== undefined) return false;
    let lineText = aiLine.querySelector('.gsi-ai-line-text');
    if (!lineText) {
      lineText = document.createElement('span');
      lineText.classList.add('gsi-ai-line-text');
      aiLine.appendChild(lineText);
    }
    lineText.classList.remove('gsi-ai-line-loading');
    // Keep what the AI line showed, so clearIntroLine() can put it back.
    if (!lineText.querySelector('.gsi-intro-tag')) {
      aiLine.gsiPreIntro = { nodes: [...lineText.childNodes], display: aiLine.style.display, hidden: aiLine.hidden };
    }
    while (lineText.firstChild) lineText.removeChild(lineText.firstChild);
    const tag = document.createElement('span');
    tag.classList.add('gsi-intro-tag');
    tag.textContent = 'INTRO';
    lineText.appendChild(tag);
    lineText.appendChild(document.createTextNode(' ' + text));
    aiLine.hidden = false;
    aiLine.style.display = '';
    return true;
  }

  /**
   * What the INTRO line should do now: 'clear' (no INTRO text), 'render'
   * (AI finished with Ok, or AI is unavailable), or 'wait'. AI unavailability
   * comes from the explicit bannerState.aiUnavailable flag, never from the AI
   * line's display, which renderIntroLine() itself changes.
   */
  function introLineAction({ introText, aiDone, aiVerdict, aiUnavailable } = {}) {
    if (!introText) return 'clear';
    if (!aiDone) return 'wait';
    if (aiVerdict === 'Ok') return 'render';
    if (aiVerdict === null && aiUnavailable === true) return 'render';
    return 'wait';
  }

  /**
   * Undo renderIntroLine(): put back the AI line content (and hidden state)
   * it replaced. Used when introText goes null after a recompute. Returns
   * true when an INTRO line was showing.
   */
  function clearIntroLine(aiLine) {
    const lineText = aiLine && aiLine.querySelector('.gsi-ai-line-text');
    if (!lineText || !lineText.querySelector('.gsi-intro-tag')) return false;
    const saved = aiLine.gsiPreIntro || { nodes: [], display: 'none', hidden: false };
    while (lineText.firstChild) lineText.removeChild(lineText.firstChild);
    for (const node of saved.nodes) lineText.appendChild(node);
    aiLine.style.display = saved.display;
    aiLine.hidden = saved.hidden;
    aiLine.gsiPreIntro = null;
    return true;
  }

  // --- Strip pill helpers ---

  function createPill(label, state, isVerdict = false) {
    const pill = document.createElement('span');
    pill.classList.add('gsi-pill');
    if (isVerdict) pill.classList.add('gsi-pill-verdict');
    pill.textContent = state === 'loading' ? (isVerdict ? 'Checking' : label) : label;
    pill.dataset.check = label;
    updatePillState(pill, state, label, isVerdict);
    return pill;
  }

  function updatePillState(pill, state, label, isVerdict = false) {
    pill.classList.remove('gsi-pill-pass', 'gsi-pill-fail', 'gsi-pill-loading',
      'gsi-pill-trusted', 'gsi-pill-caution', 'gsi-pill-dangerous');
    if (isVerdict) {
      const cls = { trusted: 'gsi-pill-trusted', caution: 'gsi-pill-caution', dangerous: 'gsi-pill-dangerous' };
      pill.classList.add(cls[state] || 'gsi-pill-loading');
      pill.textContent = state === 'loading' ? 'Checking' : state.charAt(0).toUpperCase() + state.slice(1);
    } else {
      if (state === 'pass') {
        pill.classList.add('gsi-pill-pass');
        pill.textContent = label + ' \u2713';
      } else if (state === 'fail' || state === 'softfail') {
        pill.classList.add('gsi-pill-fail');
        pill.textContent = label + ' \u2717';
      } else {
        pill.classList.add('gsi-pill-loading');
        pill.textContent = label;
      }
    }
  }

  function updateVerdictPill(pill, verdict) {
    updatePillState(pill, verdict, '', true);
  }

  function updateGeminiColor(icon, verdict) {
    icon.classList.remove('gsi-gemini-ok', 'gsi-gemini-caution', 'gsi-gemini-reject', 'gsi-gemini-neutral');
    const map = { trusted: 'gsi-gemini-ok', caution: 'gsi-gemini-caution', dangerous: 'gsi-gemini-reject' };
    icon.classList.add(map[verdict] || 'gsi-gemini-neutral');
  }

  function createSparkleSvg(size, fill) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 28 28');
    svg.setAttribute('fill', 'none');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M14 0C14 7.732 20.268 14 28 14C20.268 14 14 20.268 14 28C14 20.268 7.732 14 0 14C7.732 14 14 7.732 14 0Z');
    path.setAttribute('fill', fill);
    svg.appendChild(path);
    svg.style.flexShrink = '0';
    return svg;
  }

  function createGeminiIcon() {
    const geminiIcon = document.createElement('span');
    geminiIcon.classList.add('gsi-gemini-icon');
    geminiIcon.title = 'AI analysis by Gemini Nano';
    geminiIcon.appendChild(createSparkleSvg(14, 'currentColor'));
    return geminiIcon;
  }

  // --- Thread participants: data pipeline (issue #79) ---

  /**
   * Fetch the print-view participant list via page-fetch.js (MAIN world,
   * same-origin). Resolves to { participants } or { error } (THREAD_FETCH_TIMEOUT_MS).
   */
  const THREAD_FETCH_TIMEOUT_MS = 10000;
  // How long the AI request waits for the people pass's thread context: the
  // print-view timeout plus a margin for the header and MX lookups after it.
  const PEOPLE_CONTEXT_WAIT_MS = THREAD_FETCH_TIMEOUT_MS + 2000;
  function fetchThreadParticipantsViaPage(threadPermId) {
    return new Promise((resolve) => {
      const requestId = ++headerRequestId;
      pendingThreadRequests.set(requestId, resolve);
      window.postMessage({ type: 'gsi-fetch-thread-participants', threadPermId, requestId }, window.location.origin);
      setTimeout(() => {
        if (pendingThreadRequests.has(requestId)) {
          pendingThreadRequests.delete(requestId);
          resolve({ error: 'timeout' });
        }
      }, THREAD_FETCH_TIMEOUT_MS);
    });
  }

  /** Background MX check for a To/Cc-only root domain → true | false | null. */
  function requestDomainCheck(domain, ownDomain) {
    if (!contextValid) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ action: 'checkDomain', domain, ownDomain }, (resp) => {
          if (chrome.runtime.lastError || !resp || resp.error) {
            if (!isContextValid()) invalidateContext();
            resolve(null);
          } else {
            resolve(typeof resp.acceptsMail === 'boolean' ? resp.acceptsMail : null);
          }
        });
      } catch (_) {
        invalidateContext();
        resolve(null);
      }
    });
  }

  /**
   * True only when this fetch's raw header block was read and shows a message
   * you sent rather than one you received: no Authentication-Results and no
   * Delivered-To header (Gmail adds both to every inbound message). A fetch
   * error, a missing header block (HTML path without the raw <pre>) or any
   * inbound marker gives false, so a missing auth result stays "caution".
   * Only the header block (rawHeaderBlockOf(): up to the first empty line) is read.
   */
  function isSentByMeHeaders(result) {
    if (!result || result.error) return false;
    const text = typeof result.headers === 'string' && result.headers
      ? result.headers
      : (result.authData && typeof result.authData.rawHeaderBlock === 'string' ? result.authData.rawHeaderBlock : '');
    if (!text.trim()) return false;
    const block = rawHeaderBlockOf(text);
    const lines = block.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
    return !lines.some(l => /^(authentication-results|delivered-to)\s*:/i.test(l));
  }

  /**
   * Turn a fetchEmailHeaders() result into the raw-message shape
   * buildThreadParticipants() expects. From/Date come only from the raw
   * header block (never the summary table or body).
   * Returns { id, fromEmail, date, authResults, sentByMe } or null; `date`
   * is '' when no Date header parses (the record is still kept).
   */
  function threadRawMessage(id, result) {
    if (!result || result.error) return null;
    let fromValue = '';
    if (result.headers) {
      const rh = parseRecipientHeaders(rawHeaderBlockOf(result.headers)) || {};
      fromValue = rh.from || '';
    } else if (result.authData) {
      fromValue = result.authData.fromHeader || '';
    }
    const from = parseAddressList(fromValue)[0];
    // Same Date choice as detectTimestampAnomaly(): the oldest parseable one,
    // so a prepended unsigned Date is treated the same way everywhere.
    const date = analyzeTimestamps(getTimestampHeaders(result).dates, []).sentTime || '';
    // A readable From with no Date still counts: it is matched by address
    // when unambiguous, so its auth (or caution) is not silently dropped.
    if (!from) return null;
    const parsed = resolveAuthResults(result);
    let authResults = null;
    if (parsed) {
      const { spf, dkim, dmarc, gatewaySpf } = parsed;
      authResults = { spf, dkim, dmarc, gatewaySpf };
    }
    return { id, fromEmail: from.email, date, authResults, sentByMe: isSentByMeHeaders(result) };
  }

  /**
   * The signed-in Gmail account address, read from Gmail's own page chrome and
   * never from message headers (a sender can write any Delivered-To). First
   * the Google Account button's aria-label ("Google Account: Name (address)"),
   * skipping anything inside a message body; then the tab title, which ends
   * "<subject> - <account> - Gmail", so only the address right before the
   * final " - " segment counts. Returns '' when unknown.
   */
  function getAccountEmail(doc = document) {
    const ADDR = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
    for (const el of doc.querySelectorAll('[aria-label^="Google Account"]')) {
      if (el.closest('.a3s, .ii, .adn')) continue;
      const found = String(el.getAttribute('aria-label') || '').match(ADDR);
      if (found) return found[found.length - 1].toLowerCase();
    }
    const m = String(doc.title || '').match(/ - ([a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+) - [^@]*$/i);
    return m ? m[1].toLowerCase() : '';
  }

  /** Print-view dates read like "Mon, Dec 28, 2026 at 10:15 AM": make them parseable. */
  function normalizePrintViewDate(value) {
    return String(value || '')
      .replace(/[  ]/g, ' ')
      .replace(/\s+at\s+/i, ' ')
      .replace(/\s*\([^)]*\)\s*$/, '')
      .trim();
  }

  /**
   * Check everyone on the open thread and render the people chip and rows.
   * Participants come from the print view (header rows only); auth comes from
   * view=om for the latest message, the first message, and any message the
   * user expands (expandedMessageChecks, fed by the MutationObserver). Never
   * expands a message. To/Cc-only domains get MX, lookalike and display-name
   * checks. Computed rows are cached in threadCache.
   * @param {{chip: HTMLElement, list: HTMLElement}} people
   * @param {Object} bannerState - gets `peopleRows`, `introText` and
   *   `peopleSettled` (resolves once the fresh pass finished or failed, so the
   *   AI request can carry thread context); calls `onPeople()`
   */
  function checkThreadParticipants(people, bannerState) {
    if (!people || !people.chip || !people.list) return;
    const { chip, list } = people;
    let settlePeople = () => {};
    if (bannerState) {
      // The review prompt waits for this pass (people-pending), so a late
      // flagged row cannot arrive after the tab's one ask was used up.
      bannerState.peopleDone = false;
      bannerState.peopleSettled = new Promise((resolve) => {
        settlePeople = () => {
          resolve();
          if (bannerState.peopleDone) return;
          bannerState.peopleDone = true;
          if (typeof bannerState.onVerdict === 'function') bannerState.onVerdict();
        };
      });
    }
    const subject = document.querySelector('h2.hP');
    const threadPermId = subject ? subject.getAttribute('data-thread-perm-id') : null;
    const hide = () => { chip.style.display = 'none'; list.hidden = true; };
    if (!threadPermId) { hide(); settlePeople(); return; }

    let published = false;
    const publish = (rows, uniqueCount, openerDomain) => {
      if (!chip.isConnected) return;
      published = true;
      chip.style.display = '';
      renderPeople(chip, list, { rows, uniqueCount });
      if (bannerState) {
        bannerState.peopleRows = rows;
        // Cached rows carry no opener domain: the INTRO line waits for the fresh pass.
        bannerState.introText = openerDomain === null ? null : introLineText(rows, openerDomain);
        // Failed / unverified-sender / flagged rows are review warnings, like DELAYED.
        bannerState.peopleWarning = false;
        if (peopleRowsWarning(rows)) {
          bannerState.peopleWarning = true;
          noteReviewWarning();
        }
        if (typeof bannerState.onPeople === 'function') bannerState.onPeople();
        if (typeof bannerState.onVerdict === 'function') bannerState.onVerdict();
      }
    };

    const cachedIds = getThreadMessageIds().ids;
    const cached = getThreadRows(threadCache, cachedIds);
    if (cached) publish(cached, undefined, null);

    let printView = null;
    const domainChecks = new Map(); // root domain → Promise<boolean|null>

    const recompute = async () => {
      if (!printView || !chip.isConnected) return;
      // Thread ids as of this pass: MX lookups are awaited below, and the user
      // may open another thread meanwhile, so the live document cannot be
      // read again for the cache key.
      const threadIds = getThreadMessageIds().ids;
      const rawMessages = [...expandedMessageChecks.results.entries()]
        .map(([id, result]) => threadRawMessage(id, result))
        .filter(Boolean);
      // Own identity comes from the Gmail account, never from Delivered-To.
      const userEmail = getAccountEmail();
      const ownDomain = userEmail ? getRootDomain(userEmail.split('@').pop()) : '';
      const participants = buildThreadParticipants({ printView, rawMessages, userEmail });
      const orgs = groupByOrg(participants, userEmail);
      const references = orgs.filter(o => o.isOwn || o.senders.length > 0).map(o => o.domain);
      if (ownDomain && !references.includes(ownDomain)) references.push(ownDomain);

      const checksByDomain = {};
      await Promise.all(orgs.map(async (org) => {
        if (!orgNeedsDomainChecks(org)) return;
        // Unknown identity: any CC domain could be your own, so no MX lookups.
        // Your own (consumer-provider) domain is never looked up.
        // At most THREAD_MESSAGE_CAP domains per thread; the rest stay unknown
        // (null), which is never flagged.
        if (ownDomain && org.domain !== ownDomain && !domainChecks.has(org.domain) && domainChecks.size < THREAD_MESSAGE_CAP) {
          domainChecks.set(org.domain, requestDomainCheck(org.domain, ownDomain));
        }
        const lookalike = findLookalike(org.domain, references.filter(d => d !== org.domain));
        checksByDomain[org.domain] = {
          acceptsMail: ownDomain && domainChecks.has(org.domain) ? await domainChecks.get(org.domain) : null,
          lookalikeOf: lookalike ? lookalike.lookalikeOf : null,
          nameMismatches: org.recipients.filter(r => displayNameMismatch(r.name, r.email)).map(r => r.email),
        };
      }));

      const rows = orgs.map(org => ({
        ...org, ...classifyOrg(org, checksByDomain[org.domain]), checks: checksByDomain[org.domain] || null,
      }));
      const unreadable = unreadableSenderRow(participants);
      if (unreadable) rows.push(unreadable);
      const recipientsUnchecked = recipientsUncheckedRow(participants);
      if (recipientsUnchecked) rows.push(recipientsUnchecked);
      const opener = printView[0] && printView[0].from && printView[0].from.email;
      const openerDomain = opener && opener.includes('@') ? getRootDomain(opener.split('@').pop().toLowerCase()) : '';
      // Navigated away while lookups were pending: drop this pass.
      if (!chip.isConnected) return;
      setThreadRows(threadCache, threadIds, rows);
      publish(rows, participants.uniqueCount, openerDomain);
    };

    // A failed pass is logged (console.debug, like the review-prompt skips).
    // Rows already shown (cached or an earlier pass) stay; with none, the chip
    // is hidden instead of reading "Checking people…" for good.
    const onPassError = (err) => {
      console.debug('[GSI people] participants pass failed: ' + (err && err.message ? err.message : String(err)));
      if (!published && chip.isConnected) hide();
    };

    (async () => {
      // Re-render when the user expands a message and its raw headers arrive.
      expandedMessageChecks.onChecked = () => { recompute().catch(onPassError); };
      const pendingRaw = checkExpandedMessages(expandedMessageChecks, document, fetchEmailHeaders);
      const [pv] = await Promise.all([fetchThreadParticipantsViaPage(threadPermId), pendingRaw]);
      if (!chip.isConnected) return;
      if (pv.error || !pv.participants.length) {
        if (!cached) hide();
        return;
      }
      printView = pv.participants.map(m => ({ ...m, date: normalizePrintViewDate(m.date) }));
      await recompute();
    })().catch(onPassError).finally(() => settlePeople());
  }

  // --- Logo source labels for details panel ---
  const SOURCE_DETAIL_LABELS = {
    bimi_full: 'BIMI (full domain)',
    bimi_root: 'BIMI (root domain)',
    bimi: 'BIMI',
    favicon_sub: 'Favicon (subdomain)',
    favicon_root: 'Favicon (root domain)',
    favicon: 'Favicon',
    unknown: 'Unknown (fallback)',
  };

  /**
   * Fetch auth results and update strip pills + details panel.
   * @param {Object} pills - { spf, dkim, dmarc, verdict } pill elements in the strip
   * @param {HTMLElement} geminiIcon - sparkle icon to color by verdict
   * @param {HTMLElement} detailsSecSection - security section in details panel to populate
   * @param {Object} info - sender info from background
   * @param {string} envelopeEmail - envelope sender email
   * @param {Object} bannerState - shared state for logo/auth coordination
   */
  function createSecuritySection(pills, geminiIcon, info, envelopeEmail, bannerState) {
    const finish = (verdictKey) => {
      if (bannerState) bannerState.authVerdict = verdictKey;
      updateVerdictPill(pills.verdict, verdictKey);
      updateGeminiColor(geminiIcon, verdictKey);
      if (verdictKey === 'caution' || verdictKey === 'dangerous') noteReviewWarning();
      if (bannerState && typeof bannerState.onVerdict === 'function') bannerState.onVerdict();
    };

    // Everyone on the thread, not only the open message's sender (not gated on AI)
    if (pills.people) checkThreadParticipants(pills.people, bannerState);

    // BCC / Reply-To results for the AI request; resolves null when headers are unavailable
    let resolveRecipientChecks;
    const recipientChecks = new Promise((resolve) => { resolveRecipientChecks = resolve; });
    if (bannerState) bannerState.recipientChecks = recipientChecks;

    let appliedChecks = null;
    const applyRecipientChecks = (checks) => {
      appliedChecks = checks || null;
      if (checks && checks.recipientStatus === 'bcc' && pills.bcc) {
        pills.bcc.style.display = '';
      }
      const mismatch = checks && checks.replyToMismatch;
      if (mismatch && pills.replyTo) {
        pills.replyTo.style.display = '';
        pills.replyTo.title = mismatch.unreadable
          ? `Reply-To list could not be read: ${mismatch.rawValue || ''}. Replies may go to a domain other than the sender's (${mismatch.senderDomain})`
          : `Replies go to ${mismatch.replyToEmail} (${mismatch.replyToDomain}) instead of sender (${mismatch.senderDomain})`;
      }
      resolveRecipientChecks(checks || null);
    };

    (async () => {
      const msgResult = getMessageId(envelopeEmail);
      if (!msgResult) {
        finish('caution');
        return;
      }

      const { id: messageId } = msgResult;
      let authResults = securityCache.get(messageId);
      let timestampAnomaly = authResults ? authResults.timestampAnomaly : null;
      if (authResults) {
        applyRecipientChecks(authResults.recipientChecks);
      } else {
        const result = await fetchEmailHeaders(messageId);
        if (result.error) {
          finish('caution');
          return;
        }
        const checks = computeRecipientChecks(result, envelopeEmail);
        applyRecipientChecks(checks);
        const ts = getTimestampHeaders(result);
        timestampAnomaly = detectTimestampAnomaly(ts.dates, ts.received);
        const parsed = resolveAuthResults(result);
        if (parsed) {
          // Copy: fetchEmailHeaders shares one result across concurrent callers,
          // and the cache keeps only computed results, never the raw header text
          const { rawHeaderBlock, rawHeaderLines, ...computed } = parsed;
          computed.timestampAnomaly = timestampAnomaly;
          computed.recipientChecks = checks;
          authResults = computed;
          securityCache.set(messageId, authResults);
        } else {
          authResults = parsed;
        }
      }

      if (timestampAnomaly && pills.timestamp) {
        pills.timestamp.textContent = `DELAYED ${formatDelay(timestampAnomaly.delayHours)}`;
        pills.timestamp.title = `Delivered ${timestampAnomaly.delayHours}h after its Date header (possible delayed delivery or replay). `
          + `Sent: ${timestampAnomaly.sentTime.toLocaleString()} | Received: ${timestampAnomaly.receivedTime.toLocaleString()}`;
        pills.timestamp.style.display = '';
      }
      if (timestampAnomaly && bannerState) {
        // A replayed DKIM-signed email can still pass auth: never ask for a review on it
        bannerState.delayed = true;
        noteReviewWarning();
      }

      if (!authResults) {
        finish('caution');
        return;
      }

      // Update strip pills
      const checks = [
        { key: 'spf', pill: pills.spf, label: 'SPF' },
        { key: 'dkim', pill: pills.dkim, label: 'DKIM' },
        { key: 'dmarc', pill: pills.dmarc, label: 'DMARC' },
      ];
      for (const { key, pill, label } of checks) {
        const value = authResults[key];
        if (value === 'pass') updatePillState(pill, 'pass', label);
        else if (value === 'fail' || value === 'softfail') updatePillState(pill, 'fail', label);
        else updatePillState(pill, 'loading', label); // n/a
      }

      if (!authResults.spf && authResults.gatewaySpf) {
        pills.spf.title = 'SPF result is from a gateway relay allow-list (gateway.spf), not direct sender authentication';
      }

      // Compute verdict (same logic as before)
      let verdictKey = getVerdict(authResults, info);
      if (bannerState && bannerState.resolvedLogoSource === SOURCE_UNKNOWN && verdictKey === 'trusted') {
        verdictKey = 'caution';
      }
      // #87: envelope auth proves only the relay when an X-Original-Sender
      // claim on another domain is not list-forwarded: cap trusted at caution
      const relay = originalSenderVerdict(verdictKey, envelopeEmail, appliedChecks);
      verdictKey = relay.verdictKey;
      if (info.homograph?.isHomograph) {
        verdictKey = 'dangerous';
      }

      finish(verdictKey);
      if (relay.claim && verdictKey === 'caution') {
        pills.verdict.title = `Relay trusted, sender unverified: ${envelopeEmail} passed authentication, `
          + `but the original sender it names (${relay.claim}) is not verified`;
      }
    })().finally(() => resolveRecipientChecks(null)); // no-op once checks are applied
  }

  // --- Tooltip (inbox hover) ---

  let tooltipEl = null;
  let hoverTimeout = null;

  function ensureTooltip() {
    if (tooltipEl) return tooltipEl;
    tooltipEl = document.createElement('div');
    tooltipEl.id = 'gsi-tooltip';
    tooltipEl.style.display = 'none';
    document.body.appendChild(tooltipEl);
    return tooltipEl;
  }

  function showTooltip(row, info, viaEmail) {
    const tip = ensureTooltip();

    // Clear previous content safely
    while (tip.firstChild) tip.removeChild(tip.firstChild);

    // Badge created early so the onload callback can update it
    const sourceBadge = document.createElement('div');
    sourceBadge.classList.add('gsi-source-badge');

    const logo = createLogoImg(info, (sourceKey) => updateBadge(sourceBadge, sourceKey));

    // Row 1: logo + full domain
    const topRow = document.createElement('div');
    topRow.classList.add('gsi-tooltip-row');
    topRow.appendChild(logo);
    const domainSpan = document.createElement('span');
    domainSpan.classList.add('gsi-domain-full');
    domainSpan.textContent = info.fullDomain;
    topRow.appendChild(domainSpan);
    tip.appendChild(topRow);

    // Row 2: root domain (subtitle)
    const rootLine = document.createElement('div');
    rootLine.classList.add('gsi-domain-root');
    rootLine.textContent = info.rootDomain;
    tip.appendChild(rootLine);

    // Country flag (if available)
    if (info.countryCode) {
      const flagEmoji = countryCodeToFlag(info.countryCode);
      if (flagEmoji) {
        const flagLine = document.createElement('div');
        flagLine.classList.add('gsi-domain-country');
        flagLine.textContent = `${flagEmoji} ${info.countryName || info.countryCode}`;
        flagLine.style.marginTop = '2px';
        flagLine.style.fontSize = '11px';
        flagLine.style.color = '#5f6368';
        tip.appendChild(flagLine);
      }
    }

    // Row 3: source badge (colored by onload callback)
    tip.appendChild(sourceBadge);

    // Row 4: "via" badge from original sender cache or Gmail row text
    if (viaEmail) {
      const viaBadge = document.createElement('div');
      viaBadge.classList.add('gsi-via-badge');
      viaBadge.textContent = `via ${viaEmail.split('@')[1]}`;
      viaBadge.style.marginTop = '4px';
      tip.appendChild(viaBadge);
    } else {
      const ywEl = row.querySelector('.yW');
      if (ywEl) {
        const rowText = ywEl.textContent || '';
        const viaMatch = rowText.match(/via\s+(\S+)/i);
        if (viaMatch) {
          const viaBadge = document.createElement('div');
          viaBadge.classList.add('gsi-via-badge');
          viaBadge.textContent = `via ${viaMatch[1]}`;
          viaBadge.style.marginTop = '4px';
          tip.appendChild(viaBadge);
        }
      }
    }

    // Position below the row
    const rect = row.getBoundingClientRect();
    tip.style.top = `${rect.bottom + window.scrollY + 4}px`;
    tip.style.left = `${rect.left + window.scrollX + 40}px`;
    tip.style.display = 'block';
  }

  function hideTooltip() {
    if (tooltipEl) tooltipEl.style.display = 'none';
  }

  // --- Inbox row processing ---

  function processInboxRow(row) {
    if (row.dataset.gsiProcessed) return;
    row.dataset.gsiProcessed = '1';

    row.addEventListener('mouseenter', () => {
      clearTimeout(hoverTimeout);
      hoverTimeout = setTimeout(async () => {
        const email = getEmailFromRow(row);
        if (!email) return;
        const info = await requestSenderInfo(email);
        if (!info) return;
        showTooltip(row, info);
      }, 200);
    });

    row.addEventListener('mouseleave', () => {
      clearTimeout(hoverTimeout);
      hideTooltip();
    });
  }

  // --- AI Spam/Phishing Analysis ---

  /**
   * Gmail rewrites links through https://www.google.com/url?q= — return the
   * actual URL. The href is sender-controlled, so only https google.com /
   * www.google.com unwrap (a lookalike such as evilgoogle.com, or plain http,
   * is not unwrapped), and only when q= parses as an http(s) URL
   * (javascript:, data: or free text in q= is never shown as the destination).
   * Any http(s) result is returned in its WHATWG-serialized form (`.href`),
   * so the AI sees the host the browser actually opens: tabs/newlines are
   * stripped and `\` reads as `/` (e.g. `https://evil.example\@bank.com`
   * becomes `https://evil.example/@bank.com`). Userinfo (`user:pass@`) is
   * removed, so a long fake `bank.com…@` prefix can never push the real host
   * past a length cap; pass keepUserinfo to see whether there was any.
   * Other schemes are left as-is.
   */
  function realLinkUrl(href, keepUserinfo) {
    const serialize = (u) => {
      if (!keepUserinfo) { u.username = ''; u.password = ''; }
      return u.href;
    };
    try {
      const parsed = new URL(href);
      if (parsed.protocol === 'https:' && /^(www\.)?google\.com$/i.test(parsed.hostname) && parsed.pathname === '/url') {
        const q = parsed.searchParams.get('q');
        // A q= that is not an absolute URL falls through to the redirect
        // href itself, still serialized and stripped of userinfo.
        let target = null;
        try { target = q ? new URL(q) : null; } catch { /* not a URL */ }
        if (target && (target.protocol === 'http:' || target.protocol === 'https:')) return serialize(target);
      }
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return serialize(parsed);
    } catch { /* invalid URL, use as-is */ }
    return href;
  }

  /** The http(s) origin of `url`, or null for any other scheme or an invalid URL. */
  function httpOrigin(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
    } catch { return null; }
  }

  /**
   * Strict rendering check: false when the element is not rendered, is
   * transparent, visibility:hidden or skipped by content-visibility. True
   * when checkVisibility is unavailable.
   */
  function isRendered(el) {
    return !el || typeof el.checkVisibility !== 'function'
      || el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
  }

  /** Plain checkVisibility: true when the element has a layout box. */
  function hasLayoutBox(el) {
    return !el || typeof el.checkVisibility !== 'function' || el.checkVisibility();
  }

  /**
   * Whether text directly inside `parent` is shown: isRendered and a
   * computed font size of at least 2px. Results are memoized in `cache`
   * (a Map scoped to one extraction).
   */
  function isTextShown(parent, cache) {
    if (!parent) return false;
    if (cache.has(parent)) return cache.get(parent);
    let ok = isRendered(parent);
    if (ok && typeof window.getComputedStyle === 'function') {
      if (parseFloat(window.getComputedStyle(parent).fontSize) < 2) ok = false;
    }
    cache.set(parent, ok);
    return ok;
  }

  /** The non-blank text nodes under `root`. */
  function textNodesOf(root) {
    const out = [];
    const walker = root.ownerDocument.createTreeWalker(root, 4 /* SHOW_TEXT */);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeValue.trim()) out.push(n);
    }
    return out;
  }

  /**
   * Visible text of `root`. innerText still includes descendants that are
   * opacity:0 or set in a 0/1px font, so each text node is kept only when
   * isTextShown(its parent). With nothing hidden, innerText is used as-is
   * (keeps its line breaks).
   */
  function shownTextOf(root, cache) {
    const nodes = textNodesOf(root);
    const shown = nodes.filter(n => isTextShown(n.parentElement, cache));
    if (shown.length === nodes.length && typeof root.innerText === 'string') return root.innerText;
    return shown.map(n => n.nodeValue).join(' ').replace(/[ \t]+/g, ' ').trim();
  }

  /**
   * Picks up to `max` visible link entries ({ href, hiddenText? }) for the AI
   * and returns them as a Set. Slots go, in passes: one per distinct http(s)
   * origin not owned by the sender (isOwn false), then one per distinct
   * origin, then one per distinct URL, then up to `maxPerUrl` entries per
   * URL, then anything left. Non-http(s) hrefs (tel:, sms:, javascript:,
   * data:, ...) share one origin bucket, so they cannot take the
   * one-per-origin slots. Within each pass, entries with hiddenText go first.
   *
   * Invariant: a dropped hidden-text entry never leaves a plain entry for
   * the same URL kept, because hidden-text entries go first in every pass
   * and eligibility depends only on the href. collectBodyLinks relies on
   * this, so keep both properties when changing the passes.
   */
  function selectVisibleSlots(candidates, isOwn, max, maxPerUrl) {
    const originKey = (l) => httpOrigin(l.href) || 'non-http';
    const byPriority = candidates.filter(l => l.hiddenText).concat(candidates.filter(l => !l.hiddenText));
    const chosen = new Set();
    const perOrigin = new Map();
    const perUrl = new Map();
    const passes = [
      (l) => !isOwn(l) && !perOrigin.has(originKey(l)),
      (l) => !perOrigin.has(originKey(l)),
      (l) => !perUrl.has(l.href),
      (l) => (perUrl.get(l.href) || 0) < maxPerUrl,
      () => true,
    ];
    for (const eligible of passes) {
      for (const link of byPriority) {
        if (chosen.size >= max) break;
        if (chosen.has(link) || !eligible(link)) continue;
        chosen.add(link);
        perOrigin.set(originKey(link), (perOrigin.get(originKey(link)) || 0) + 1);
        perUrl.set(link.href, (perUrl.get(link.href) || 0) + 1);
      }
    }
    return chosen;
  }

  /**
   * Links in a rendered email body, for the AI. Returns
   * { links, hiddenLinksOmitted, visibleLinksOmitted }.
   *
   * Visible links (text a reader can see, or a rendered image) fill up to 20
   * slots first, deduped on (real URL, shown text) so differing anchor texts
   * for one destination reach the AI. Slots go, in passes: one per distinct
   * http(s) origin (origins other than the sender's first; all non-http(s)
   * hrefs share one bucket), then one per
   * distinct URL, then up to 3 texts per URL, then anything left. Within each
   * pass, entries with hiddenText go first, so repeating one origin or URL
   * cannot push other destinations (or a hidden-text anchor) out.
   * visibleLinksOmitted counts the visible entries left out. Userinfo is
   * stripped from hrefs and flagged with userinfo: true. Their text is
   * built from rendered text nodes only; a visible link that also contains
   * concealed text gets hiddenText: true.
   *
   * Concealed ones (laid out but transparent / visibility:hidden / tiny-font
   * text) get a separate cap of 5 and are sent as their http(s) origin only,
   * with the fixed text "(hidden link)" and concealed: true, deduped by
   * origin and skipping any origin a visible link covers, so concealed
   * wording, paths and queries never reach the AI and a hidden link can never
   * suppress a visible one. Origins that are not the sender's domain (or a
   * subdomain of it) fill the 5 slots first; hiddenLinksOmitted counts the
   * concealed origins left out. A link counts as laid out when it or any
   * descendant has a box (covers display:contents); mailto: and boxless
   * links are dropped.
   */
  function collectBodyLinks(visibleBody, cache, senderEmail) {
    // Same caps as buildAiUserPrompt() in page-fetch.js (MAIN world, so the
    // constants cannot be shared): keep the two in sync.
    const MAX_VISIBLE_LINKS = 20;
    const MAX_CONCEALED_LINKS = 5;
    const MAX_TEXTS_PER_URL = 3;
    const isVisible = (a) => textNodesOf(a).some(n => isTextShown(n.parentElement, cache))
      || Array.from(a.querySelectorAll('img, svg, picture, video, canvas')).some(m => isRendered(m));
    const isLaidOut = (a) => hasLayoutBox(a) || Array.from(a.querySelectorAll('*')).some(hasLayoutBox);
    const anchors = Array.from(visibleBody.querySelectorAll('a[href]')).filter((a) => {
      const href = a.getAttribute('href');
      return href && !href.startsWith('mailto:') && isLaidOut(a);
    });
    const senderDomain = addressDomain(senderEmail);
    const isSenderHost = (host) => !!senderDomain
      && (host === senderDomain || host.endsWith('.' + senderDomain));
    const candidates = [];
    const seenShown = new Map();
    const concealedAnchors = [];
    for (const a of anchors) {
      if (!isVisible(a)) { concealedAnchors.push(a); continue; }
      const rawHref = a.getAttribute('href');
      const url = realLinkUrl(rawHref);
      const userinfo = realLinkUrl(rawHref, true) !== url;
      const text = shownTextOf(a, cache).trim().substring(0, 100);
      const key = url + '\n' + text;
      const hiddenText = textNodesOf(a).some(n => !isTextShown(n.parentElement, cache));
      const seen = seenShown.get(key);
      if (seen) {
        // Shown text leaves out concealed nodes and userinfo is stripped from
        // the URL, so a flagged anchor can share a key with a plain one: carry
        // the flags onto the kept entry.
        if (hiddenText) seen.hiddenText = true;
        if (userinfo) seen.userinfo = true;
        continue;
      }
      const link = { href: url, text };
      if (hiddenText) link.hiddenText = true;
      if (userinfo) link.userinfo = true;
      seenShown.set(key, link);
      candidates.push(link);
    }
    const isOwn = (l) => { const o = httpOrigin(l.href); return !!o && isSenderHost(new URL(o).hostname.toLowerCase()); };
    const chosen = selectVisibleSlots(candidates, isOwn, MAX_VISIBLE_LINKS, MAX_TEXTS_PER_URL);
    // Output keeps document order.
    const shown = candidates.filter(l => chosen.has(l));
    // A dropped userinfo entry still marks the kept entries for its URL
    // (see the invariant on selectVisibleSlots for hidden-text entries).
    for (const l of candidates) {
      if (chosen.has(l) || !l.userinfo) continue;
      for (const k of shown) if (k.href === l.href) k.userinfo = true;
    }
    const visibleLinksOmitted = candidates.length - shown.length;
    const shownOrigins = new Set(shown.map(l => httpOrigin(l.href)).filter(Boolean));
    const foreign = [];
    const own = [];
    const seenConcealed = new Set();
    for (const a of concealedAnchors) {
      const origin = httpOrigin(realLinkUrl(a.getAttribute('href')));
      if (!origin || shownOrigins.has(origin) || seenConcealed.has(origin)) continue;
      seenConcealed.add(origin);
      (isSenderHost(new URL(origin).hostname.toLowerCase()) ? own : foreign).push(origin);
    }
    const origins = foreign.concat(own);
    const concealed = origins.slice(0, MAX_CONCEALED_LINKS).map(href => ({ href, text: '(hidden link)', concealed: true }));
    return { links: shown.concat(concealed), hiddenLinksOmitted: origins.length - concealed.length, visibleLinksOmitted };
  }

  /**
   * Lowercased domain of `email` when it has exactly one '@', a non-empty
   * local part and a domain that is a valid hostname with at least two
   * labels; otherwise ''. Used for every sender domain that ranks AI link
   * slots, since X-Original-Sender is sender-controlled (a broad `a@com`
   * would make every *.com host "own").
   */
  function addressDomain(email) {
    if (typeof email !== 'string') return '';
    const parts = email.trim().split('@');
    if (parts.length !== 2 || !parts[0]) return '';
    const domain = parts[1].toLowerCase();
    return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain) ? domain : '';
  }

  /**
   * The sender the AI scores: X-Original-Sender (recipientChecks.origSender)
   * only when the message is really list-forwarded (recipientChecks.listForwarded
   * === true: a googlegroups.com envelope with DMARC pass and an original
   * DMARC pass for the claimed domain, or a Workspace custom-domain Group with
   * Google-signed ARC proof for the claimed domain, see computeRecipientChecks()),
   * addressDomain() accepts it and its domain differs (case-insensitive) from
   * the envelope's; otherwise the envelope. A forged header alone never wins.
   */
  function aiScoringSender(envelopeEmail, recipientChecks) {
    if (!recipientChecks || recipientChecks.listForwarded !== true) return envelopeEmail;
    const orig = recipientChecks.origSender;
    const origDomain = addressDomain(orig);
    return origDomain && origDomain !== addressDomain(envelopeEmail) ? orig : envelopeEmail;
  }

  /**
   * The X-Original-Sender claim sent to the AI as an unverified field:
   * recipientChecks.origSender trimmed and lowercased, only when
   * addressDomain() accepts it and its domain differs from the envelope's;
   * otherwise null (#85).
   */
  function claimedOriginalSender(envelopeEmail, recipientChecks) {
    const claimed = recipientChecks && recipientChecks.origSender;
    const claimedDomain = addressDomain(claimed);
    if (!claimedDomain || claimedDomain === addressDomain(envelopeEmail)) return null;
    return claimed.trim().toLowerCase();
  }

  /**
   * The X-Original-Sender claim that the verdict cap and the strip label
   * treat as unverified (#87): claimedOriginalSender() when the message is
   * not list-forwarded (recipientChecks.listForwarded !== true) and the
   * claim's root domain (getRootDomain(addressDomain())) differs from the
   * envelope's, so a same-org relay on a subdomain (team@lists.company.com
   * relaying alice@company.com) is not a claim on another organisation.
   * Otherwise null. The AI prompt keeps the exact-host claimedOriginalSender().
   */
  function unverifiedRelayClaim(envelopeEmail, recipientChecks) {
    if (!recipientChecks || recipientChecks.listForwarded === true) return null;
    const claimed = claimedOriginalSender(envelopeEmail, recipientChecks);
    if (!claimed) return null;
    const envelopeDomain = addressDomain(envelopeEmail);
    if (envelopeDomain && getRootDomain(addressDomain(claimed)) === getRootDomain(envelopeDomain)) return null;
    return claimed;
  }

  /**
   * Cap the envelope verdict for an unverified X-Original-Sender claim (#87):
   * a 'trusted' verdict with an unverifiedRelayClaim() becomes 'caution'
   * (relay trusted, sender unverified). Returns { verdictKey, claim }: claim
   * is the claimed address only when the cap applied, else null, so the cap
   * decision and the tooltip come from one evaluation.
   */
  function originalSenderVerdict(verdictKey, envelopeEmail, recipientChecks) {
    const claim = verdictKey === 'trusted' ? unverifiedRelayClaim(envelopeEmail, recipientChecks) : null;
    return claim ? { verdictKey: 'caution', claim } : { verdictKey, claim: null };
  }

  /**
   * Extract structured email data from the DOM for AI analysis.
   * envelopeEmail selects the message; linkSenderEmail (default: the
   * envelope) is the sender the AI scores, used to rank link slots.
   * Returns { displayName, senderEmail, subject, bodyText, links,
   * hiddenLinksOmitted, visibleLinksOmitted, isEmptyBody, bodyUnavailable }.
   */
  function extractEmailData(envelopeEmail, linkSenderEmail) {
    // Scope selectors to the specific message container (conversation view
    // safety). With an envelope that matches no sender, return null: the AI
    // must never analyze another sender's message.
    const senderEl = resolveSenderEl(envelopeEmail);
    if (envelopeEmail && !senderEl) return null;
    const displayName = senderEl ? senderEl.textContent.trim() : '';

    const container = senderEl
      && (senderEl.closest('.adn') || senderEl.closest('.gs') || senderEl.closest(MESSAGE_CONTAINER_SEL));
    const msgContainer = container || document;

    // Subject line
    const subjectEl = msgContainer.querySelector('.hP') || document.querySelector('.hP');
    const subject = subjectEl ? subjectEl.textContent.trim() : '';

    // Body text (truncated to ~2000 chars to fit token limits)
    // AMP emails (e.g. Google Docs sharing) may not use .a3s — fall back to .ii
    // Once a message container is resolved, its body is the only source. A
    // resolved sender with no container gets no body (never another sender's);
    // document-wide fallbacks apply only when there is no sender at all.
    const bodyEl = container
      ? (container.querySelector('.ii .a3s') || container.querySelector('.a3s') || container.querySelector('.ii'))
      : (senderEl ? null : (document.querySelector('.ii .a3s') || document.querySelector('.ii')));
    // Rendered text only: textContent would include hidden text a sender can
    // use to steer the AI. Not rendered (isRendered false): treat as no body.
    const visibleBody = bodyEl && isRendered(bodyEl) ? bodyEl : null;
    const shownCache = new Map();
    const bodyText = visibleBody ? shownTextOf(visibleBody, shownCache).substring(0, 2000) : '';
    const { links, hiddenLinksOmitted, visibleLinksOmitted } = visibleBody
      ? collectBodyLinks(visibleBody, shownCache, linkSenderEmail || envelopeEmail)
      : { links: [], hiddenLinksOmitted: 0, visibleLinksOmitted: 0 };

    // Body withheld (no body in the resolved container, or not rendered):
    // bodyUnavailable, never reported as an empty email (no EMPTY pill, no AI
    // empty-body signal). A truly empty email is a rendered body with no text
    // AND no meaningful HTML structure; AMP/rich emails may have empty
    // innerText but substantial child elements.
    const bodyUnavailable = !visibleBody;
    const textEmpty = !bodyText || bodyText.trim().length < 10;
    const hasRichContent = !!visibleBody && (visibleBody.children.length > 2 || visibleBody.innerHTML.length > 200);
    const isEmptyBody = !bodyUnavailable && textEmpty && !hasRichContent;
    return { displayName, senderEmail: envelopeEmail, subject, bodyText, links, hiddenLinksOmitted, visibleLinksOmitted, isEmptyBody, bodyUnavailable };
  }

  const AI_MIN_CHROME_VERSION = 138;

  function getChromeVersion() {
    const match = navigator.userAgent.match(/Chrome\/(\d+)/);
    return match ? parseInt(match[1], 10) : null;
  }

  /**
   * Check if Chrome's Prompt API (Gemini Nano) is available.
   * Queries the MAIN world script (page-fetch.js) via postMessage.
   */
  function checkAiAvailable() {
    return new Promise((resolve) => {
      const requestId = ++headerRequestId;
      pendingAiRequests.set(requestId, (resp) => {
        resolve({ ...resp, chromeVersion: getChromeVersion() });
      });
      window.postMessage({ type: 'gsi-check-ai', requestId }, window.location.origin);
      // Must outlive page-fetch's 10s create() verification or a slow cold
      // model load reports as unavailable
      setTimeout(() => {
        if (pendingAiRequests.has(requestId)) {
          pendingAiRequests.delete(requestId);
          resolve({ available: false });
        }
      }, 15000);
    });
  }

  /**
   * Send email data to MAIN world for AI analysis.
   * Resolves with result, { timeout: true }, or null.
   */
  function requestAiAnalysis(emailData, { skipCache = false } = {}) {
    return new Promise((resolve) => {
      const requestId = ++headerRequestId;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          pendingAiRequests.delete(requestId);
          resolve({ timeout: true });
        }
      }, 90000);
      pendingAiRequests.set(requestId, (resp) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (resp.unavailable) resolve(null);
        else resolve(resp);
      });
      window.postMessage({ type: 'gsi-analyze-email', requestId, data: emailData, skipCache }, window.location.origin);
    });
  }

  // AI verdict config
  const AI_VERDICTS = {
    Ok:      { cls: 'gsi-ai-verdict-ok',      label: 'Ok' },
    Caution: { cls: 'gsi-ai-verdict-caution',  label: 'Caution' },
    Reject:  { cls: 'gsi-ai-verdict-reject',   label: 'Reject' },
  };

  /**
   * Append AI diagnostic lines to the debug section.
   * If the debug section exists, appends immediately.
   * Otherwise stores on the banner for the debug builder to pick up.
   */
  function appendAiDebugLines(banner, result) {
    const lines = buildAiDebugLines(result);
    const debugContent = banner.querySelector('.gsi-debug-content');
    if (debugContent) {
      // Debug section already exists — append
      const existing = debugContent.textContent;
      debugContent.textContent = existing + (existing ? '\n' : '') + lines.join('\n');
    } else {
      // Debug section not built yet — store for later
      banner.__gsiAiDebug = lines;
    }
  }

  /**
   * Build debug text lines from AI analysis result.
   */
  function buildAiDebugLines(result) {
    const lines = ['--- AI Analysis ---'];
    const d = result.debug || {};
    if (d.cached) {
      lines.push('AI: cache hit');
    } else if (d.durationMs != null) {
      lines.push(`AI: ${d.durationMs}ms${d.retried ? ' (retried)' : ''}`);
    }
    lines.push(`AI verdict: ${result.verdict || '(none)'}`);
    if (result.reasons && result.reasons.length > 0) {
      lines.push(`AI reasons: ${result.reasons.join('; ')}`);
    }
    if (d.parseError) {
      lines.push(`AI parse error: ${d.parseError}`);
    }
    if (d.error) {
      lines.push(`AI error: ${d.error}`);
    }
    if (d.rawResponse != null) {
      // Truncate raw response for display
      const raw = String(d.rawResponse);
      lines.push(`AI raw: ${raw.length > 500 ? raw.substring(0, 500) + '\u2026' : raw}`);
    }
    if (d.userPrompt != null) {
      const prompt = String(d.userPrompt);
      lines.push(`AI prompt (${prompt.length} chars): ${prompt.length > 300 ? prompt.substring(0, 300) + '\u2026' : prompt}`);
    }
    return lines;
  }

  // --- Banner (email view) ---

  let currentBannerEmail = null;

  /** Gmail search link for mail from one exact sender address. */
  function gmailSenderSearchHref(email) {
    return `https://mail.google.com/mail/u/0/#search/from%3A${encodeURIComponent(email)}`;
  }

  /**
   * Sender profile image wrapped in a link to a Gmail search for that sender.
   * The <img> keeps the gsi-profile-img class (styling, retry checks); the
   * link is swapped for the sender-search fallback if the image fails to load.
   */
  function createProfileLink(url, alt, email) {
    const link = document.createElement('a');
    link.classList.add('gsi-profile-link');
    link.href = gmailSenderSearchHref(email);
    link.target = '_top';
    link.title = `Search mail from ${email}`;
    const img = document.createElement('img');
    img.classList.add('gsi-profile-img');
    img.src = url;
    img.width = 20;
    img.height = 20;
    img.alt = alt;
    img.onerror = () => link.replaceWith(createSenderSearchFallback(email));
    link.appendChild(img);
    return link;
  }

  /**
   * Fallback sender-search link for when Gmail has no real profile photo.
   * Same link and classes as the profile link, plus gsi-profile-fallback.
   * Shows the sender's Gmail placeholder avatar (placeholderUrl, from
   * isGoogleDefaultAvatarUrl) when given, else Gmail's own generic avatar
   * (profile_mask_2x.png, the silhouette Gmail shows for senders with no
   * photo), e.g. for a list-forwarded original sender Gmail renders no avatar
   * for; an avatar that fails to load is swapped for a small envelope glyph.
   * Built with createElement/textContent only.
   */
  function createSenderSearchFallback(email, placeholderUrl) {
    const GMAIL_DEFAULT_AVATAR_URL = 'https://ssl.gstatic.com/ui/v1/icons/mail/profile_mask_2x.png';
    const link = document.createElement('a');
    link.classList.add('gsi-profile-link');
    link.classList.add('gsi-profile-fallback');
    link.href = gmailSenderSearchHref(email);
    link.target = '_top';
    link.title = `Search mail from ${email}`;
    link.setAttribute('aria-label', `Search mail from ${email}`);
    const glyph = document.createElement('span');
    glyph.classList.add('gsi-profile-fallback-icon');
    glyph.setAttribute('aria-hidden', 'true');
    // U+FE0E forces text presentation so the grey `color` applies (no color emoji).
    glyph.textContent = '✉︎';
    // Not .gsi-profile-img: the retry guards must keep looking for a real photo.
    const img = document.createElement('img');
    img.classList.add('gsi-profile-fallback-img');
    img.src = placeholderUrl || GMAIL_DEFAULT_AVATAR_URL;
    img.width = 20;
    img.height = 20;
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    img.onerror = () => img.replaceWith(glyph);
    link.appendChild(img);
    return link;
  }

  /**
   * Gmail search link for mail from a domain. A root domain (e.g. example.com)
   * uses from:*domain so subdomain senders (mail.example.com) are included;
   * a subdomain keeps the exact from:@domain match.
   */
  function gmailFromSearchHref(domain, isRootDomain) {
    const op = isRootDomain ? '*' : '%40';
    return `https://mail.google.com/mail/u/0/#search/from%3A${op}${encodeURIComponent(domain)}`;
  }

  /**
   * Convert ISO 2-letter country code to flag emoji using regional indicator pairs.
   * US → 🇺🇸, GB → 🇬🇧, RU → 🇷🇺, etc.
   */
  function countryCodeToFlag(code) {
    if (!code || code.length !== 2) return null;
    const codeUpper = code.toUpperCase();
    // Regional indicator: A=0x1F1E6, Z=0x1F1FF
    const offset = 0x1F1E6 - 'A'.charCodeAt(0);
    return String.fromCodePoint(
      codeUpper.charCodeAt(0) + offset,
      codeUpper.charCodeAt(1) + offset
    );
  }

  /**
   * Remove the banner. Checked message results (incl. sent-by-you
   * confirmations) are reset only when leaving the email view; a rebuild in
   * the same thread passes { keepChecks: true }, since clearing them there
   * would flip the banner back and loop (confirm, rebuild, reset, refetch).
   * A thread change is still reset by checkExpandedMessages().
   */
  function removeBanner({ keepChecks = false } = {}) {
    const existing = document.getElementById('gsi-banner');
    if (existing) existing.remove();
    currentBannerEmail = null;
    if (keepChecks) return;
    expandedMessageChecks.threadId = null;
    expandedMessageChecks.results = new Map();
    expandedMessageChecks.pending = new Set();
    expandedMessageChecks.failures = new Map();
  }

  /**
   * Extract Gmail profile image URL for a sender.
   * Gmail renders the avatar on an element with data-hovercard-id matching the
   * sender email, often outside the message container. The avatar may be an <img>
   * with a googleusercontent URL, or a background-image, or have a child <img>.
   * Returns { url, debug } where debug contains diagnostic info for the debug section.
   */
  function isGoogleAvatarUrl(src) {
    try {
      const u = new URL(src);
      return /^lh\d\.(googleusercontent|google)\.com$/.test(u.hostname.toLowerCase())
        && (u.pathname.startsWith('/a/') || u.pathname.startsWith('/a-/')
            || u.pathname.startsWith('/cm/') || u.pathname.startsWith('/ogw/'))
        && !u.pathname.includes('default-user');
    } catch { return false; }
  }

  /**
   * Gmail's own generic avatar (grey silhouette) for senders with no photo:
   * an lh*.googleusercontent.com / lh*.google.com URL whose path starts with
   * /a/default-user, or the mail mask avatar on https://ssl.gstatic.com
   * (/ui/v1/icons/mail/profile_mask2.png or profile_mask_2x.png, exact path,
   * no query). Reused as the sender-search fallback image.
   */
  function isGoogleDefaultAvatarUrl(src) {
    try {
      const u = new URL(src);
      if (u.protocol !== 'https:') return false;
      const host = u.hostname.toLowerCase();
      if (host === 'ssl.gstatic.com') {
        return (u.pathname === '/ui/v1/icons/mail/profile_mask2.png'
            || u.pathname === '/ui/v1/icons/mail/profile_mask_2x.png')
          && !u.search && !u.hash;
      }
      return /^lh\d\.(googleusercontent|google)\.com$/.test(host)
        && u.pathname.startsWith('/a/default-user');
    } catch { return false; }
  }

  /**
   * Gmail's inline avatar: a base64 raster data: URL, which Gmail uses for a
   * sender's BIMI logo (<img id="..._bimi" class="ajn" data-hovercard-id=...>).
   * Only png/jpeg/gif/webp (no SVG); the payload must be base64 only. Callers
   * accept it only on an avatar <img> outside the message body (.a3s, .ii).
   */
  function isGmailInlineAvatarUrl(src) {
    return typeof src === 'string'
      && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src);
  }

  function extractProfileImageUrl(envelopeEmail) {
    const debug = { senderFound: false, hovercardFound: false, hovercardTag: null, hovercardClass: null, matchedUrl: null, matchSource: null, dataName: null, candidates: [] };
    // Gmail's generic placeholder avatar for this sender, when that is all it shows.
    let placeholderUrl = null;

    if (!envelopeEmail) return { url: null, placeholderUrl, debug };
    debug.senderFound = true;

    // Strategy 1: Find the avatar mask <img> with data-hovercard-id matching the sender.
    // Use img tag (not a specific class) — Gmail rotates CSS classes (ajn, etc.)
    // but data-hovercard-id is stable. The img prefix excludes .yP spans.
    const hovercardEl = document.querySelector(`img[data-hovercard-id="${CSS.escape(envelopeEmail)}"]`);

    if (hovercardEl) {
      debug.dataName = hovercardEl.getAttribute('data-name') || null;
      debug.hovercardFound = true;
      debug.hovercardTag = hovercardEl.tagName;
      debug.hovercardClass = hovercardEl.className?.substring(0, 60) || '';

      // Gmail lazy-loads the real photo src onto the mask <img> after initial render.
      // A BIMI logo arrives as an inline data: image; never trust one from the body.
      const inlineAvatar = isGmailInlineAvatarUrl(hovercardEl.src) && !hovercardEl.closest('.a3s, .ii');
      if (hovercardEl.src && (isGoogleAvatarUrl(hovercardEl.src) || inlineAvatar)) {
        debug.matchedUrl = hovercardEl.src;
        debug.matchSource = 'hovercard-src';
        debug.candidates.push(`hovercard-src: ${hovercardEl.src.substring(0, 150)}`);
        return { url: debug.matchedUrl, placeholderUrl, debug };
      }
      debug.candidates.push(`hovercard-src: ${(hovercardEl.src || '(none)').substring(0, 150)}`);
      if (hovercardEl.src && isGoogleDefaultAvatarUrl(hovercardEl.src)) placeholderUrl = hovercardEl.src;
    }

    // Strategy 2: Broader search — find any img near .gD[email] with googleusercontent src.
    // Skip images inside the message body (.a3s, .ii) to prevent spoofing.
    // The same message as the verdict (resolveSenderEl); no match, no photo.
    const senderEl = resolveSenderEl(envelopeEmail);
    if (senderEl) {
      const container = senderEl.closest(MESSAGE_CONTAINER_SEL)
        || senderEl.closest('.gE') || senderEl.closest('.gs')
        || senderEl.closest('.adn');
      // Gmail may render the avatar as a sibling of .gE (in a .go container
      // at the same level), so also search the parent of the container.
      const searchContainers = [];
      if (container) searchContainers.push(container);
      if (container?.parentElement) searchContainers.push(container.parentElement);
      for (const c of searchContainers) {
        for (const img of c.querySelectorAll('img')) {
          if (img.closest('.a3s, .ii')) continue;
          const hcid = img.getAttribute('data-hovercard-id');
          if (hcid && hcid.toLowerCase() !== envelopeEmail) continue;
          if (isGoogleAvatarUrl(img.src) || (hcid && isGmailInlineAvatarUrl(img.src))) {
            debug.candidates.push(`container-img: ${img.src.substring(0, 120)}`);
            debug.matchedUrl = img.src;
            debug.matchSource = 'container-img';
            return { url: debug.matchedUrl, placeholderUrl, debug };
          }
          if (!placeholderUrl && hcid && isGoogleDefaultAvatarUrl(img.src)) placeholderUrl = img.src;
        }
      }
    }

    return { url: null, placeholderUrl, debug };
  }

  // --- Review prompt ---
  // One calm ask per Gmail tab, only after the extension has been useful and
  // the open email's final auth verdict is trusted. No analytics.

  const REVIEW_STORE_URL = 'https://chromewebstore.google.com/detail/aogdnanhellgfimhgebopmcpaagoeckk/reviews';
  const REVIEW_SUPPORT_URL = 'https://lankeami.github.io/gmail-sender-info/support.html';
  const REVIEW_PROMPT_STORAGE_KEYS = [
    'gsi_first_use_time',
    'gsi_email_view_count',
    'gsi_warned_at',
    'gsi_review_snoozed_at',
    'gsi_review_clicked_at',
    'gsi_review_dismiss_count',
  ];

  let reviewPromptShownThisTab = false;
  let reviewPromptTicket = 0;
  let reviewWarningNoted = false;
  // Resolves after the open-email counter write so the prompt reads the new total.
  let emailViewCountReady = Promise.resolve();

  function recordEmailView() {
    emailViewCountReady = new Promise((resolve) => {
      try {
        chrome.storage.local.get('gsi_email_view_count', (result) => {
          if (chrome.runtime.lastError) { resolve(); return; }
          const next = (result.gsi_email_view_count || 0) + 1;
          try {
            chrome.storage.local.set({ gsi_email_view_count: next }, () => resolve());
          } catch { resolve(); }
        });
      } catch { resolve(); }
    });
  }

  /**
   * Dismissals already used. A snooze written before gsi_review_dismiss_count
   * existed counts as one dismissal.
   */
  function effectiveReviewDismissCount(state) {
    if (!state) return 0;
    const raw = state.gsi_review_dismiss_count;
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (state.gsi_review_snoozed_at != null) return 1;
    return 0;
  }

  /**
   * Settle a Gemini Nano result. A failure (timeout, parse error, unavailable)
   * is done and keeps any earlier Caution/Reject. It does not block on its own.
   */
  function reviewAiResultSettlement(result, previousAi) {
    const failed = !result || result.unavailable === true || result.timeout === true || !!result.parseError;
    if (failed) return { aiDone: true, ai: previousAi || null, failed: true };
    return { aiDone: true, ai: result.verdict || previousAi || null, failed: false };
  }

  /**
   * Settle the availability check. A download still in progress is not done.
   * Unavailable, disabled, or not installed counts as done with no verdict.
   */
  function reviewAiAvailabilitySettlement(status) {
    if (status && status.available) return { aiDone: false, ai: null };
    if (status && status.status === 'downloading') return { aiDone: false, ai: null };
    return { aiDone: true, ai: null };
  }

  /**
   * A warning removes the row. It leaves shownThisTab as it already is,
   * and it does not snooze, dismiss, or write any other review storage.
   */
  function reviewPromptWarningEffect(session, verdicts) {
    const auth = verdicts && verdicts.auth;
    const ai = verdicts && verdicts.ai;
    const shownThisTab = !!(session && session.shownThisTab);
    const delayed = !!(verdicts && verdicts.delayed);
    const peopleWarning = !!(verdicts && verdicts.peopleWarning);
    const warning = auth === 'caution' || auth === 'dangerous' || ai === 'Caution' || ai === 'Reject'
      || delayed || peopleWarning;
    if (warning) return { shownThisTab: shownThisTab, storage: null, removeRow: true };
    return { shownThisTab: shownThisTab, storage: null, removeRow: false };
  }

  /**
   * Why the prompt must not render, or null when it may.
   * Same decision as shouldShowReviewPrompt.
   */
  function reviewPromptSkipReason(state, now, verdicts) {
    const DAY = 86400000;
    if (!state || !verdicts) return 'missing-state';
    if (verdicts.auth === 'caution' || verdicts.auth === 'dangerous') return 'warning';
    if (verdicts.delayed) return 'warning';
    if (verdicts.peopleWarning) return 'warning';
    if (verdicts.auth !== 'trusted') return 'auth-pending';
    if (verdicts.aiDone !== true) return 'ai-pending';
    if (verdicts.senderUnmatched) return 'sender-unmatched';
    if (verdicts.ai === 'Caution' || verdicts.ai === 'Reject') return 'warning';
    if (verdicts.peopleDone === false) return 'people-pending';
    if (state.shownThisTab) return 'shown-this-tab';
    if (state.gsi_review_clicked_at != null && state.gsi_review_clicked_at !== '') return 'clicked';
    if (effectiveReviewDismissCount(state) >= 2) return 'dismissed';
    const snoozedAt = Number(state.gsi_review_snoozed_at);
    if (Number.isFinite(snoozedAt) && (now - snoozedAt) < 30 * DAY) return 'snoozed';
    const firstUse = Number(state.gsi_first_use_time);
    if (!Number.isFinite(firstUse) || (now - firstUse) < 7 * DAY) return 'under-7-days';
    const views = Number(state.gsi_email_view_count);
    if (!Number.isFinite(views) || views < 20) return 'under-20-emails';
    const warned = state.gsi_warned_at != null && state.gsi_warned_at !== '';
    if (!warned && (now - firstUse) < 30 * DAY) return 'no-warning-yet';
    return null;
  }

  function logReviewSkip(reason) {
    console.debug('[GSI review] ' + reason);
  }

  /**
   * Whether the review prompt may render.
   * @param {object} state storage fields plus shownThisTab (in-memory, this tab)
   * @param {number} now epoch ms
   * @param {{auth: string|null, ai: string|null, aiDone: boolean}} verdicts auth is trusted/caution/dangerous; ai is Ok/Caution/Reject or null; aiDone is false while analysis is still in flight
   */
  function shouldShowReviewPrompt(state, now, verdicts) {
    return reviewPromptSkipReason(state, now, verdicts) == null;
  }

  function storageLocalGet(keys) {
    return new Promise((resolve, reject) => {
      try {
        chrome.storage.local.get(keys, (result) => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve(result || {});
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  function noteReviewWarning() {
    if (reviewWarningNoted || !contextValid) return;
    reviewWarningNoted = true;
    try {
      chrome.storage.local.get('gsi_warned_at', (result) => {
        if (chrome.runtime.lastError) {
          reviewWarningNoted = false;
          return;
        }
        if (result && result.gsi_warned_at != null && result.gsi_warned_at !== '') return;
        chrome.storage.local.set({ gsi_warned_at: Date.now() }, () => {
          if (chrome.runtime.lastError) reviewWarningNoted = false;
        });
      });
    } catch {
      reviewWarningNoted = false;
    }
  }

  function dismissReviewPrompt() {
    try {
      chrome.storage.local.get(['gsi_review_dismiss_count', 'gsi_review_snoozed_at'], (result) => {
        if (chrome.runtime.lastError) return;
        const next = effectiveReviewDismissCount(result || {}) + 1;
        chrome.storage.local.set({
          gsi_review_dismiss_count: next,
          gsi_review_snoozed_at: Date.now(),
        });
      });
    } catch { /* context invalidated */ }
  }

  function renderReviewPrompt(banner, rs) {
    const count = Number(rs.gsi_email_view_count) || 0;
    const row = document.createElement('div');
    row.classList.add('gsi-review-prompt');
    row.setAttribute('role', 'region');
    row.setAttribute('aria-label', 'Rate Gmail Sender Info');

    const copy = document.createElement('p');
    copy.classList.add('gsi-review-prompt-copy');
    const lead = document.createElement('strong');
    lead.textContent = 'Checked ' + count.toLocaleString() + ' emails for you.';
    copy.appendChild(lead);
    copy.appendChild(document.createTextNode(" If it's helped, a quick rating helps other people find it."));
    row.appendChild(copy);

    const actions = document.createElement('div');
    actions.classList.add('gsi-review-prompt-actions');

    const rate = document.createElement('button');
    rate.type = 'button';
    rate.classList.add('gsi-review-prompt-btn', 'gsi-review-prompt-primary');
    rate.textContent = 'Rate it';
    rate.setAttribute('aria-label', 'Rate Gmail Sender Info on the Chrome Web Store');
    rate.addEventListener('click', () => {
      // window.open(url, '_blank', 'noopener') returns null, so a real anchor
      // carries rel=noopener and still opens from this click.
      const link = document.createElement('a');
      link.href = REVIEW_STORE_URL;
      link.target = '_blank';
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
      try {
        chrome.storage.local.set({ gsi_review_clicked_at: Date.now() });
      } catch { /* context invalidated */ }
      row.remove();
    });

    const later = document.createElement('button');
    later.type = 'button';
    later.classList.add('gsi-review-prompt-btn', 'gsi-review-prompt-secondary');
    later.textContent = 'Not now';
    later.setAttribute('aria-label', 'Not now');
    later.addEventListener('click', () => {
      dismissReviewPrompt();
      row.remove();
    });

    const report = document.createElement('a');
    report.classList.add('gsi-review-prompt-report');
    report.href = REVIEW_SUPPORT_URL;
    report.target = '_blank';
    report.rel = 'noopener';
    report.textContent = 'Report a problem';
    report.setAttribute('aria-label', 'Report a problem');
    report.addEventListener('click', () => {
      dismissReviewPrompt();
      // Let the browser follow the link before the row leaves the document.
      setTimeout(() => { if (row.isConnected) row.remove(); }, 0);
    });

    actions.appendChild(rate);
    actions.appendChild(later);
    actions.appendChild(report);
    row.appendChild(actions);

    const details = banner.querySelector('.gsi-details-panel');
    if (details) banner.insertBefore(row, details);
    else banner.appendChild(row);
  }

  /**
   * Verdict inputs for the review prompt; delayed is a DELAYED (timestamp anomaly)
   * warning and peopleWarning a failed / unverified-sender / flagged people row.
   * senderUnmatched: the AI was skipped because the strip's sender could not
   * be tied to a message, so the email was never fully checked (no prompt).
   */
  function reviewVerdicts(bannerState) {
    return {
      auth: bannerState.authVerdict,
      ai: bannerState.aiVerdict,
      aiDone: bannerState.aiDone,
      delayed: !!bannerState.delayed,
      peopleWarning: !!bannerState.peopleWarning,
      peopleDone: bannerState.peopleDone,
      senderUnmatched: !!bannerState.senderUnmatched,
    };
  }

  function syncReviewPrompt(banner, bannerState) {
    if (!banner || !banner.isConnected) return;
    const verdicts = reviewVerdicts(bannerState);
    const effect = reviewPromptWarningEffect(
      { shownThisTab: reviewPromptShownThisTab },
      verdicts
    );
    if (effect.removeRow) {
      const existing = banner.querySelector('.gsi-review-prompt');
      if (existing) existing.remove();
      // A warning does not write storage and does not change whether this
      // tab has already shown the prompt.
      reviewPromptShownThisTab = effect.shownThisTab;
      reviewPromptTicket++;
      logReviewSkip('warning');
      return;
    }
    if (banner.querySelector('.gsi-review-prompt')) return;
    const early = reviewPromptSkipReason(
      { shownThisTab: reviewPromptShownThisTab, gsi_first_use_time: 1, gsi_email_view_count: 20, gsi_warned_at: 1 },
      Date.now(),
      verdicts
    );
    // Verdict and per-tab reasons are known now. Storage reasons wait for the read.
    if (early === 'warning' || early === 'auth-pending' || early === 'ai-pending' || early === 'people-pending' || early === 'shown-this-tab') {
      logReviewSkip(early);
      return;
    }

    const ticket = ++reviewPromptTicket;
    emailViewCountReady.then(() => storageLocalGet(REVIEW_PROMPT_STORAGE_KEYS)).then((rs) => {
      if (ticket !== reviewPromptTicket) return;
      if (!banner.isConnected) return;
      const again = reviewPromptWarningEffect(
        { shownThisTab: reviewPromptShownThisTab },
        reviewVerdicts(bannerState)
      );
      if (again.removeRow) {
        const existing = banner.querySelector('.gsi-review-prompt');
        if (existing) existing.remove();
        reviewPromptShownThisTab = again.shownThisTab;
        logReviewSkip('warning');
        return;
      }
      if (banner.querySelector('.gsi-review-prompt')) return;
      const state = Object.assign({}, rs, { shownThisTab: reviewPromptShownThisTab });
      const reason = reviewPromptSkipReason(state, Date.now(), reviewVerdicts(bannerState));
      if (reason) {
        logReviewSkip(reason);
        return;
      }
      renderReviewPrompt(banner, rs);
      reviewPromptShownThisTab = true;
    }).catch(() => { /* storage unavailable */ });
  }

  function insertBanner(info, envelopeEmail) {
    removeBanner({ keepChecks: true });

    const subjectEl = document.querySelector('.hP');
    if (!subjectEl) return;

    recordEmailView();

    const banner = document.createElement('div');
    banner.id = 'gsi-banner';

    // --- Main strip row ---
    const stripRow = document.createElement('div');
    stripRow.classList.add('gsi-strip-row');

    // Shared state for async logo/security/review coordination.
    // authVerdict stays null until the final verdict (trusted/caution/dangerous).
    // aiDone stays false until analysis finishes, fails, or on-device AI is unavailable.
    // aiVerdict stays null unless Gemini Nano returns Ok, Caution, or Reject.
    const bannerState = { resolvedLogoSource: null, authVerdict: null, aiVerdict: null, aiDone: false, delayed: false, peopleWarning: false };
    bannerState.onVerdict = () => syncReviewPrompt(banner, bannerState);

    // Logo source text element (in details panel, created later but referenced in callback)
    let srcTextEl = null;

    // Logo (24x24)
    const logo = createLogoImg(info, (sourceKey) => {
      bannerState.resolvedLogoSource = sourceKey;
      if (srcTextEl) {
        srcTextEl.textContent = SOURCE_DETAIL_LABELS[sourceKey] || sourceKey;
      }
      if (sourceKey === SOURCE_UNKNOWN && bannerState.authVerdict === 'trusted') {
        bannerState.authVerdict = 'caution';
        updateVerdictPill(verdictPill, 'caution');
        updateGeminiColor(geminiIcon, 'caution');
        noteReviewWarning();
        if (typeof bannerState.onVerdict === 'function') bannerState.onVerdict();
      }
    });
    stripRow.appendChild(logo);

    // Domain (Gmail search: from:*domain when it is the root domain, else exact from:@fullDomain)
    const domainSpan = document.createElement('span');
    domainSpan.classList.add('gsi-strip-domain');
    const domainLink = document.createElement('a');
    domainLink.href = gmailFromSearchHref(info.fullDomain, info.rootDomain === info.fullDomain);
    domainLink.target = '_top';
    domainLink.textContent = info.fullDomain;
    domainSpan.appendChild(domainLink);
    stripRow.appendChild(domainSpan);

    // Root domain (if different, links to Gmail search for from:*rootDomain)
    if (info.rootDomain !== info.fullDomain) {
      const rootSpan = document.createElement('span');
      rootSpan.classList.add('gsi-strip-root');
      const rootLink = document.createElement('a');
      rootLink.href = gmailFromSearchHref(info.rootDomain, true);
      rootLink.target = '_top';
      rootLink.textContent = `(${info.rootDomain})`;
      rootSpan.appendChild(rootLink);
      stripRow.appendChild(rootSpan);
    }

    // External-link icon (opens root domain website in new tab)
    const extLink = document.createElement('a');
    extLink.classList.add('gsi-external-link');
    extLink.href = `https://${info.rootDomain}`;
    extLink.target = '_blank';
    extLink.rel = 'noopener noreferrer';
    extLink.title = info.rootDomain;
    extLink.innerHTML = '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M9 2h5v5l-2-2-3 3-2-2 3-3L9 2zM4 4h3v2H5v6h6v-2h2v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/></svg>';
    stripRow.appendChild(extLink);

    // Country flag (if available)
    if (info.countryCode) {
      const flagEmoji = countryCodeToFlag(info.countryCode);
      if (flagEmoji) {
        const flagSpan = document.createElement('span');
        flagSpan.classList.add('gsi-country-flag');
        flagSpan.textContent = flagEmoji;
        flagSpan.title = info.countryName || info.countryCode;
        stripRow.appendChild(flagSpan);
      }
    }

    // Profile image (20x20, conditional)
    function tryAddProfileImage() {
      // The original-sender (Google Groups) path has taken over the profile
      // slot: a late envelope retry must not swap in the group address's photo.
      const owner = stripRow.dataset.gsiProfileSender;
      if (owner && owner !== envelopeEmail) return true;
      const result = extractProfileImageUrl(envelopeEmail);
      banner.__gsiProfileDebug = result.debug;
      if (result.url) {
        const old = stripRow.querySelector('.gsi-profile-link, .gsi-profile-img');
        if (old) old.remove();
        const profileImg = createProfileLink(result.url, result.debug.dataName || 'Sender profile', envelopeEmail);
        // Insert after domain/root spans, before divider
        const firstDivider = stripRow.querySelector('.gsi-strip-divider');
        if (firstDivider) {
          stripRow.insertBefore(profileImg, firstDivider);
        } else {
          stripRow.appendChild(profileImg);
        }
        return true;
      }
      // No real photo yet: show the sender-search fallback once (Gmail's generic
      // avatar), switching to the sender's own Gmail placeholder if a different
      // one appears later. Keep returning false so the retries (guarded on
      // .gsi-profile-img) can still find a photo.
      const existing = stripRow.querySelector('.gsi-profile-link');
      const upgrade = existing && result.placeholderUrl
        && existing.classList.contains('gsi-profile-fallback')
        && existing.querySelector('.gsi-profile-fallback-img')?.src !== result.placeholderUrl;
      if (!existing || upgrade) {
        const fallback = createSenderSearchFallback(envelopeEmail, result.placeholderUrl);
        const firstDivider = stripRow.querySelector('.gsi-strip-divider');
        if (existing) {
          existing.replaceWith(fallback);
        } else if (firstDivider) {
          stripRow.insertBefore(fallback, firstDivider);
        } else {
          stripRow.appendChild(fallback);
        }
      }
      return false;
    }

    // Divider
    const div1 = document.createElement('span');
    div1.classList.add('gsi-strip-divider');
    div1.textContent = '|';
    stripRow.appendChild(div1);

    // Security pills (loading state)
    const spfPill = createPill('SPF', 'loading');
    const dkimPill = createPill('DKIM', 'loading');
    const dmarcPill = createPill('DMARC', 'loading');
    stripRow.appendChild(spfPill);
    stripRow.appendChild(dkimPill);
    stripRow.appendChild(dmarcPill);

    // Homograph / punycode detection pill (hidden by default)
    const homographPill = document.createElement('span');
    homographPill.classList.add('gsi-pill', 'gsi-pill-fail');
    homographPill.textContent = 'SPOOFED DOMAIN ✗';
    homographPill.style.display = 'none';
    stripRow.appendChild(homographPill);

    if (info.homograph?.isHomograph) {
      homographPill.style.display = '';
      homographPill.title = `Domain uses mixed Unicode scripts: ${info.homograph.scripts.join(', ')}`;
    }

    // Divider
    const div2 = document.createElement('span');
    div2.classList.add('gsi-strip-divider');
    div2.textContent = '|';
    stripRow.appendChild(div2);

    // Verdict pill (loading state)
    const verdictPill = createPill('Checking', 'loading', true);
    stripRow.appendChild(verdictPill);

    // Warning pills (hidden by default, shown when detected)
    const bccPill = document.createElement('span');
    bccPill.classList.add('gsi-pill', 'gsi-pill-warn');
    bccPill.textContent = 'BCC';
    bccPill.title = 'You were BCC\u2019d on this email';
    bccPill.style.display = 'none';
    stripRow.appendChild(bccPill);

    const emptyBodyPill = document.createElement('span');
    emptyBodyPill.classList.add('gsi-pill', 'gsi-pill-warn');
    emptyBodyPill.textContent = 'EMPTY';
    emptyBodyPill.title = 'Email body is empty or near-empty';
    emptyBodyPill.style.display = 'none';
    stripRow.appendChild(emptyBodyPill);

    const replyToPill = document.createElement('span');
    replyToPill.classList.add('gsi-pill', 'gsi-pill-fail');
    replyToPill.textContent = 'REPLY-TO ✗';
    replyToPill.title = 'Reply-To domain differs from sender domain';
    replyToPill.style.display = 'none';
    stripRow.appendChild(replyToPill);

    const timestampPill = document.createElement('span');
    timestampPill.classList.add('gsi-pill', 'gsi-pill-warn');
    timestampPill.textContent = 'DELAYED';
    timestampPill.title = `Delivered more than ${timestampDelayThresholdHours()} hours after its Date header`;
    timestampPill.style.display = 'none';
    stripRow.appendChild(timestampPill);

    // Spacer
    const spacer = document.createElement('div');
    spacer.style.flex = '1';
    stripRow.appendChild(spacer);

    // Thread participants chip (right end of the strip); the org list sits under the strip
    const peopleChip = createPeopleChip();
    stripRow.appendChild(peopleChip);
    const peopleList = createPeopleList();

    // Gemini sparkle (hidden until AI check confirms available)
    const geminiIcon = createGeminiIcon();
    geminiIcon.style.display = 'none';
    stripRow.appendChild(geminiIcon);

    // Expand arrow
    const expandArrow = document.createElement('span');
    expandArrow.classList.add('gsi-strip-expand');
    expandArrow.textContent = '\u25BC';
    stripRow.appendChild(expandArrow);

    banner.appendChild(stripRow);
    banner.appendChild(peopleList);

    // Profile image retry — Gmail lazy-loads avatar images, so retry at
    // increasing intervals to catch late-arriving photos.
    if (!tryAddProfileImage()) {
      setTimeout(() => { if (banner.isConnected) tryAddProfileImage(); }, 500);
      setTimeout(() => { if (banner.isConnected && !stripRow.querySelector('.gsi-profile-img')) tryAddProfileImage(); }, 1500);
      setTimeout(() => { if (banner.isConnected && !stripRow.querySelector('.gsi-profile-img')) tryAddProfileImage(); }, 3000);
      setTimeout(() => { if (banner.isConnected && !stripRow.querySelector('.gsi-profile-img')) tryAddProfileImage(); }, 5000);
    }

    // --- AI summary line (below strip, always visible) ---
    const aiLine = document.createElement('div');
    aiLine.classList.add('gsi-ai-line');
    aiLine.style.display = 'none'; // hidden until AI availability confirmed

    const aiSparkle = createSparkleSvg(14, '#9aa0a6');
    aiLine.appendChild(aiSparkle);

    const aiLineText = document.createElement('span');
    aiLineText.classList.add('gsi-ai-line-text', 'gsi-ai-line-loading');
    aiLineText.textContent = 'Analyzing\u2026';
    aiLine.appendChild(aiLineText);

    banner.appendChild(aiLine);

    // INTRO line: takes the AI slot once AI is done and its verdict is Ok,
    // or AI is unavailable (line hidden). Caution/Reject and failures keep it.
    const syncIntroLine = () => {
      const action = introLineAction(bannerState);
      // Rows changed and the thread no longer qualifies: restore the AI line.
      if (action === 'clear') clearIntroLine(aiLine);
      else if (action === 'render') renderIntroLine(aiLine, bannerState.introText, bannerState.aiVerdict);
    };
    bannerState.onPeople = syncIntroLine;

    // --- Details panel (hidden by default) ---
    const detailsPanel = document.createElement('div');
    detailsPanel.classList.add('gsi-details-panel');

    // Toggle via expand arrow
    expandArrow.addEventListener('click', () => {
      const isOpen = detailsPanel.style.display === 'block';
      detailsPanel.style.display = isOpen ? 'none' : 'block';
      expandArrow.textContent = isOpen ? '\u25BC' : '\u25B2';
    });

    // 1. Favicon / logo source table
    if (info.favicons) {
      const favSection = document.createElement('div');
      favSection.classList.add('gsi-details-section');
      const favLabel = document.createElement('div');
      favLabel.classList.add('gsi-details-label');
      favLabel.textContent = 'Logo Source';
      favSection.appendChild(favLabel);

      const favTable = document.createElement('div');
      favTable.classList.add('gsi-favicon-table');

      const entries = [
        { key: 'sub', label: 'subdomain' },
        { key: 'root', label: 'root' },
        { key: 'www', label: 'www' },
      ];
      for (const { key, label } of entries) {
        const fav = info.favicons[key];
        if (!fav) continue;
        const row = document.createElement('div');
        row.classList.add('gsi-favicon-row');

        const icon = document.createElement('img');
        icon.classList.add('gsi-favicon-icon');
        icon.width = 16;
        icon.height = 16;
        const iconChain = [];
        if (fav.googleUrl) iconChain.push(fav.googleUrl);
        iconChain.push(fav.directUrl);
        iconChain.push(CAUTION_URL);
        let iconIdx = 0;
        icon.onerror = () => { iconIdx++; if (iconIdx < iconChain.length) icon.src = iconChain[iconIdx]; };
        icon.src = iconChain[0];
        row.appendChild(icon);

        const labelEl = document.createElement('span');
        labelEl.classList.add('gsi-favicon-label');
        labelEl.textContent = label;
        row.appendChild(labelEl);

        const domainEl = document.createElement('span');
        domainEl.classList.add('gsi-favicon-domain');
        domainEl.textContent = fav.domain;
        row.appendChild(domainEl);

        favTable.appendChild(row);
      }

      // Source line below the table
      const srcText = document.createElement('div');
      srcText.classList.add('gsi-details-source');
      srcText.textContent = 'Resolving\u2026';
      srcTextEl = srcText;

      favSection.appendChild(favTable);
      favSection.appendChild(srcText);
      detailsPanel.appendChild(favSection);
    }

    // 3. AI analysis details (populated after AI result)
    const aiDetailsSection = document.createElement('div');
    aiDetailsSection.classList.add('gsi-details-section');
    aiDetailsSection.style.display = 'none'; // hidden until AI result
    detailsPanel.appendChild(aiDetailsSection);

    // 4. Debug section (nested collapsible) — built by original sender / debug async block

    banner.appendChild(detailsPanel);

    // Insert before the subject line, but match the width of the email
    // body table below (.ii .a3s = message body, or the parent .gs container).
    // Security runs after insertion so a cached verdict can attach the review
    // prompt to a connected banner.
    subjectEl.parentElement.insertBefore(banner, subjectEl);

    createSecuritySection(
      {
        spf: spfPill, dkim: dkimPill, dmarc: dmarcPill, verdict: verdictPill, timestamp: timestampPill,
        bcc: bccPill, replyTo: replyToPill,
        people: { chip: peopleChip, list: peopleList },
      },
      geminiIcon,
      info,
      envelopeEmail,
      bannerState
    );

    // Size to the email body area rather than the narrow subject wrapper
    function matchBodyWidth() {
      const bodyEl = document.querySelector('.ii .a3s') || document.querySelector('.gs');
      if (bodyEl) {
        const bodyWidth = bodyEl.offsetWidth;
        if (bodyWidth > banner.offsetWidth) {
          banner.style.width = bodyWidth + 'px';
          return true;
        }
      }
      return false;
    }
    if (!matchBodyWidth()) {
      setTimeout(() => { if (banner.isConnected) matchBodyWidth(); }, 300);
      setTimeout(() => { if (banner.isConnected) matchBodyWidth(); }, 1000);
    }

    currentBannerEmail = bannerKey(envelopeEmail);

    // AI spam/phishing analysis (async, won't block banner render)
    const runAiFlow = async (attempt = 0) => {
      const aiStatus = await checkAiAvailable();
      if (!banner.isConnected) return;

      // Always append AI diagnostics (handles race with debug section builder)
      if (attempt === 0) {
      const aiDiagLines = [
        '--- AI Availability ---',
        `available: ${aiStatus.available}`,
        `hasApi: ${aiStatus.hasApi}`,
        `status: ${aiStatus.status}`,
        `statusError: ${aiStatus.statusError || 'none'}`,
        `createError: ${aiStatus.createError || 'none'}`,
        `chromeVersion: ${aiStatus.chromeVersion}`,
      ];
      const debugEl = banner.querySelector('.gsi-debug-content');
      if (debugEl) {
        debugEl.textContent += '\n' + aiDiagLines.join('\n');
      } else {
        banner.__gsiAiDebug = aiDiagLines;
      }
      }

      if (!aiStatus.available) {
        aiLine.style.display = '';
        aiLineText.classList.remove('gsi-ai-line-loading');
        if (aiStatus.status === 'downloading') {
          aiLineText.textContent = 'AI model downloading — safety check will activate automatically';
          // Make "automatically" true: re-check every 30s for up to 10 min
          if (attempt < 20) {
            setTimeout(() => { if (banner.isConnected) runAiFlow(attempt + 1); }, 30000);
          }
        } else if (aiStatus.status === 'downloadable') {
          aiLineText.textContent = '';
          const hint = document.createElement('span');
          hint.textContent = 'Get AI-powered safety checks — ';
          hint.style.cssText = 'color:#5f6368;font-style:italic';
          const enableBtn = document.createElement('button');
          enableBtn.type = 'button';
          enableBtn.textContent = 'Enable local AI model';
          enableBtn.style.cssText = 'font-size:11px;padding:2px 8px;cursor:pointer;border:1px solid #dadce0;border-radius:12px;background:#fff;color:#1a73e8;font-weight:500';
          enableBtn.addEventListener('click', () => {
            enableBtn.disabled = true;
            enableBtn.style.opacity = '0.6';
            enableBtn.textContent = 'Downloading…';
            const reqId = ++headerRequestId;
            pendingAiRequests.set(reqId, (resp) => {
              if (resp.ready) {
                hint.textContent = 'AI model ready — ';
                enableBtn.textContent = 'Reload to activate';
                enableBtn.disabled = false;
                enableBtn.style.opacity = '1';
                enableBtn.onclick = () => location.reload();
              } else {
                enableBtn.disabled = false;
                enableBtn.style.opacity = '1';
                enableBtn.textContent = 'Retry';
                hint.textContent = (resp.error || 'Download failed') + ' — ';
              }
            });
            window.postMessage({ type: 'gsi-download-ai', requestId: reqId }, window.location.origin);
          });
          aiLineText.appendChild(hint);
          aiLineText.appendChild(enableBtn);
        } else if (aiStatus.hasApi) {
          aiLineText.textContent = 'AI safety check ready — restart Chrome to activate';
        } else {
          aiLine.style.display = 'none';
          bannerState.aiUnavailable = true;
        }
        // Unavailable or disabled: nothing more is coming, so the prompt may show.
        // A model that is still downloading is not done until the retries stop.
        const settled = reviewAiAvailabilitySettlement(aiStatus);
        const gaveUp = aiStatus.status === 'downloading' && attempt >= 20;
        if (settled.aiDone || gaveUp) {
          bannerState.aiDone = true;
          if (typeof bannerState.onVerdict === 'function') bannerState.onVerdict();
          syncIntroLine();
        }
        return;
      }

      // Show Gemini icon in strip and AI summary line
      geminiIcon.style.display = '';
      aiLine.style.display = '';

      // BCC / Reply-To pills are set by createSecuritySection(); the same
      // results go to the AI. Resolve the sender the AI scores first
      // (X-Original-Sender only for list-forwarded mail, see aiScoringSender) so link
      // slots are ranked against it in a single extraction.
      const recipientChecks = await bannerState.recipientChecks;
      if (!banner.isConnected) return;
      const scoringSender = aiScoringSender(envelopeEmail, recipientChecks);

      let emailData = extractEmailData(envelopeEmail, scoringSender);

      // Body may not be rendered yet — retry before committing to empty
      if (emailData && (emailData.isEmptyBody || emailData.bodyUnavailable)) {
        await new Promise(r => setTimeout(r, 500));
        if (!banner.isConnected) return;
        emailData = extractEmailData(envelopeEmail, scoringSender);
      }
      // The strip's sender could not be matched to a message: skip analysis
      // rather than analyze another sender's mail. senderUnmatched keeps the
      // review prompt hidden: this is not the same as AI being unavailable.
      if (!emailData) {
        geminiIcon.style.display = 'none';
        aiLine.style.display = 'none';
        bannerState.aiUnavailable = true;
        bannerState.senderUnmatched = true;
        bannerState.aiDone = true;
        if (typeof bannerState.onVerdict === 'function') bannerState.onVerdict();
        syncIntroLine();
        return;
      }

      const msgResult = getMessageId(envelopeEmail);
      if (msgResult) {
        emailData.messageId = msgResult.id;
        const cached = securityCache.get(msgResult.id);
        if (cached) {
          emailData.auth = { spf: cached.spf, dkim: cached.dkim, dmarc: cached.dmarc, gatewaySpf: cached.gatewaySpf };
        }
      }

      if (emailData.isEmptyBody) {
        emptyBodyPill.style.display = '';
      }

      emailData.senderEmail = scoringSender;
      // The prompt shows the envelope (whose domain the auth results cover)
      // and any X-Original-Sender claim as separate fields; the claim is
      // always labelled unverified (#85).
      emailData.envelopeEmail = envelopeEmail;
      if (scoringSender !== envelopeEmail) emailData.scoredOriginalSender = true;
      const claimed = claimedOriginalSender(envelopeEmail, recipientChecks);
      if (claimed) emailData.claimedOriginalSender = claimed;
      if (recipientChecks) {
        if (recipientChecks.recipientStatus === 'bcc' || recipientChecks.recipientStatus === 'direct') {
          emailData.recipientStatus = recipientChecks.recipientStatus;
        }
        if (recipientChecks.replyToMismatch) {
          emailData.replyToMismatch = recipientChecks.replyToMismatch;
        }
      }

      // Thread context (criteria 1 and 7): wait for the people pass, capped so
      // a slow print view or header fetch never stalls the AI line for long.
      if (bannerState.peopleSettled) {
        await Promise.race([bannerState.peopleSettled, new Promise(r => setTimeout(r, PEOPLE_CONTEXT_WAIT_MS))]);
        if (!banner.isConnected) return;
      }
      const ownSenderDomains = [emailData.senderEmail, envelopeEmail]
        .filter(e => typeof e === 'string' && e.includes('@'))
        .map(e => getRootDomain(e.split('@').pop().toLowerCase()));
      const threadContext = buildAiThreadContext(bannerState.peopleRows, ownSenderDomains);
      if (threadContext) emailData.thread = threadContext;

      function applyAiResult(result) {
        const settled = reviewAiResultSettlement(result, bannerState.aiVerdict);
        bannerState.aiDone = settled.aiDone;
        bannerState.aiVerdict = settled.ai;
        const failed = settled.failed;

        // Reset gemini icon classes
        geminiIcon.classList.remove('gsi-gemini-ok', 'gsi-gemini-caution', 'gsi-gemini-reject', 'gsi-gemini-neutral');

        if (failed) {
          geminiIcon.classList.add('gsi-gemini-neutral');
          // Update AI line with failure message
          aiLineText.classList.remove('gsi-ai-line-loading');
          aiLineText.textContent = result && result.timeout
            ? 'AI safety check timed out — try restarting your browser'
            : 'AI safety check unavailable';

          // Add retry button to AI line
          const refreshBtn = document.createElement('button');
          refreshBtn.classList.add('gsi-ai-refresh-btn');
          refreshBtn.type = 'button';
          refreshBtn.title = 'Re-run AI analysis';
          refreshBtn.setAttribute('aria-label', 'Re-run AI analysis');
          refreshBtn.textContent = '\u21BB';
          refreshBtn.addEventListener('click', () => {
            aiLineText.classList.add('gsi-ai-line-loading');
            aiLineText.textContent = 'Retrying\u2026';
            const oldBtn = aiLine.querySelector('.gsi-ai-refresh-btn');
            if (oldBtn) oldBtn.remove();
            // Clear previous AI details
            aiDetailsSection.style.display = 'none';
            while (aiDetailsSection.firstChild) aiDetailsSection.removeChild(aiDetailsSection.firstChild);
            requestAiAnalysis(emailData, { skipCache: true }).then((retryResult) => {
              applyAiResult(retryResult);
            });
          });
          aiLine.appendChild(refreshBtn);
        } else {
          const colorMap = { Ok: 'gsi-gemini-ok', Caution: 'gsi-gemini-caution', Reject: 'gsi-gemini-reject' };
          geminiIcon.classList.add(colorMap[result.verdict] || 'gsi-gemini-caution');

          // Update AI line with verdict pill + summary
          aiLineText.classList.remove('gsi-ai-line-loading');
          const verdictConfig = AI_VERDICTS[result.verdict] || AI_VERDICTS.Caution;
          const aiPill = document.createElement('span');
          aiPill.classList.add('gsi-ai-verdict', verdictConfig.cls);
          aiPill.textContent = verdictConfig.label;

          // Replace loading text with pill + summary
          aiLineText.textContent = '';
          aiLineText.appendChild(aiPill);
          if (result.summary) {
            aiLineText.appendChild(document.createTextNode(' ' + result.summary));
          } else if (result.reasons && result.reasons.length > 0) {
            aiLineText.appendChild(document.createTextNode(' ' + result.reasons[0]));
          } else if (result.verdict === 'Ok') {
            aiLineText.appendChild(document.createTextNode(' No concerns detected'));
          }

          // Add retry button
          const refreshBtn = document.createElement('button');
          refreshBtn.classList.add('gsi-ai-refresh-btn');
          refreshBtn.type = 'button';
          refreshBtn.title = 'Re-run AI analysis';
          refreshBtn.setAttribute('aria-label', 'Re-run AI analysis');
          refreshBtn.textContent = '\u21BB';
          refreshBtn.addEventListener('click', () => {
            aiLineText.classList.add('gsi-ai-line-loading');
            aiLineText.textContent = 'Retrying\u2026';
            const oldBtn = aiLine.querySelector('.gsi-ai-refresh-btn');
            if (oldBtn) oldBtn.remove();
            aiDetailsSection.style.display = 'none';
            while (aiDetailsSection.firstChild) aiDetailsSection.removeChild(aiDetailsSection.firstChild);
            requestAiAnalysis(emailData, { skipCache: true }).then((retryResult) => {
              applyAiResult(retryResult);
            });
          });
          aiLine.appendChild(refreshBtn);

          // Populate AI details section with full reasons
          if (result.reasons && result.reasons.length > 0) {
            aiDetailsSection.style.display = '';
            const aiLabel = document.createElement('div');
            aiLabel.classList.add('gsi-details-label');
            aiLabel.textContent = 'AI Analysis';
            aiDetailsSection.appendChild(aiLabel);

            const detailPill = document.createElement('span');
            detailPill.classList.add('gsi-ai-verdict', verdictConfig.cls);
            detailPill.textContent = verdictConfig.label;
            aiDetailsSection.appendChild(detailPill);

            const list = document.createElement('ul');
            list.classList.add('gsi-ai-reasons');
            for (const reason of result.reasons) {
              const li = document.createElement('li');
              li.classList.add('gsi-ai-reason-item');
              li.textContent = reason;
              list.appendChild(li);
            }
            aiDetailsSection.appendChild(list);
          }
        }

        if (result && result.debug) {
          appendAiDebugLines(banner, result);
        }
        if (typeof bannerState.onVerdict === 'function') bannerState.onVerdict();
        syncIntroLine();
      }

      const result = await requestAiAnalysis(emailData);
      if (!banner.isConnected) return; // banner was removed while waiting
      applyAiResult(result);
    };
    runAiFlow();

    // Detect original sender for Google Groups / mailing list emails
    (async () => {
      const msgResult = getMessageId(envelopeEmail);
      if (!msgResult) return;

      const result = await fetchEmailHeaders(msgResult.id);
      if (result.error) return;

      let originalSender = null;
      if (result.authData?.originalSender) {
        originalSender = result.authData.originalSender;
      } else if (result.headers) {
        const ml = parseMailingListHeaders(result.headers);
        if (ml) originalSender = ml.originalSender;
      }

      // Find details panel for debug + original sender rows
      let detailsPanelEl = banner.querySelector('.gsi-details-panel');
      if (!detailsPanelEl) return; // should always exist in new layout

      // DEBUG: collapsible section in details panel (collapsed by default)
      const debugWrap = document.createElement('div');
      debugWrap.classList.add('gsi-debug-section');
      const debugHeader = document.createElement('div');
      debugHeader.classList.add('gsi-debug-header');
      const debugChevron = document.createElement('span');
      debugChevron.style.cssText = 'font-size:9px;display:inline-block;transition:transform 0.15s';
      debugChevron.textContent = '\u25B6';
      debugHeader.appendChild(debugChevron);
      debugHeader.appendChild(document.createTextNode(' Debug'));
      const debugContent = document.createElement('div');
      debugContent.classList.add('gsi-debug-content');
      // Build debug lines
      const debugLines = [
        `GSI version: ${chrome.runtime.getManifest().version}`,
        `envelope: ${envelopeEmail || '(none)'} | X-Original-Sender: ${originalSender || '(not found)'} | path: ${result.authData ? 'HTML' : 'raw'}`,
      ];

      if (result.headers) {
        // Raw headers available — show actual header lines
        const rawHeaders = extractRawHeaderLines(result.headers, [
          'Authentication-Results',
          'Received-SPF',
          'DKIM-Signature',
          'Reply-To',
        ]);
        if (rawHeaders['Authentication-Results']) {
          for (const line of rawHeaders['Authentication-Results']) {
            debugLines.push(line);
          }
        }
        if (rawHeaders['Received-SPF']) {
          for (const line of rawHeaders['Received-SPF']) {
            debugLines.push(line);
          }
        }
        if (rawHeaders['DKIM-Signature']) {
          for (const line of rawHeaders['DKIM-Signature']) {
            debugLines.push(line);
          }
        }
        if (rawHeaders['Reply-To']) {
          for (const line of rawHeaders['Reply-To']) {
            debugLines.push(line);
          }
        }
      } else if (result.authData) {
        // HTML path — show the raw header lines that were extracted, and say so
        // when Authentication-Results is missing (auth is then unknown)
        const raw = result.authData.rawHeaderLines || {};
        for (const lines of Object.values(raw)) {
          for (const line of lines) {
            debugLines.push(line);
          }
        }
        if (!raw['Authentication-Results']) {
          debugLines.push('Authentication-Results: not found in raw header block (auth unknown)');
        }
      }

      // Country Resolution
      debugLines.push('--- Country Resolution ---');
      if (info.countryCode) {
        debugLines.push(`Country Code: ${info.countryCode}`);
        debugLines.push(`Country Name: ${info.countryName || '(unknown)'}`);
        debugLines.push(`Method: ${info.countryMethod || 'unknown'}`);
      } else {
        debugLines.push('Status: (no ccTLD detected)');
      }

      debugLines.push(`BIMI: ${info.logoSource === 'bimi' ? 'pass (DNS)' : 'none'}`);

      // Reply-To diagnostics. Same rule as the pill: X-Original-Sender counts
      // only when list-forwarded (computeRecipientChecks()).
      const debugChecks = computeRecipientChecks(result, envelopeEmail);
      let replyToHeader = null;
      if (result.authData) {
        const all = Array.isArray(result.authData.replyToAll) ? result.authData.replyToAll : [];
        replyToHeader = all.length > 1 ? all.join(' | ') : (result.authData.replyTo || null);
      } else if (result.headers) {
        const rh = parseRecipientHeaders(rawHeaderBlockOf(result.headers));
        if (rh) replyToHeader = rh.replyToAll && rh.replyToAll.length > 1 ? rh.replyToAll.join(' | ') : rh.replyTo;
      }
      const replyToMismatch = debugChecks.replyToMismatch;
      debugLines.push('--- Reply-To ---');
      debugLines.push(`From: ${envelopeEmail || '(none)'}`);
      debugLines.push(`Reply-To: ${replyToHeader || '(not set)'}`);
      if (debugChecks.origSender) debugLines.push(`X-Original-Sender: ${debugChecks.origSender}`);
      debugLines.push(`List-forwarded: ${debugChecks.listForwarded ? 'yes (X-Original-Sender honored)' : 'no'}`);
      debugLines.push(`Mismatch: ${!replyToMismatch ? 'no'
        : replyToMismatch.unreadable
          ? `YES — Reply-To list could not be read unambiguously (sender ${replyToMismatch.senderDomain})`
          : `YES — replies go to ${replyToMismatch.replyToDomain} instead of ${replyToMismatch.senderDomain}`}`);

      // BCC detection diagnostics (compute here since the other IIFE may not have finished)
      {
        let rh = null;
        if (result.authData) {
          rh = {
            to: result.authData.toHeader || '',
            cc: result.authData.ccHeader || '',
            bcc: result.authData.bccHeader || '',
            deliveredTo: result.authData.deliveredTo || '',
            isMailingList: result.authData.isMailingList || false,
          };
        } else if (result.headers) {
          rh = parseRecipientHeaders(rawHeaderBlockOf(result.headers));
        }
        const bccSt = detectBccStatus(rh);
        debugLines.push('--- BCC Detection ---');
        debugLines.push(`deliveredTo: ${rh?.deliveredTo || '(none)'}`);
        debugLines.push(`To: ${(rh?.to || '(none)').substring(0, 300)}`);
        debugLines.push(`Cc: ${(rh?.cc || '(none)').substring(0, 300)}`);
        if (rh?.bcc) debugLines.push(`Bcc: ${rh.bcc.substring(0, 300)}`);
        debugLines.push(`status: ${bccSt || '(null)'}`);
      }

      // Timestamp anomaly diagnostics: exact sent/received times for transparency
      {
        const ts = getTimestampHeaders(result);
        const a = analyzeTimestamps(ts.dates, ts.received);
        const threshold = timestampDelayThresholdHours();
        debugLines.push('--- Timestamps ---');
        debugLines.push(`Date values (${ts.dates.length}): ${ts.dates.length ? ts.dates.join(' | ') : '(not found)'}`);
        debugLines.push(`Date used (oldest): ${a.sentTime ? a.sentTime.toISOString() : '(none parseable)'}`);
        debugLines.push(`Received (last hop): ${a.receivedTime ? a.receivedTime.toISOString() : '(not found)'}`);
        debugLines.push(`Delayed >${threshold}h: ${a.flagged ? `YES — ${a.delayHours}h` : 'no'}`);
      }

      // Profile image diagnostics
      const pd = banner.__gsiProfileDebug;
      if (pd) {
        debugLines.push('--- Profile Image ---');
        debugLines.push(`hovercard el: ${pd.hovercardFound ? `${pd.hovercardTag} .${pd.hovercardClass}` : 'not found'} | matched: ${pd.matchedUrl ? pd.matchSource : 'no'}`);
        if (pd.candidates.length > 0) {
          for (const c of pd.candidates) {
            debugLines.push(`  ${c}`);
          }
        }
        if (pd.matchedUrl) debugLines.push(`profile URL: ${pd.matchedUrl}`);
        if (pd.domSnippet) debugLines.push(`DOM near hovercard:\n${pd.domSnippet}`);
      }

      // Include AI diagnostics if the AI block finished before the debug section was built
      if (banner.__gsiAiDebug) {
        debugLines.push(...banner.__gsiAiDebug);
        delete banner.__gsiAiDebug;
      }

      debugContent.textContent = debugLines.join('\n');
      debugHeader.addEventListener('click', () => {
        const isOpen = debugContent.style.display === 'block';
        debugContent.style.display = isOpen ? 'none' : 'block';
        debugChevron.textContent = isOpen ? '\u25B6' : '\u25BC';
      });
      debugWrap.appendChild(debugHeader);
      debugWrap.appendChild(debugContent);
      detailsPanelEl.appendChild(debugWrap);

      if (!originalSender || !envelopeEmail || originalSender === envelopeEmail) return;

      // #87: the strip shows X-Original-Sender's domain, logo and avatar only
      // for genuinely list-forwarded mail (debugChecks.listForwarded, the same
      // gate the AI uses). Otherwise the strip keeps the envelope and the
      // claim is labelled unverified (strip domain tooltip + details row).
      if (debugChecks.listForwarded !== true) {
        const claimed = unverifiedRelayClaim(envelopeEmail, debugChecks);
        if (!claimed) return;
        const claimLabel = `Claims original sender ${claimed} (unverified)`;
        const claimDomainEl = banner.querySelector('.gsi-strip-row .gsi-strip-domain');
        if (claimDomainEl) claimDomainEl.title = claimLabel;

        const claimSection = document.createElement('div');
        claimSection.classList.add('gsi-details-section', 'gsi-claim-unverified');
        const claimHead = document.createElement('div');
        claimHead.classList.add('gsi-details-label');
        claimHead.textContent = 'Original Sender — unverified';
        claimSection.appendChild(claimHead);
        const claimRow = document.createElement('div');
        claimRow.classList.add('gsi-details-row');
        claimRow.textContent = claimLabel;
        claimSection.appendChild(claimRow);
        const debugEl = detailsPanelEl.querySelector('.gsi-debug-section');
        if (debugEl) detailsPanelEl.insertBefore(claimSection, debugEl);
        else detailsPanelEl.appendChild(claimSection);
        return;
      }

      // Past the gate, show exactly the sender the AI scores: the gated
      // debugChecks.origSender (header block), not a separately parsed value
      const verifiedOrigSender = aiScoringSender(envelopeEmail, debugChecks);
      if (!verifiedOrigSender || verifiedOrigSender === envelopeEmail) return;
      const origInfo = await requestSenderInfo(verifiedOrigSender);
      if (!origInfo) return;

      // Update strip row with original sender info
      const oldLogo = banner.querySelector('.gsi-logo');
      const stripRowEl = banner.querySelector('.gsi-strip-row');
      if (oldLogo && stripRowEl) {
        const newLogo = createLogoImg(origInfo, (sourceKey) => {
          if (srcTextEl) {
            srcTextEl.textContent = SOURCE_DETAIL_LABELS[sourceKey] || sourceKey;
          }
        });
        oldLogo.replaceWith(newLogo);

        // Update profile image to original sender's photo
        const oldProfile = stripRowEl.querySelector('.gsi-profile-link, .gsi-profile-img');
        const origProfileResult = extractProfileImageUrl(verifiedOrigSender);
        const profileImg = origProfileResult.url
          ? createProfileLink(origProfileResult.url, origProfileResult.debug?.dataName || 'Sender profile', verifiedOrigSender)
          : createSenderSearchFallback(verifiedOrigSender, origProfileResult.placeholderUrl);
        stripRowEl.dataset.gsiProfileSender = verifiedOrigSender;
        if (oldProfile) oldProfile.replaceWith(profileImg);
        else {
          const firstDivider = stripRowEl.querySelector('.gsi-strip-divider');
          if (firstDivider) {
            stripRowEl.insertBefore(profileImg, firstDivider);
          } else {
            stripRowEl.appendChild(profileImg);
          }
        }

        const domainEl = stripRowEl.querySelector('.gsi-strip-domain');
        if (domainEl) {
          const domainA = domainEl.querySelector('a');
          if (domainA) {
            domainA.textContent = origInfo.fullDomain;
            domainA.href = gmailFromSearchHref(origInfo.fullDomain, origInfo.rootDomain === origInfo.fullDomain);
          } else {
            domainEl.textContent = origInfo.fullDomain;
          }
        }

        const rootEl = stripRowEl.querySelector('.gsi-strip-root');
        if (origInfo.rootDomain !== origInfo.fullDomain) {
          if (rootEl) {
            const rootA = rootEl.querySelector('a');
            if (rootA) {
              rootA.textContent = `(${origInfo.rootDomain})`;
              rootA.href = gmailFromSearchHref(origInfo.rootDomain, true);
            } else {
              rootEl.textContent = `(${origInfo.rootDomain})`;
            }
          } else {
            const newRoot = document.createElement('span');
            newRoot.classList.add('gsi-strip-root');
            const newRootLink = document.createElement('a');
            newRootLink.href = gmailFromSearchHref(origInfo.rootDomain, true);
            newRootLink.target = '_top';
            newRootLink.textContent = `(${origInfo.rootDomain})`;
            newRoot.appendChild(newRootLink);
            if (domainEl && domainEl.nextSibling) {
              stripRowEl.insertBefore(newRoot, domainEl.nextSibling);
            } else {
              stripRowEl.appendChild(newRoot);
            }
          }
        } else if (rootEl) {
          rootEl.remove();
        }

        // Update external-link icon to point to original root domain
        const extLinkEl = stripRowEl.querySelector('.gsi-external-link');
        if (extLinkEl) {
          extLinkEl.href = `https://${origInfo.rootDomain}`;
          extLinkEl.title = origInfo.rootDomain;
        }

        const groupDomain = envelopeEmail.split('@')[1];
        const viaBadge = document.createElement('span');
        viaBadge.classList.add('gsi-via-badge');
        viaBadge.textContent = `via ${groupDomain}`;
        // Insert before the first divider
        const firstDivider = stripRowEl.querySelector('.gsi-strip-divider');
        if (firstDivider) {
          stripRowEl.insertBefore(viaBadge, firstDivider);
        } else {
          stripRowEl.appendChild(viaBadge);
        }
      }

      // Add original sender section to details panel
      const origSection = document.createElement('div');
      origSection.classList.add('gsi-details-section');

      const origLabel = document.createElement('div');
      origLabel.classList.add('gsi-details-label');
      origLabel.textContent = `Original Sender \u2014 ${origInfo.fullDomain}`;
      origSection.appendChild(origLabel);

      // Original sender security info
      const origAuth = resolveAuthResults(result);

      const checks = [
        { key: 'spf', label: 'SPF' },
        { key: 'dkim', label: 'DKIM' },
        { key: 'dmarc', label: 'DMARC' },
      ];
      for (const check of checks) {
        const row = document.createElement('div');
        row.classList.add('gsi-details-row');
        const value = origAuth?.[check.key];
        row.textContent = `${check.label}: ${value || 'n/a'}`;
        origSection.appendChild(row);
      }

      // BIMI for original sender
      const bRow = document.createElement('div');
      bRow.classList.add('gsi-details-row');
      bRow.textContent = `BIMI: ${origInfo.logoSource === 'bimi' ? 'pass (DNS)' : 'none'}`;
      origSection.appendChild(bRow);

      // Insert before debug section
      const existingDebug = detailsPanelEl.querySelector('.gsi-debug-section');
      if (existingDebug) {
        detailsPanelEl.insertBefore(origSection, existingDebug);
      } else {
        detailsPanelEl.appendChild(origSection);
      }
    })();
  }

  /**
   * Banner refresh key: the full sender address plus the resolved message id,
   * so expanding a different message (same domain or not) rebuilds the banner
   * instead of leaving another message's verdict on screen.
   */
  function bannerKey(email) {
    const msg = getMessageId(email);
    return `${normEmail(email)}|${msg ? msg.id : ''}`;
  }

  async function processEmailView() {
    const email = getEmailFromView();
    if (!email) return;

    // If Gmail keyboard navigation destroyed the banner DOM, reset tracking
    if (currentBannerEmail && !document.getElementById('gsi-banner')) {
      currentBannerEmail = null;
    }
    // Don't re-insert if already showing for this sender and message
    const key = bannerKey(email);
    if (currentBannerEmail === key) return;

    const info = await requestSenderInfo(email);
    if (!info) return;
    insertBanner(info, email);
  }

  // --- MutationObserver ---

  let observerActive = false;
  let activeObserver = null;

  function scan() {
    if (!contextValid) {
      // Extension was updated mid-session; show refresh nudge on email views
      if (document.querySelector('.hP')) showStaleNudge();
      else removeBanner();
      return;
    }

    // Process inbox rows
    const rows = document.querySelectorAll('.zA:not([data-gsi-processed])');
    rows.forEach(processInboxRow);

    // Process email view if subject line is present
    const subjectEl = document.querySelector('.hP');
    if (subjectEl) {
      processEmailView();
      // Check messages the user has expanded (new data-legacy-message-id).
      if (document.getElementById('gsi-banner')) {
        checkExpandedMessages(expandedMessageChecks, document, fetchEmailHeaders);
      }
    } else {
      // Navigated away from email view — clean up banner
      if (currentBannerEmail) removeBanner();
    }
  }

  function startObserver() {
    if (observerActive) return;
    observerActive = true;

    // Initial scan
    scan();

    activeObserver = new MutationObserver(() => {
      scan();
    });

    activeObserver.observe(document.body, { childList: true, subtree: true });
  }

  // Wait for Gmail to load, then start
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver);
  } else {
    startObserver();
  }
})();
