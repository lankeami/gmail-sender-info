# Gmail Sender Info

Chrome extension that displays sender domain information in Gmail.

## Architecture

```
gmail-sender-info/
├── manifest.json           # Manifest V3
├── src/
│   ├── content.js          # MutationObserver, tooltip, banner, logo fallback chain
│   ├── background.js       # Service worker: BIMI DNS lookup, caching
│   ├── page-fetch.js       # MAIN world: fetches raw headers, AI analysis (Gemini Nano)
│   ├── security-cache.js   # Bounded in-memory cache (5 min TTL, 20 entries max) for auth results
│   └── styles.css          # Styles for tooltip (#gsi-tooltip) and banner (#gsi-banner)
├── images/
│   ├── icon.svg            # Source SVG for icon (512×512)
│   ├── icon{16,48,128}.png # Extension icons (generated from icon.svg)
│   ├── promo-small.png     # Chrome Web Store small promo tile (440×280)
│   ├── promo-large.png     # Chrome Web Store large/marquee promo tile (1400×560)
│   └── caution.svg         # Amber warning triangle fallback
├── tests/
│   ├── parse-auth-results.js    # Auth-results parser assertions (node tests/parse-auth-results.js); extracts the parsers from src/ at runtime
│   ├── timestamp-anomaly.js     # Date vs Received delay detection assertions (node tests/timestamp-anomaly.js)
│   ├── header-fetch-dedupe.js   # In-flight fetch sharing assertions (node tests/header-fetch-dedupe.js)
│   ├── security-cache-expiry.js # Cache TTL and size-cap assertions (node tests/security-cache-expiry.js)
│   ├── html-recipient-headers.js # Header-block-only parsing assertions (node tests/html-recipient-headers.js)
│   ├── auth-html-spoofing.js     # HTML-path SPF/DKIM/DMARC come only from the topmost Authentication-Results (node tests/auth-html-spoofing.js)
│   ├── profile-fallback-style.js # .gsi-profile-fallback is 20x20, round, grey glyph, hover matches .gsi-profile-link (node tests/profile-fallback-style.js)
│   ├── profile-fallback-flow.js  # jsdom: fallback inserted once, replaced by a photo, swapped back on onerror; Groups slot not overwritten by envelope retries (node tests/profile-fallback-flow.js)
│   ├── thread-message-ids.js     # getThreadMessageIds (latest 20 newest-first, dedupe, older count, no auto-expand) and fetchThreadMessageHeaders (concurrency 3, dedupe) (node tests/thread-message-ids.js)
│   └── ws-version.js             # Lockfile ws (jsdom test dep) is >= 8.23.0 and dev-only; enforced by the `overrides` entry in package.json (node tests/ws-version.js)
└── CLAUDE.md
```

## Key Selectors (Gmail DOM)

- `.zA` — Inbox row
- `.hP` — Subject line in email view
- `.gD[email]` — Sender element in email view
- `.yW span[email]` — Sender in inbox rows

## Message Protocol

**Content → Background:** `{ action: 'getSenderInfo', email: 'user@example.com' }`

**Background → Content:** `{ fullDomain, rootDomain, logoUrl, logoSource, faviconSubUrl, faviconRootUrl, countryCode, countryName, countryMethod }`

**Content → MAIN world (postMessage):** `{ type: 'gsi-check-ai', requestId }`

**MAIN world → Content:** `{ type: 'gsi-ai-available-result', requestId, available, hasApi, status }`

**Content → MAIN world (postMessage):** `{ type: 'gsi-analyze-email', requestId, data: { displayName, senderEmail, subject, bodyText, links, isEmptyBody, recipientStatus, replyToMismatch, auth: { spf, dkim, dmarc, gatewaySpf } }, skipCache }` (`auth` present only when the security cache is populated; `gatewaySpf` triggers an AI prompt note to treat SPF as unknown)

**MAIN world → Content:** `{ type: 'gsi-ai-analysis-result', requestId, verdict: 'Ok'|'Caution'|'Reject', reasons: [...] }` or `{ ..., unavailable: true }`

## Logo Resolution Chain

1. BIMI TXT record on full domain (via dns.google)
2. BIMI TXT record on root domain
3. Google favicon service (subdomain)
4. Google favicon service (root domain)
5. `caution.svg` fallback

## Permissions

- `storage` — Cache BIMI/favicon results (24h TTL)
- `https://dns.google/*` — BIMI DNS-over-HTTPS lookups
- `https://*.gstatic.com/*` — Fetch Google's faviconV2 image to detect the generic globe icon

## Documentation

When changing external services, security measures, permissions, or the sender safety evaluation process, update the corresponding section in `README.md`.

## Generated Assets

When creating or modifying generated assets (icons, images, promotional graphics):

1. **Document why** — Record the reason the asset was created or changed (e.g. Chrome Web Store requirement, design refresh).
2. **Document where** — List the file path and dimensions in both the Architecture tree above and the Chrome Web Store Assets table in `README.md`.
3. **Document what it's used for** — Note the specific context (manifest reference, store listing field, in-extension UI).
4. **Keep source files** — Always commit the editable source (SVG) alongside generated PNGs so assets can be regenerated. Include regeneration commands in `README.md`.

## Design Elements

When creating or modifying UI components (badges, banners, tooltips, icons), document:

1. **CSS class names** — List the class and what it styles.
2. **Verdict/state mapping** — Which visual states exist (colors, visibility, text).
3. **Data flow** — What triggers the element to update (e.g. auth results, logo load).

### Banner Layout (email view) — Compact Strip

The banner (`#gsi-banner`) is a compact horizontal strip with three sections stacked vertically:

#### 1. Main Strip (`.gsi-strip-row`)

| Element | Class | Description |
|---------|-------|-------------|
| Logo | `.gsi-logo` | 24×24 sender logo from BIMI/favicon chain |
| Domain | `.gsi-strip-domain` | 13px bold domain text |
| Root domain | `.gsi-strip-root` | 11px grey `(rootDomain)` shown if different from fullDomain |
| Country flag | `.gsi-country-flag` | Flag emoji from ccTLD lookup. `title` = country name. Hidden for non-ccTLD domains |
| Profile image | `.gsi-profile-link` > `.gsi-profile-img` | 20×20 circular Gmail avatar (only real photos), wrapped in a link (`target=_top`) to `gmailSenderSearchHref(email)` (`#search/from%3A<encoded email>`). Built by `createProfileLink()`. Retries at 500/1500/3000/5000ms; the retry guard checks `.gsi-profile-img`, so retries continue while the fallback is shown |
| Profile fallback | `.gsi-profile-link .gsi-profile-fallback` | 20×20 round grey (`#5f6368` on `#f1f3f4`) generic avatar glyph link with the same border and blue hover border as `.gsi-profile-img`; same href/target as the photo link, title and `aria-label` `Search mail from <email>`, content is Gmail's own placeholder avatar `.gsi-profile-fallback-img` (decorative `<img>`, `alt=""`, `aria-hidden`, fills the circle) when `extractProfileImageUrl()` returns `placeholderUrl` (the sender's Gmail avatar `src` passes `isGoogleDefaultAvatarUrl()`: https `lh*.googleusercontent.com`/`lh*.google.com` `/a/default-user…`), otherwise glyph `.gsi-profile-fallback-icon` (`\u2709\uFE0E`, 11px, `aria-hidden`); a placeholder that fails to load is swapped for the glyph, and a glyph fallback is upgraded to the placeholder on a later retry. The placeholder `<img>` never uses `.gsi-profile-img`, so retries keep looking for a real photo. Built by `createSenderSearchFallback(email, placeholderUrl)` (`createElement`/`textContent` only). Inserted before the first `.gsi-strip-divider` when no photo resolves, on both the banner path (`tryAddProfileImage`) and the original-sender (Google Groups) path, using the resolved original sender's address. A later photo replaces it via the shared `.gsi-profile-link, .gsi-profile-img` selector, so only one profile link exists; a photo's `onerror` swaps the fallback back in (`link.replaceWith(...)`) instead of removing the link. The original-sender path sets `stripRow.dataset.gsiProfileSender`; `tryAddProfileImage` returns early when another sender owns the slot, so late envelope retries cannot swap in the group address's photo. Tested by `tests/domain-search-link.js` and `tests/profile-fallback-flow.js` |
| Via badge | `.gsi-via-badge` | "via domain" for mailing list emails |
| Divider | `.gsi-strip-divider` | `\|` visual separator |
| SPF pill | `.gsi-pill` | Pass (green) / fail (red) / loading (grey). When only `gateway.spf` is present (no direct `spf=`), stays grey with a tooltip explaining the result comes from a gateway relay allow-list |
| DKIM pill | `.gsi-pill` | Same color scheme |
| DMARC pill | `.gsi-pill` | Same color scheme |
| Verdict pill | `.gsi-pill .gsi-pill-verdict` | Trusted (green), Caution (orange), Dangerous (red) |
| BCC pill | `.gsi-pill .gsi-pill-warn` | Orange warning, shown when user is BCC'd (hidden by default) |
| Empty pill | `.gsi-pill .gsi-pill-warn` | Orange warning, shown when email body is empty/near-empty (hidden by default) |
| Reply-To pill | `.gsi-pill .gsi-pill-fail` | Red warning, shown when Reply-To domain differs from sender domain (hidden by default) |
| Delayed pill | `.gsi-pill .gsi-pill-warn` | Orange `DELAYED <n>h/<n>d`, shown when the topmost `Received` timestamp is >24h after the `Date` header (hidden by default) |
| Gemini sparkle | `.gsi-gemini-icon` | 24×24 circle, color matches verdict |
| Expand arrow | `.gsi-strip-expand` | `▼`/`▲` toggles details panel |

**Auth results source:** SPF/DKIM/DMARC/gateway SPF come only from the topmost `Authentication-Results` header, parsed by `parseAuthResults()` in content.js. `resolveAuthResults(result)` handles both paths: raw headers, or on the HTML path `authData.rawHeaderBlock` (any `spf`/`dkim`/`dmarc`/`gatewaySpf` already on `authData` is ignored). page-fetch.js does not read auth values from the page text, so the summary-table Subject and the body cannot set them. With no raw-message `<pre>` or no `Authentication-Results` in the block, auth is null and the verdict is Use Caution. Tested by `tests/auth-html-spoofing.js`.

**Security pill states:** `.gsi-pill-pass` (green), `.gsi-pill-fail` (red), `.gsi-pill-loading` (grey). Show ✓/✗ with label text.

**Verdict pill states:** `.gsi-pill-trusted` (green), `.gsi-pill-caution` (orange), `.gsi-pill-dangerous` (red).

**Warning pill states:** `.gsi-pill-warn` (orange). Shown conditionally for BCC recipient and empty body detection. `.gsi-pill-fail` (red) used for Reply-To mismatch.

**BCC detection:** Compares user's email (from `Delivered-To` header) against `To` and `Cc` headers. If absent from both, user was BCC'd. On the HTML path, `To`, `Cc`, `Bcc`, and `Delivered-To` are extracted from the raw header block only (`rawHeaderBlock` in `authData`, built by `extractRawHeaderBlock()` in page-fetch.js), not from the full page text, so sender-controlled content (summary-table Subject, message body) cannot inject fake values. The block is unfolded and header names match only at line start (first occurrence wins), mirroring `parseRecipientHeaders()`; with no block these fields stay unset. Tested by `tests/html-recipient-headers.js`. Detected via `parseRecipientHeaders()` / `detectBccStatus()` in content.js.

**Empty body detection:** Flagged when `bodyText.trim().length < 10` in `extractEmailData()`.

**Reply-To mismatch detection:** Compares Reply-To header domain (root) against sender From domain (root). If different, shows red pill. On the HTML path, the `Reply-To` header is extracted from the raw header block only (same `rawHeaderBlock` source as BCC detection), preventing injection from the summary table or body. Detected via `parseRecipientHeaders()` / `detectReplyToMismatch()` in content.js. Also fed to AI analysis as a high-severity signal.

**Timestamp anomaly detection:** `getTimestampHeaders()` runs `extractRawHeaderLines()` over the raw headers, or on the HTML path over `authData.rawHeaderBlock`. page-fetch.js `extractRawHeaderBlock()` builds that block from the raw-message `<pre>` only (never the summary table or body), decodes entities once, and stops at the first blank line, so attacker text cannot inject headers. `detectTimestampAnomaly()` compares the **oldest** `Date` (a prepended unsigned `Date` cannot mask a replayed DKIM-signed one) with the timestamp after the last `;` of the topmost `Received` and flags delays >24h. The reported delay is rounded up, so a flagged email never reads "24h". When flagged, it sets `bannerState.delayed` and calls `noteReviewWarning()`, so the review prompt treats the email as a warning (`reviewVerdicts()` feeds `delayed` to `reviewPromptSkipReason` / `reviewPromptWarningEffect`). Runs in `createSecuritySection()` (not gated on AI) and is cached on the security cache entry as `timestampAnomaly`. Exact times go in the pill tooltip and the Debug section (`--- Timestamps ---`). Tested by `tests/timestamp-anomaly.js`.

**Logo-source override:** If the logo chain falls through to caution.svg (source = unknown), the verdict is capped at caution even if SPF/DKIM/DMARC all pass. Coordinated via a shared `bannerState` object.

#### 2. AI Summary Line (`.gsi-ai-line`)

Always visible below the main strip (not inside the expandable details). Uses Chrome's built-in Prompt API (Gemini Nano, Chrome 138+).

| State | Content |
|-------|---------|
| Loading | Grey sparkle + "Analyzing..." italic |
| Result | Colored sparkle + verdict pill (`.gsi-ai-verdict`) + one-line reason text |
| Error | Grey sparkle + "Analysis unavailable" + retry button (`.gsi-ai-refresh-btn`) |
| Unavailable | Line removed entirely |

**Data flow:** On banner insert → check AI availability → show loading → extract email data → send to background → Gemini Nano scores → update AI line with verdict + first reason. Full reasons list shown in details panel.

**Criteria evaluated:**
1. Sender display name vs email address mismatch (brand impersonation)
2. Urgency/threat language in subject and body
3. Link domain discrepancies (excluding link shorteners and subdomains)
4. BCC recipient status (escalates when combined with other signals)
5. Empty body detection (suspicious from unknown senders)
6. Reply-To domain mismatch (replies routed to different domain than sender)

#### 2b. Review Prompt (`.gsi-review-prompt`)

Conditionally visible below the AI line, above the details panel. One calm ask per Gmail tab for a Chrome Web Store rating. Same controls for everyone: no star picker, no rewards, no modal, no toolbar badge. Eligibility is `shouldShowReviewPrompt(state, now, verdicts)` in `content.js`.

**Classes:** `.gsi-review-prompt` (full-width flex row, light blue `#f4f8fe`, padding `8px 14px`, `gap: 8px 12px`, wraps), `.gsi-review-prompt-copy` (`flex: 1`, shrinks), `.gsi-review-prompt-actions` (Rate it, Not now, Report a problem; sits on the right and wraps below the copy on a narrow banner), `.gsi-review-prompt-btn`, `.gsi-review-prompt-primary` (Gmail blue `#1a73e8` pill), `.gsi-review-prompt-secondary` (outlined pill), `.gsi-review-prompt-report` (text link).

**Show conditions (all must be true):**
- Final auth verdict for this email is `trusted` (not `caution` / `dangerous`, and not while the pill still says Checking)
- No DELAYED (timestamp anomaly) warning on this email (`bannerState.delayed`). A DELAYED email counts as a warning: it removes a visible row and sets `gsi_warned_at`
- On-device AI is finished (`aiDone`): a result of `Ok`, a failed run, or AI unavailable/disabled. Not while analysis or a model download is still in progress. `Caution` or `Reject` blocks the row
- No `gsi_review_clicked_at` (already rated — never again)
- `gsi_review_dismiss_count` < 2 (a pre-counter `gsi_review_snoozed_at` counts as 1)
- No `gsi_review_snoozed_at` within the last 30 days
- Not already shown on a final Trusted email during this Gmail tab load. A warning removes the row if it is visible and does not change that flag, and it does not write snooze or dismiss storage. If this tab has not shown the prompt yet, a warning leaves it unshown
- `gsi_first_use_time` is 7+ days ago
- `gsi_email_view_count` >= 20
- `gsi_warned_at` is set, or first use was 30+ days ago

If the auth verdict later drops to caution or dangerous (including the unknown-logo cap), or AI returns Caution/Reject, the row is removed and the in-tab flag stays as it was. The first time any email resolves to caution or dangerous, `gsi_warned_at` is set once. Copy lead is "Checked {count} emails for you."

**User actions:**
- Rate it → new tab to the store reviews page (`noopener`), sets `gsi_review_clicked_at`, never asks again
- Not now → increments `gsi_review_dismiss_count`, sets `gsi_review_snoozed_at` (30 days; the second dismissal is permanent)
- Report a problem → new tab to `support.html` (`noopener`) and counts as Not now

**Storage keys** (`gsi_first_use_time`, `gsi_email_view_count`, `gsi_review_snoozed_at`, `gsi_review_clicked_at`, `gsi_warned_at`, `gsi_review_dismiss_count`) are preserved across `chrome.storage.local.clear()` in the `onInstalled` handler. An old snooze with no dismiss count is rewritten to dismiss count 1 on update.

#### 3. Details Panel (`.gsi-details-panel`)

Hidden by default, toggled by expand arrow. Single-column stacked layout:

1. **Favicon/Logo Source** (`.gsi-favicon-table`) — Comparison table showing subdomain, root, and www favicons with domains. Source line below shows which resolved (BIMI, favicon, unknown)
2. **AI Analysis** — Full bulleted reasons list (`.gsi-ai-reasons` / `.gsi-ai-reason-item`)
3. **Country Resolution** — Country code, country name, and resolution method (in debug section)
4. **Debug** (`.gsi-debug-section`) — Nested collapsible with envelope email, headers, BIMI DNS status, country resolution

## Development

1. Load unpacked at `chrome://extensions/` pointing to this directory
2. Reload after changes
3. Test on Gmail inbox (hover rows) and email view (banner above subject)
