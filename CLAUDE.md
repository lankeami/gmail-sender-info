# Gmail Sender Info

Chrome extension that displays sender domain information in Gmail.

## Architecture

```
gmail-sender-info/
├── manifest.json           # Manifest V3
├── src/
│   ├── content.js          # MutationObserver, tooltip, banner, logo fallback chain, thread participants (people chip, org rows, INTRO line)
│   ├── background.js       # Service worker: BIMI DNS lookup, MX check for To/Cc-only domains (checkDomain), caching
│   ├── page-fetch.js       # MAIN world: fetches raw headers (view=om) and the thread print view (view=pt), AI analysis (Gemini Nano)
│   ├── security-cache.js   # Bounded in-memory cache (5 min TTL, 20 entries max) for auth results; a second instance is threadCache (10 entries)
│   └── styles.css          # Styles for tooltip (#gsi-tooltip) and banner (#gsi-banner)
├── images/
│   ├── icon.svg            # Source SVG for icon (512×512)
│   ├── icon{16,48,128}.png # Extension icons (generated from icon.svg)
│   ├── promo-small.png     # Chrome Web Store small promo tile (440×280)
│   ├── promo-large.png     # Chrome Web Store large/marquee promo tile (1400×560)
│   └── caution.svg         # Amber warning triangle fallback
├── docs/superpowers/specs/  # Design specs, incl. 2026-12-29-thread-participants-design.md and its UI sketch (-sketch.png)
├── tests/
│   ├── helpers/                 # Shared test helpers, not run directly (CI runs tests/*.js only): extract-function.js (brace-matching function extractor for src/ files), page-fetch-handler.js (runPageFetchHandler / htmlPage: HTML-path authData from the real page-fetch.js handler), jsdom-banner.js (bootBanner / openMessage / waitSettledBanner / findPill / waitFor: drives the real content-script banner in jsdom on the raw `headers` or HTML `authData` path)
│   ├── parse-auth-results.js    # Auth-results parser assertions (node tests/parse-auth-results.js); extracts the parsers from src/ at runtime
│   ├── timestamp-anomaly.js     # Date vs Received delay detection assertions (node tests/timestamp-anomaly.js)
│   ├── header-fetch-dedupe.js   # In-flight fetch sharing assertions (node tests/header-fetch-dedupe.js)
│   ├── security-cache-expiry.js # Cache TTL and size-cap assertions (node tests/security-cache-expiry.js)
│   ├── html-recipient-headers.js # Header-block-only parsing assertions (node tests/html-recipient-headers.js)
│   ├── recipient-header-first-wins.js # Raw path (parseRecipientHeaders) and HTML path (page-fetch.js firstHeader()) keep the first Delivered-To/To/Cc/Bcc/Reply-To; a later sender-added Delivered-To cannot hide a BCC; both paths agree (node tests/recipient-header-first-wins.js)
│   ├── reply-to-address-list.js  # detectReplyToMismatch / detectAnyReplyToMismatch / computeRecipientChecks check every address in a Reply-To list on the raw and HTML paths: a second off-domain address is flagged, quoted-comma and encoded-word names parse, same-domain lists stay clean, the original-sender exemption applies only when listForwarded, unreadable lists fail closed (node tests/reply-to-address-list.js)
│   ├── recipient-pills-duplicates.js # jsdom, raw `headers` and HTML `authData` (real page-fetch.js handler): banner BCC pill stays visible with a sender-added Delivered-To; Reply-To pill is raised when any Reply-To is off-domain (first or later, or a later address within one Reply-To line) and stays hidden when all are on the sender's domain (node tests/recipient-pills-duplicates.js)
│   ├── auth-html-spoofing.js     # HTML-path SPF/DKIM/DMARC come only from the topmost Authentication-Results (node tests/auth-html-spoofing.js)
│   ├── profile-fallback-style.js # .gsi-profile-fallback is 20x20, round, grey glyph, hover matches .gsi-profile-link (node tests/profile-fallback-style.js)
│   ├── profile-fallback-flow.js  # jsdom: fallback inserted once, replaced by a photo, swapped back on onerror; Groups slot not overwritten by envelope retries (node tests/profile-fallback-flow.js)
│   ├── thread-message-ids.js     # getThreadMessageIds (at most 20 newest-first, first message always kept, dedupe, no olderCount field, no auto-expand) and fetchThreadMessageHeaders (concurrency 3, dedupe) (node tests/thread-message-ids.js)
│   ├── address-list.js           # parseAddressList: quoted names with commas, encoded words, group syntax, bare addresses, duplicates (node tests/address-list.js)
│   ├── print-view-participants.js # Print-view parser reads only each table.message header rows; body-injected From/To/Cc ignored; display names cannot replace addresses; ambiguous lists and unreadable senders fail closed (node tests/print-view-participants.js)
│   ├── fetch-thread-participants.js # fetchThreadParticipants: one same-origin view=pt GET, malformed perm id rejected (node tests/fetch-thread-participants.js)
│   ├── thread-participants.js    # buildThreadParticipants / groupByOrg / classifyOrg: sender vs To/Cc split, "You", latest-20 cap, row states (node tests/thread-participants.js)
│   ├── expanded-message-checks.js # jsdom: checkExpandedMessages checks newly expanded messages from the MutationObserver, never expands (node tests/expanded-message-checks.js)
│   ├── thread-cache.js           # threadCache: sorted-ID key, 5 min TTL, 10 entries, rows only (node tests/thread-cache.js)
│   ├── check-domain-mx.js        # checkDomainMx + checkDomain message: MX / null MX / NXDOMAIN / A fallback / error -> null, 24h cache (node tests/check-domain-mx.js)
│   ├── lookalike.js              # findLookalike: hyphen, TLD swap, edit distance, confusables skeleton on every label, known <SLD>.<cc> public suffixes, exact match not flagged (node tests/lookalike.js)
│   ├── thread-raw-message.js     # threadRawMessage: undated records kept (date ''), sentByMe, parsed auth, HTML path, null on error/unreadable From (node tests/thread-raw-message.js)
│   ├── sent-by-me.js             # isSentByMeHeaders: sent only when the raw header block has no Authentication-Results or Delivered-To; errors and missing blocks fail closed (node tests/sent-by-me.js)
│   ├── header-block-parity.js    # content.js rawHeaderBlockOf() (raw path, also used by isSentByMeHeaders()) and page-fetch.js extractRawHeaderBlock() (HTML path) end the header block at the same place: the first empty line, never a whitespace-only one; LF, CRLF, mixed endings, folded headers (node tests/header-block-parity.js)
│   ├── header-block-only-recipients.js # threadRawMessage() and the Debug panel BCC status read only the raw header block: body From:/To:/Cc:/Delivered-To: lines after the first empty line change nothing (jsdom for the Debug panel) (node tests/header-block-only-recipients.js)
│   ├── root-domain-parity.js     # getRootDomain in content.js and background.js agree, including com.my / com.co / gob.mx, while registrable pairs (go.tv, co.nu, co.de) collapse to 2 labels, and both MULTI_PART_TLDS lists are identical (node tests/root-domain-parity.js)
│   ├── display-name-mismatch.js  # displayNameMismatch: address or domain in name flagged, plain names untouched (node tests/display-name-mismatch.js)
│   ├── people-chip-flow.js       # jsdom: chip states, auto-expand shows only problem rows, INTRO line, body-injected From/Cc ignored (node tests/people-chip-flow.js)
│   ├── bcc-replyto-no-ai.js      # jsdom: BCC and Reply-To pills render from createSecuritySection() with AI unavailable (node tests/bcc-replyto-no-ai.js)
│   ├── original-sender-gating.js # X-Original-Sender is scored only for list-forwarded mail (Google Groups header in the raw block + googlegroups.com envelope + DMARC pass + topmost X-Original-Authentication-Results dmarc=pass for the claimed domain); a forged header, even on an attacker's own DMARC-passing domain or posted to an attacker-run group, or a custom-domain Group scores the envelope; only the topmost Authentication-Results counts; raw-path parsing stops at the first empty line, never a whitespace-only one; real getRootDomain (co.uk); system prompt ORIGINAL SENDER CLAIMS paragraph; Reply-To suppression follows the same gate; prompt sends Envelope Sender and the claim separately, labelled unverified (node tests/original-sender-gating.js)
│   ├── original-sender-strip-gating.js # jsdom (#87): the strip swaps to X-Original-Sender's domain/logo/avatar + via badge only when listForwarded; a forged X-Original-Sender on an attacker DMARC-pass domain keeps the envelope and is never Trusted for the claimed domain; a Workspace custom-domain group relay is capped at Caution ("Relay trusted, sender unverified") with the claim labelled unverified; genuine googlegroups.com list-forwarded mail is unchanged; a same-org subdomain relay stays Trusted; a reopened message (security cache hit) keeps the cap; the cap writes `gsi_warned_at`; homograph and unknown-logo ordering (node tests/original-sender-strip-gating.js)
│   ├── docs-original-sender-strip.js # Structural doc checks for #87: listForwarded strip gate, unverified claim label, verdict cap, README coverage (node tests/docs-original-sender-strip.js)
│   ├── docs-recipient-first-wins.js # Structural doc checks for #90: CLAUDE.md BCC detection and Reply-To mismatch detection, and README header-block-only parsing, say both the raw path (parseRecipientHeaders()) and the HTML path (firstHeader()) keep the first occurrence, so Gmail's prepended Delivered-To wins (node tests/docs-recipient-first-wins.js)
│   ├── ai-prompt-mismatch.js     # AI prompt: SENDER MISMATCH checks body/subject; verifiedSenders exemption and flagged medium signal; sender-written fields in a random-nonce untrusted block cannot forge trusted labels (node tests/ai-prompt-mismatch.js)
│   ├── review-prompt.js          # shouldShowReviewPrompt eligibility, including peopleWarning (node tests/review-prompt.js)
│   ├── review-prompt-flow.js     # jsdom: once-per-tab review prompt, warnings (DELAYED, people rows) remove the row (node tests/review-prompt-flow.js)
│   ├── domain-search-link.js     # gmailFromSearchHref root vs subdomain search links and profile fallback link (node tests/domain-search-link.js)
│   ├── profile-image-extraction.js # extractProfileImageUrl strategies and placeholder detection (node tests/profile-image-extraction.js)
│   ├── ai-link-hardening.js      # AI link list (#83): exact https Google redirect with http(s) q only, 20 visible + 5 reserved concealed prompt slots end to end, (url, text) dedupe, canonical http(s) hrefs with userinfo stripped and flagged, visible slots by origin (non-sender first) then URL then max 3 texts per URL with hiddenText entries first and "+N more visible links", hiddenText flag, "+N more hidden links" with non-sender origins preferred (node tests/ai-link-hardening.js)
│   ├── email-body-helpers.js     # Module-level body/link helpers extractEmailData uses: realLinkUrl, httpOrigin, shownTextOf, collectBodyLinks (node tests/email-body-helpers.js)
│   ├── extract-email-data-selector.js # findSenderEl matches the envelope case-insensitively without building a selector from it; hostile addresses cannot alter a selector (node tests/extract-email-data-selector.js)
│   ├── postmessage-origin.js     # Every content <-> MAIN world postMessage targets window.location.origin and has a listener (node tests/postmessage-origin.js)
│   ├── bimi-https.js             # lookupBimi returns only https .svg logo URLs (node tests/bimi-https.js)
│   ├── cache-key-domain.js       # Background cache keyed by sender domain with 24h TTL, cleared on install (node tests/cache-key-domain.js)
│   ├── docs-thread-participants.js # Structural doc checks only: spec/sketch present, CLAUDE.md lists the thread-participant classes, states, functions and every test file, README and privacy policy disclose dns.google MX and the print view (node tests/docs-thread-participants.js)
│   ├── print-view-trusted-types.js # Print-view DOMParser parse goes through one cached gsi-print-view Trusted Types policy, so it works under enforced Trusted Types (node tests/print-view-trusted-types.js)
│   ├── banner-message-id.js      # getMessageId() resolves the message owning the strip sender (case-insensitive), fails closed (null) with several messages open and no match; getEmailFromView() uses the latest expanded sender (node tests/banner-message-id.js)
│   ├── people-chip-style.js      # .gsi-people-chip shrinks with ellipsis (min-width 0, overflow hidden), .gsi-strip-row is capped to the banner, .gsi-strip-expand never shrinks, chip title carries the full label (node tests/people-chip-style.js)
│   ├── docs-live-gmail-fixes.js  # Structural doc checks for issue #81: Trusted Types rule, getMessageId() resolution, chip shrink/title, README coverage (node tests/docs-live-gmail-fixes.js)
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

**Content → MAIN world (postMessage):** `{ type: 'gsi-analyze-email', requestId, data: { displayName, senderEmail, envelopeEmail, claimedOriginalSender, scoredOriginalSender, subject, bodyText, links, hiddenLinksOmitted, visibleLinksOmitted, isEmptyBody, bodyUnavailable, recipientStatus, replyToMismatch, auth: { spf, dkim, dmarc, gatewaySpf }, thread: { verifiedSenders: [{ domain, count }], flagged: [{ domain, lookalikeOf, noMail, nameMismatch }] } }, skipCache }` (`senderEmail` is the scored sender from `aiScoringSender()`: `X-Original-Sender` only when `recipientChecks.listForwarded` (set by `computeRecipientChecks()`: `X-Google-Group-Id` in the raw header block, `authData.googleGroup` on the HTML path, an envelope whose root domain (via `addressDomain()`) is `GOOGLE_GROUPS_RELAY_DOMAIN` (`googlegroups.com`), DMARC pass in the topmost `Authentication-Results`, and `dmarc=pass` in the topmost `X-Original-Authentication-Results` with a `header.from` on the `X-Original-Sender`'s root domain (`parseOriginalAuthDmarc()`); only Google can pass DMARC for that domain, so an attacker's own DMARC-passing domain with a self-added `X-Google-Group-Id` does not qualify, a spoofed post to an attacker-run public group (original DMARC none/fail) does not either, and custom-domain Groups fail closed. On the raw path, header parsing stops at the first empty line (`rawHeaderBlockOf()`; a whitespace-only line is folding whitespace, not the end, matching page-fetch.js, so it cannot hide a later Reply-To)), else the envelope; `replyToMismatch` ignores `X-Original-Sender` unless `listForwarded`; `envelopeEmail` is always the envelope; `claimedOriginalSender` (from `claimedOriginalSender()`) is any well-formed `X-Original-Sender` on another domain, trimmed and lowercased; `scoredOriginalSender: true` is set only when `aiScoringSender()` picked `X-Original-Sender`, and `buildAiUserPrompt()` names that header in the `Sender Email:` label only with this flag (otherwise the label is `not the From address`). `buildAiUserPrompt()` adds `Envelope Sender:` when it differs from `senderEmail`, labels a scored original sender and a separate `Claimed original sender` line as unverified and not covered by Authentication (#85, tested by `tests/original-sender-gating.js`); `bodyUnavailable` is set by `extractEmailData()` when the body was withheld (no body in the sender's own container, or not rendered); buildAiUserPrompt then sends no body excerpt and adds the fixed line `Body: not available (... do not treat as empty)` instead of `Body: (empty)`; `auth` present only when the security cache is populated; `gatewaySpf` triggers an AI prompt note to treat SPF as unknown; `thread` is built by `buildAiThreadContext(bannerState.peopleRows, ownSenderDomains)` in content.js after the AI flow awaits `bannerState.peopleSettled` (capped at `PEOPLE_CONTEXT_WAIT_MS` = `THREAD_FETCH_TIMEOUT_MS` + 2s), from `verified` and `flagged` people rows, and is omitted when both lists are empty. `verifiedSenders` never includes the open message's own sender root domain (`emailData.senderEmail` / envelope), and is sent only when 2+ orgs sent messages, so a single DMARC-passing phish cannot exempt itself. `flagged` entries carry structured flags (from the row's `checks`), never free text; page-fetch.js builds the reason from fixed strings and passes `lookalikeOf` through `strictDomain()`; page-fetch.js adds "Other DMARC-authenticated senders in thread" / "Flagged participants" lines to the prompt when it is present)

**Content → Background:** `{ action: 'checkDomain', domain, ownDomain }` → `{ domain, acceptsMail: true|false|null }` (`domain` is the root domain; `{ ..., skipped: 'own' }` when it is your own root domain, `{ error }` for an invalid domain). Sent only for To/Cc-only participant domains by `requestDomainCheck()`. `checkDomainMx()` in background.js queries `dns.google/resolve?type=MX`: an MX answer → `true`; NXDOMAIN or a null MX (`0 .`) only → `false`; no MX but an A record → `true` (RFC 5321 implicit MX); errors/timeouts → `null` (never flagged). Booleans are cached in `chrome.storage.local` for 24h under `gsi_mx:<root domain>`; `null` is not cached. Tested by `tests/check-domain-mx.js`.

**Content → MAIN world (postMessage):** `{ type: 'gsi-fetch-thread-participants', threadPermId, requestId }` (`threadPermId` = `h2.hP[data-thread-perm-id]`, e.g. `thread-f:<dec>`)

**MAIN world → Content:** `{ type: 'gsi-thread-participants-result', requestId, participants: [{ from: { name, email } | null, to: [...], cc: [...], date, unparsed?: true, ambiguous?: true, recipientsUnchecked?: true }] }` or `{ ..., error }`. `fetchThreadParticipants()` in page-fetch.js makes one same-origin GET to the Gmail print view (`?view=pt&search=all&permthid=<threadPermId>`) and parses only the header rows of each `table.message` (sender cell, then `To:`/`Cc:` rows before the body cell); the body cell is never read, so quoted `From:`/`To:`/`Cc:` text in a body cannot add people. `parsePrintViewSender()` takes the name from `<b>` and the address only from the rest of the cell (exactly one `<address>`, or the `<b>` text when it is a bare address); without `<b>` the address must end the cell. An unreadable sender keeps its record as `{ from: null, unparsed: true }`. `parsePrintViewAddressList()` splits To/Cc: a `"` opens a quoted name only at the start of a token and closes only right before `<`; a comma splits only once the token is a complete address; the address is the last `<...>` and must end the token, so a display name such as `Patrick <ceo@victim.com>` cannot stand in for the real address. A list with an unclosed quote, or more `@` than addresses parsed, sets `ambiguous: true` and emits only the strict parse; the `@` of a display name that is exactly its own address (`"bob@x.com" <bob@x.com>`) does not count. Only English `To:`/`Cc:` labels are recognized; when a thread has recipient header rows but no recognized label anywhere (a localized Gmail UI), every record gets `recipientsUnchecked: true`: a neutral whole-thread state, not `ambiguous`, so a non-English Gmail UI shows a grey "Recipients not checked" row (`recipientsUncheckedRow()`, state `recipients-unchecked`, counted as "not checked" on the chip, which turns neutral grey (`.gsi-people-chip-neutral`) instead of blue, suppresses the INTRO line, and is never a review warning) instead of a permanent amber warning. Content side times out after `THREAD_FETCH_TIMEOUT_MS` (10s, `fetchThreadParticipantsViaPage()`). Tested by `tests/print-view-participants.js` and `tests/fetch-thread-participants.js`.

**MAIN world → Content:** `{ type: 'gsi-ai-analysis-result', requestId, verdict: 'Ok'|'Caution'|'Reject', reasons: [...] }` or `{ ..., unavailable: true }`

## Logo Resolution Chain

1. BIMI TXT record on full domain (via dns.google)
2. BIMI TXT record on root domain
3. Google favicon service (subdomain)
4. Google favicon service (root domain)
5. `caution.svg` fallback

## Permissions

- `storage` — Cache BIMI/favicon results (24h TTL)
- `https://dns.google/*` — BIMI DNS-over-HTTPS lookups, and MX lookups for To/Cc-only recipient root domains (thread participants; no new permission). Every query sends `edns_client_subnet=0.0.0.0/0`, so no client IP prefix is forwarded to a sender-chosen nameserver
- `https://*.gstatic.com/*` — Fetch Google's faviconV2 image to detect the generic globe icon

## Trusted Types (MAIN world)

Gmail enforces Trusted Types in the page main world, where `src/page-fetch.js` runs (manifest `world: MAIN`). Any MAIN-world HTML parsing must go through the `gsi-print-view` Trusted Types policy: passing a plain string to `DOMParser.parseFromString()` or `innerHTML` throws `This document requires TrustedHTML assignment`. `toPrintViewHTML()` creates the policy lazily once with `trustedTypes.createPolicy('gsi-print-view', { createHTML: (s) => s })` and caches it; the identity policy is used only for the inert `DOMParser` parse of the print view in `parsePrintViewParticipants()`, never for a live DOM sink. The policy and `toPrintViewHTML()` live in a closure around `parsePrintViewParticipants()` (the only global), so no Gmail page script can reach the identity policy to mint TrustedHTML. It returns the plain string only when `window.trustedTypes` is absent. If `createPolicy` throws, the error propagates (fail closed): `fetchThreadParticipants()` rejects and the people chip stays hidden. page-fetch.js has no other HTML sink. Tested by `tests/print-view-trusted-types.js` (a `DOMParser` stub that throws on plain strings).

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
| Profile fallback | `.gsi-profile-link .gsi-profile-fallback` | 20×20 round grey (`#5f6368` on `#f1f3f4`) generic avatar glyph link with the same border and blue hover border as `.gsi-profile-img`; same href/target as the photo link, title and `aria-label` `Search mail from <email>`, content is Gmail's own placeholder avatar `.gsi-profile-fallback-img` (decorative `<img>`, `alt=""`, `aria-hidden`, fills the circle) when `extractProfileImageUrl()` returns `placeholderUrl` (the sender's Gmail avatar `src` passes `isGoogleDefaultAvatarUrl()`: https `lh*.googleusercontent.com`/`lh*.google.com` `/a/default-user…`), otherwise glyph `.gsi-profile-fallback-icon` (`\u2709\uFE0E`, 11px, `aria-hidden`); a placeholder that fails to load is swapped for the glyph, and a glyph fallback is upgraded to the placeholder on a later retry. The placeholder `<img>` never uses `.gsi-profile-img`, so retries keep looking for a real photo. Built by `createSenderSearchFallback(email, placeholderUrl)` (`createElement`/`textContent` only). Inserted before the first `.gsi-strip-divider` when no photo resolves, on both the banner path (`tryAddProfileImage`) and the original-sender (Google Groups) path, using the resolved original sender's address; the original-sender path runs only when `recipientChecks.listForwarded` is true (#87), otherwise the envelope sender keeps the avatar slot. A later photo replaces it via the shared `.gsi-profile-link, .gsi-profile-img` selector, so only one profile link exists; a photo's `onerror` swaps the fallback back in (`link.replaceWith(...)`) instead of removing the link. The original-sender path sets `stripRow.dataset.gsiProfileSender`; `tryAddProfileImage` returns early when another sender owns the slot, so late envelope retries cannot swap in the group address's photo. Tested by `tests/domain-search-link.js` and `tests/profile-fallback-flow.js` |
| Via badge | `.gsi-via-badge` | "via domain" for mailing list emails. The original-sender strip swap (domain, logo, avatar, via badge) runs only when `recipientChecks.listForwarded` is true (same gate as `aiScoringSender()`, #87). When an `X-Original-Sender` on another organisation (`unverifiedRelayClaim()`: `claimedOriginalSender()` whose root domain, via `getRootDomain()`, differs from the envelope's, so a same-org subdomain relay such as `team@lists.company.com` relaying `alice@company.com` is not a claim) is present but `listForwarded` is false, the strip keeps the envelope's domain and logo, no via badge is added, the strip domain's `title` reads `Claims original sender <address> (unverified)`, and a `.gsi-claim-unverified` details section (`Original Sender — unverified`) is inserted before the Debug section. Past the gate, the swap (`requestSenderInfo()`, avatar, `dataset.gsiProfileSender`) uses `aiScoringSender(envelopeEmail, debugChecks)`, the gated header-block `origSender`, so the strip shows exactly the sender the AI scores. Tested by `tests/original-sender-strip-gating.js` |
| Divider | `.gsi-strip-divider` | `\|` visual separator |
| SPF pill | `.gsi-pill` | Pass (green) / fail (red) / loading (grey). When only `gateway.spf` is present (no direct `spf=`), stays grey with a tooltip explaining the result comes from a gateway relay allow-list |
| DKIM pill | `.gsi-pill` | Same color scheme |
| DMARC pill | `.gsi-pill` | Same color scheme |
| Verdict pill | `.gsi-pill .gsi-pill-verdict` | Trusted (green), Caution (orange), Dangerous (red) |
| BCC pill | `.gsi-pill .gsi-pill-warn` | Orange warning, shown when user is BCC'd (hidden by default) |
| Empty pill | `.gsi-pill .gsi-pill-warn` | Orange warning, shown when email body is empty/near-empty (hidden by default) |
| Reply-To pill | `.gsi-pill .gsi-pill-fail` | Red warning, shown when Reply-To domain differs from sender domain (hidden by default) |
| Delayed pill | `.gsi-pill .gsi-pill-warn` | Orange `DELAYED <n>h/<n>d`, shown when the topmost `Received` timestamp is >24h after the `Date` header (hidden by default) |
| People chip | `.gsi-people-chip` | Thread participants summary at the right end of the strip (before the sparkle). Shrinks first in a narrow reading pane (`flex: 0 1 auto`, `min-width: 0`, `overflow: hidden`, `text-overflow: ellipsis`); `renderPeople()` sets `title` to the full label so truncated text stays readable. `.gsi-strip-row` is capped to the banner (`box-sizing: border-box`, `min-width: 0`, `max-width: 100%`) and `.gsi-strip-expand` keeps `flex-shrink: 0`, so the expand arrow stays visible. Tested by `tests/people-chip-style.js`. See **Thread Participants** below |
| Gemini sparkle | `.gsi-gemini-icon` | 24×24 circle, color matches verdict |
| Expand arrow | `.gsi-strip-expand` | `▼`/`▲` toggles details panel |

**Banner message id:** Tested by `tests/banner-message-id.js`, `tests/extract-email-data-selector.js` and `tests/email-body-helpers.js`.

- **Sender selection.** `getBannerSenderEl()` picks the `.gD[email]` the banner describes: the sender of the latest expanded message (`MESSAGE_CONTAINER_SEL` = `[data-legacy-message-id], [data-message-id]`), not the first `.gD` in the DOM, which can be a collapsed opener with no message id. A message from your address (`getAccountEmail()`) is skipped only once its fetched raw headers confirm you sent it (`confirmedSentByMe(id)`: `isSentByMeHeaders()` on `expandedMessageChecks.results`); a From address alone is spoofable, so an unconfirmed, failed or inbound-looking message is still described, and the banner rebuilds via `bannerKey` when confirmation arrives. Your own latest message is used only when every expanded message is yours. `getEmailFromView()` uses it for the strip's sender. `resolveSenderEl(envelopeEmail)` is the one sender resolver for `getMessageId()`, `extractEmailData()` and `extractProfileImageUrl()`: it returns the banner's own element when it has that address and sits inside an expanded message container, so the selected message's identity is carried through (an unconfirmed own-address spoof is never swapped for your confirmed reply); otherwise `findSenderEl()`, which matches `.gD[email]` case-insensitively in JS (no selector is built from the address), preferring the latest match inside a message container.
- **Message id.** `getMessageId(envelopeEmail)` picks the message whose headers feed the SPF/DKIM/DMARC pills and verdict: from the resolved (case-insensitive) `.gD[email]` it walks up to the container's `data-legacy-message-id`, then to a `data-message-id`. Broad fallbacks apply only when exactly one message is expanded (one `data-legacy-message-id`, or one `data-message-id`) and nothing contradicts that it is the strip sender's (the matched sender sits outside it, or it holds a different sender's `.gD[email]` → null). With several open and no matching sender, or a sole `data-message-id` that cannot be parsed, it returns null, so the verdict is Caution rather than another sender's (possibly passing) auth. The URL hash is used only when no message element exists. `messageKey()` (a container's `data-legacy-message-id`, else its `messageIdHex()`) is the one key for `expandedMessageChecks`: `getThreadMessageIds()` emits it and `getBannerSenderEl()` looks it up. `messageIdHex()` is the only `data-message-id` parser: `#msg-f:<decimal>` / `#msg-a:r<decimal>` and a bare decimal become hex; a hex value with a letter (e.g. `18c0000000000003`) is kept as-is, never read as its digit run.
- **Body and links.** `extractEmailData()` returns null when the envelope matches no sender (the AI flow then skips analysis instead of analyzing another sender's mail and sets `bannerState.senderUnmatched`, which keeps the review prompt hidden). Once a message container is resolved (`.adn`, `.gs` or `MESSAGE_CONTAINER_SEL`), the body comes only from it; a resolved sender with no container gets no body, and document-wide fallbacks apply only when there is no sender. A body that is not rendered (`checkVisibility({ opacityProperty, visibilityProperty, contentVisibilityAuto })` false) or not found yields no text or links and sets `bodyUnavailable` (never `isEmptyBody`). The body and link rules live in module-level helpers (`isRendered`, `hasLayoutBox`, `isTextShown`, `textNodesOf`, `shownTextOf`, `realLinkUrl`, `httpOrigin`, `addressDomain`, `selectVisibleSlots`, `collectBodyLinks`); `extractEmailData()` only resolves the sender and container and puts the results together. Body text is rendered text only, never `textContent`: each text node is kept only when its parent passes the strict `checkVisibility()` (opacity/visibility) and its computed font size is at least 2px; `innerText` is used as-is when nothing is hidden. This does not cover every technique (text colored like the background, clipping and off-screen `text-indent` can still get through), and the AI line is advisory. A link counts as laid out when it or any descendant passes plain `checkVisibility()` (covers `display: contents`), and as visible when it has text a reader can see (same per-text-node rule, so 0/1px link text is concealed) or a rendered image. Visible links (full real URL, visible text) fill up to 20 slots first; concealed ones (laid out, not visible) get a separate cap of 5 and are sent as their http(s) origin only with the fixed text `(hidden link)`, so no concealed wording, path or query reaches the AI; links with no box are dropped; visible links are collected in a first pass (deduped on (real URL, shown text)) and concealed ones in a second (deduped by origin, skipping origins a visible link covers), so a hidden link can never suppress a visible one. Hardening (#83): `realLinkUrl()` unwraps only `https://google.com/url` / `https://www.google.com/url` and only when `q=` parses as an http(s) URL (plain http, `javascript:`, `data:`, free text or an invalid `q=` leave the redirect href itself). Every http(s) result is WHATWG-serialized (tabs/newlines stripped, `\` read as `/`, host lowercased) with userinfo removed; `realLinkUrl(href, true)` keeps userinfo so `collectBodyLinks` can flag `userinfo: true`, rendered in the prompt as `(a link to this URL in the email had a user@ prefix before the host, removed)` (worded about the URL, since a deduped or cap-dropped userinfo anchor also marks kept entries for its URL). Visible links are deduped on (real URL, shown text), so differing anchor texts for one destination all reach the AI; a visible link that also contains concealed text nodes gets `hiddenText: true`, rendered in the prompt as `(contains hidden text)`; when a flagged anchor dedupes onto an earlier plain one (shown text omits concealed nodes, userinfo is stripped), its `hiddenText` / `userinfo` flags are carried onto the kept entry, and a `userinfo` entry dropped by the cap marks the kept entries for its URL. The 20 visible slots are filled in passes: one per distinct http(s) origin (origins other than the sender's first; all non-http(s) hrefs such as `tel:` or `javascript:` share one bucket), then one per distinct URL, then up to 3 texts per URL (`MAX_TEXTS_PER_URL`), then anything left; `hiddenText` entries go first in every pass, and the output keeps document order. The passes live in `selectVisibleSlots(candidates, isOwn, max, maxPerUrl)` (returns the chosen `Set`), whose doc comment holds the invariant `collectBodyLinks` relies on: a dropped hidden-text entry never leaves a plain entry for its URL. Entries left out are counted in `visibleLinksOmitted`. The sender used for own/foreign ranking is the one the AI scores: `extractEmailData(envelopeEmail, linkSenderEmail)` takes it as an optional second argument (default: the envelope), and the AI flow resolves `aiScoringSender()` before extracting, so its single `extractEmailData(envelopeEmail, scoringSender)` call (and the 500 ms empty-body retry) ranks links against `X-Original-Sender` when that is the sender it scores; `emailData.senderEmail` is then set to the same value. `aiScoringSender()` uses `X-Original-Sender` only when `recipientChecks.listForwarded` is true (see `computeRecipientChecks()`: googlegroups.com envelope, `X-Google-Group-Id`, DMARC pass, and an original DMARC pass for the claimed domain), and then only when `addressDomain()` accepts it (exactly one `@`, non-empty local part, a valid hostname with at least two labels; lowercased) and its domain differs case-insensitively from the envelope's; `collectBodyLinks` gets its sender domain from the same helper, so a forged broad value such as `a@com` or `a@b@evil.com` cannot make whole TLDs "own". Concealed entries carry `concealed: true`; origins that are not the sender's domain (or a subdomain of it; a parent domain of the sender counts as foreign) fill the 5 slots first, and the rest are counted in `hiddenLinksOmitted`. `collectBodyLinks(body, cache, senderEmail)` returns `{ links, hiddenLinksOmitted, visibleLinksOmitted }` and `extractEmailData()` passes all three on. `buildAiUserPrompt()` uses the same caps (`MAX_VISIBLE_LINKS` / `MAX_CONCEALED_LINKS`, defined in both functions and kept in sync: 20 visible plus 5 reserved concealed slots, so a full visible list cannot push concealed links out) and adds `  - (+N more visible links)` for an integer `visibleLinksOmitted` > 0 (plus any visible entries over 20) and `  - (+N more hidden links)` for an integer `hiddenLinksOmitted` > 0 (plus any concealed entries over 5). Tested by `tests/ai-link-hardening.js`.
- **Refresh.** `insertBanner()` calls `removeBanner({ keepChecks: true })`: a rebuild in the same thread keeps `expandedMessageChecks` (and its sent-by-you confirmations), so the banner cannot loop through confirm → rebuild → reset → refetch; results reset only when leaving the email view or on a thread change. The refresh check uses `bannerKey(email)` (full address + resolved message id, stored in `currentBannerEmail`), so expanding a different message rebuilds the banner instead of keeping another message's verdict.

**Auth results source:** SPF/DKIM/DMARC/gateway SPF come only from the topmost `Authentication-Results` header, parsed by `parseAuthResults()` in content.js. `resolveAuthResults(result)` handles both paths: raw headers, or on the HTML path `authData.rawHeaderBlock` (any `spf`/`dkim`/`dmarc`/`gatewaySpf` already on `authData` is ignored). page-fetch.js does not read auth values from the page text, so the summary-table Subject and the body cannot set them. With no raw-message `<pre>` or no `Authentication-Results` in the block, auth is null and the verdict is Use Caution. Tested by `tests/auth-html-spoofing.js`.

**Security pill states:** `.gsi-pill-pass` (green), `.gsi-pill-fail` (red), `.gsi-pill-loading` (grey). Show ✓/✗ with label text.

**Verdict pill states:** `.gsi-pill-trusted` (green), `.gsi-pill-caution` (orange), `.gsi-pill-dangerous` (red).

**Warning pill states:** `.gsi-pill-warn` (orange). Shown conditionally for BCC recipient and empty body detection. `.gsi-pill-fail` (red) used for Reply-To mismatch.

**BCC and Reply-To run without AI:** Both are computed in `createSecuritySection()` from the fetched headers (not gated on Gemini Nano), so their pills show when AI is unavailable; the results are still passed to the AI request (`recipientStatus`, `replyToMismatch`). Tested by `tests/bcc-replyto-no-ai.js`.

**BCC detection:** Compares user's email (from `Delivered-To` header) against `To` and `Cc` headers. If absent from both, user was BCC'd. On the HTML path, `To`, `Cc`, `Bcc`, and `Delivered-To` are extracted from the raw header block only (`rawHeaderBlock` in `authData`, built by `extractRawHeaderBlock()` in page-fetch.js), not from the full page text, so sender-controlled content (summary-table Subject, message body) cannot inject fake values. The block is unfolded and header names match only at line start; with no block these fields stay unset. Both the raw path (`parseRecipientHeaders()`) and the HTML path (`firstHeader()` in page-fetch.js) keep the first occurrence of each `Delivered-To`, `To`, `Cc`, `Bcc` and `Reply-To` (first-occurrence-wins), so the Gmail-prepended `Delivered-To` at the top always wins and a later sender-added `Delivered-To` matching `To` cannot hide a BCC. Tested by `tests/html-recipient-headers.js` and `tests/recipient-header-first-wins.js`. Detected via `parseRecipientHeaders()` / `detectBccStatus()` in content.js.

**Empty body detection:** Flagged (`isEmptyBody`) only when a rendered body from the sender's own message container has `bodyText.trim().length < 10` and no rich content, in `extractEmailData()`. When the body is withheld (no body in the resolved container, or `checkVisibility()` says it is not rendered), `bodyUnavailable` is set instead and `isEmptyBody` stays false, so no EMPTY pill and no AI empty-body signal. Tested by `tests/banner-message-id.js`.

**Reply-To mismatch detection:** Compares Reply-To header domain (root) against sender From domain (root). If different, shows red pill. On the HTML path, the `Reply-To` header is extracted from the raw header block only (same `rawHeaderBlock` source as BCC detection), preventing injection from the summary table or body. Both the raw path (`parseRecipientHeaders()`) and the HTML path (`firstHeader()` in page-fetch.js) keep the first occurrence of `Reply-To` (first-occurrence-wins) as `replyTo`, shown in the Debug section, and both paths agree. The mismatch check itself covers every `Reply-To`: no server prepends one, so a sender controls each line and the first is not more trustworthy. Both paths also collect every value in order (`replyToAll` from `parseRecipientHeaders()`, `authData.replyToAll` from page-fetch.js), and `detectAnyReplyToMismatch()` (called by `computeRecipientChecks()`) runs `detectReplyToMismatch()` on each and returns the first mismatch, so a same-domain `Reply-To` first cannot hide an off-domain one below it. Within each line, `detectReplyToMismatch()` checks every address in the list (#92): it splits the value with `parseAddressList()` (quoted names with commas, encoded words, group syntax, bare addresses) and returns the first address whose root domain (`getRootDomain()`) differs from the sender's and from a gated original sender's, so `<billing@sender.com>, <pay@evil.example>` is flagged. Unreadable lists fail closed: a value with no parsed address, or with an `@` outside a closed quoted display name that no parsed address accounts for as a whole token, is a mismatch with `replyToDomain` `(unreadable)`. The return shape `{ replyToEmail, replyToDomain, senderDomain }` is unchanged. Tested by `tests/reply-to-address-list.js`. The Debug section lists all values joined by ` | ` when there is more than one. Tested by `tests/recipient-header-first-wins.js` and `tests/recipient-pills-duplicates.js`. Detected via `parseRecipientHeaders()` / `detectReplyToMismatch()` in content.js. Also fed to AI analysis as a high-severity signal.

**Timestamp anomaly detection:** `getTimestampHeaders()` runs `extractRawHeaderLines()` over the raw headers, or on the HTML path over `authData.rawHeaderBlock`. page-fetch.js `extractRawHeaderBlock()` builds that block from the raw-message `<pre>` only (never the summary table or body), decodes entities once, and stops at the first blank line, so attacker text cannot inject headers. `detectTimestampAnomaly()` compares the **oldest** `Date` (a prepended unsigned `Date` cannot mask a replayed DKIM-signed one) with the timestamp after the last `;` of the topmost `Received` and flags delays >24h. The reported delay is rounded up, so a flagged email never reads "24h". When flagged, it sets `bannerState.delayed` and calls `noteReviewWarning()`, so the review prompt treats the email as a warning (`reviewVerdicts()` feeds `delayed` to `reviewPromptSkipReason` / `reviewPromptWarningEffect`). Runs in `createSecuritySection()` (not gated on AI) and is cached on the security cache entry as `timestampAnomaly`. Exact times go in the pill tooltip and the Debug section (`--- Timestamps ---`). Tested by `tests/timestamp-anomaly.js`.

**Logo-source override:** If the logo chain falls through to caution.svg (source = unknown), the verdict is capped at caution even if SPF/DKIM/DMARC all pass. Coordinated via a shared `bannerState` object.

**Original-sender verdict cap (#87):** "Relay trusted, sender unverified": when the message carries an `X-Original-Sender` on another organisation (`unverifiedRelayClaim()`, root-domain comparison; the AI prompt keeps the exact-host `claimedOriginalSender()`) but `recipientChecks.listForwarded` is not true (a forged header, or a Workspace custom-domain group that rewrites From to `Name via Group <group@company.com>`), the envelope's passing SPF/DKIM/DMARC proves only the relay, so `originalSenderVerdict(verdictKey, envelopeEmail, recipientChecks)` returns `{ verdictKey, claim }` (claim set only when it capped `trusted` at `caution`) in `createSecuritySection()` (after the logo-source cap, before the homograph override, so a homograph stays dangerous and an already-capped unknown logo gets no relay tooltip); the verdict pill `title` reads `Relay trusted, sender unverified: <envelope> passed authentication, but the original sender it names (<claim>) is not verified`. `finish()` stores the capped value in `bannerState.authVerdict`, so `reviewVerdicts()` sees the capped verdict and the review prompt stays hidden. List-forwarded mail and non-trusted verdicts are unchanged. Tested by `tests/original-sender-strip-gating.js`.

#### 1b. Thread Participants (`.gsi-people-chip`, `.gsi-people-list`)

Shows and checks everyone on the open thread, not just the first sender. Spec: `docs/superpowers/specs/2026-12-29-thread-participants-design.md` (sketch `2026-12-29-thread-participants-sketch.png`). Started by `checkThreadParticipants(people, bannerState)` from `createSecuritySection()` (not gated on AI). No new permissions, no domain age (RDAP) and no "new to you" history.

**Chip states** (`.gsi-people-chip`, `role=button`, click or keyboard toggles the list):

| State | Class | Text |
|-------|-------|------|
| Loading | `.gsi-people-chip-loading` (grey, italic) | `Checking people…` |
| All clean | `.gsi-people-chip-ok` (blue `#174ea6` on `#e8f0fe`) | `N people · M orgs · all checks pass ▼`, or `… · K not checked ▼` when K rows are `sender-unchecked` |
| Recipients not checked | `.gsi-people-chip-neutral` (grey `#5f6368` on `#f1f3f4`) | `N people · M orgs · K not checked ▼` when a `recipients-unchecked` row is present (localized Gmail) and nothing failed or needs checking; never blue, never "all checks pass" |
| A row is `flagged` / `unverified-sender` | `.gsi-people-chip-warn` (amber `#e65100` on `#fff3e0`) | `N people · K to check ▼` |
| A row is `failed` | `.gsi-people-chip-fail` (red `#c62828` on `#ffebee`) | `N people · K failed ▼` |

`N` counts unique addresses including you; `M` counts rows (unique root domains). The chip is hidden when there is no `h2.hP[data-thread-perm-id]` or the print-view fetch fails with nothing cached.

**Org list** (`.gsi-people-list` > `.gsi-people-row`, sits directly under the strip, one row per root domain, `data-state` = row state):

| Column | Class | Content |
|--------|-------|---------|
| Status icon | `.gsi-people-status` | ✓ / ✗ / ○ / ⚠, colored by `data-state` |
| Domain | `.gsi-people-domain` | Root domain, bold |
| People | `.gsi-people-names` | Senders first with `· sent N`, then To/Cc-only names. You show as "You". Each name's `title` is the full address |
| Facts | `.gsi-people-facts` | Right-aligned grey: `DMARC pass`, `3 of 5 checked`, `your org`, `CC only`, `looks like X`, `doesn't accept mail`, `name doesn't match address`, `sent N · open a message to verify`, `auth failed`, `auth incomplete` |

**Row states** (`classifyOrg(org, checks)`):

| State | Icon | When |
|-------|------|------|
| `verified` | ✓ green | Every message this domain sent was checked and trusted (`getVerdict()`) |
| `failed` | ✗ red | Any checked message from this domain is dangerous (outranks `own`, so a spoofed own-domain message still shows) |
| `sender-unchecked` | ○ grey | Sent messages, but not all could be checked (collapsed). Facts: `sent N · open a message to verify` when none were checked, `DMARC pass · 3 of 5 checked` when only some were |
| `unverified-sender` | ⚠ amber | A checked message had caution-level auth (outranks `own`: an own-domain row with a caution sender gets facts `your org · auth incomplete` and counts as a warning) |
| `domain-only` | ○ grey | To/Cc only, all domain checks clean |
| `flagged` | ⚠ amber | To/Cc only with a lookalike match, no MX (`acceptsMail === false`), or a display-name mismatch |
| `own` | ✓ grey | Your root domain, from the signed-in Gmail account (`getAccountEmail()`: Google Account button aria-label outside message bodies, else the address before the tab title's final ` - ` segment), never from `Delivered-To`. Facts say `your org`. Same partial-check rule as other orgs: when own-domain messages are not all accounted for, the row is `sender-unchecked` with facts `your org · N of M checked`. A colleague's message counts once checked; a message from your address counts once checked or confirmed sent (`confirmedSent`, from `isSentByMeHeaders()`), since a collapsed one could spoof your address. `confirmedSent` is kept in `threadCache` |

**Expansion rule** (`renderPeople(chip, list, { rows, uniqueCount })`): collapsed by default. If any row is `failed`, `unverified-sender` or `flagged`, only those rows show without a click. Clicking the chip shows all rows (`▲`) and back (`▼`). Re-rendering does not stack click handlers. DOM is built with `createElement`/`textContent` only.

**Unreadable row** (`unreadableSenderRow(participants)`): when `buildThreadParticipants()` reports `unparsedCount` (print-view senders that could not be read) or `ambiguousCount` (To/Cc lists that could not be read unambiguously), an extra `unverified-sender` row (`unreadable: true`, domain `Unreadable sender` / `Unreadable recipients`) is added. It shows without a click, keeps the chip amber (never `all checks pass`) and suppresses the INTRO line.

**INTRO line** (`.gsi-intro-tag` in the AI line slot): `introLineText(rows, openerDomain)` returns "Replies come from N other orgs (a.com, b.com). All senders verified." only when `peopleRowsWarning(rows)` is false (no failed, unverified-sender or flagged row), no row is unreadable, every sender's messages are accounted for (checks, plus `confirmedSent` for you), every message each sender sent was checked and trusted (`checks.length === sentCount`), and verified senders come from 2+ orgs. `introLineAction(bannerState)` decides `clear` / `render` / `wait` (AI unavailability comes from the explicit `bannerState.aiUnavailable` flag set where the AI line is hidden, never from the line's display, which `renderIntroLine()` changes, so a later INTRO text change still re-renders); `renderIntroLine(aiLine, text, aiVerdict)` shows it only while the AI verdict is `Ok` or AI is unavailable; a Caution/Reject AI result keeps the slot.

**Data flow:**
1. **Who is on the thread:** print view (`fetchThreadParticipants()` in page-fetch.js, `view=pt`, header rows only). Complete list; the latest-20 cap does not apply.
2. **Who is verified:** raw headers (`view=om`) via `getThreadMessageIds()` → at most 20 IDs newest first (the latest 19 expanded `[data-legacy-message-id]` plus the first message `h2.hP[data-legacy-thread-id]`, which always keeps a slot), deduped (messages past the cap or never expanded show per row as "k of n checked"; there is no separate older-message count). `fetchThreadMessageHeaders()` fetches them with concurrency 3 (and `fetchEmailHeaders()` dedupe + 10s timeout). Messages are never auto-expanded.
3. **Expanded messages:** the MutationObserver `scan()` calls `checkExpandedMessages(expandedMessageChecks)`, so a message the user opens is checked once it gains `data-legacy-message-id` (only successful fetches are stored in `state.results`; a failed one is tracked in `state.failures` and retried after an exponential backoff (2s, 4s), at most 3 tries; failures reset on a thread change and in `removeBanner()`; `onChecked` re-renders only when at least one fetch succeeded, so a failing fetch cannot loop through re-render → scan) and its row upgrades from "not checked" to ✓/✗. State resets when the thread ID changes.
4. `threadRawMessage()` reads From/Date only from the raw header block (`parseRecipientHeaders()` `from`, or `authData.fromHeader` on the HTML path) plus `resolveAuthResults()`.
5. `buildThreadParticipants({ printView, rawMessages, userEmail })` (a message from your address adds no verdict only when `threadRawMessage()` sets `sentByMe` via `isSentByMeHeaders()`: its raw header block was read and has no `Authentication-Results` and no `Delivered-To`, which Gmail adds to every inbound message. Your own replies then never mark your org "auth incomplete" or block INTRO. Anything else from your address, a spoof with auth results or one whose headers could not be read, is checked: it can fail, and an unknown result stays `caution`) splits senders from To/Cc-only people, matches raw messages to print-view messages by address and the closest `Date` within 2 minutes (latest 20 raw messages), falling back to the address alone when it has exactly one unmatched print-view message (timezone or clock skew), and labels you "You". `groupByOrg()` groups by root domain.
6. To/Cc-only domains (never your own) get `requestDomainCheck()` (MX; skipped entirely when `getAccountEmail()` cannot find the account, so a possibly-own domain is never looked up), `findLookalike(domain, references)` (references: your root domain and every sender root domain; label edit distance ≤2 when both labels have 5+ chars, ≤1 when only the longer one does (`appl` vs `apple`), none when both are short (`ups`/`usps`, `ibm`/`ibn`) (never between two real consumer mail providers in `CONSUMER_MAIL_DOMAINS`, e.g. `gmail.com` vs `ymail.com`, `yahoo.co.uk` vs `yahoo.com`), hyphen-stripped equality, same label with a different TLD, confusables skeleton (Cyrillic, `0`→o, `1`→l, `rn`→m) on every label, ASCII, raw Unicode or punycode, and on decoded reference labels; exact match never flagged). Root domains come from `getRootDomain()`: `MULTI_PART_TLDS`, an explicit list of public second-level suffixes from the Public Suffix List (`co.uk`, `com.my`, `com.co`, `gob.mx`...), so different orgs under one never share a root. Only listed pairs get a 3-label root: a registrable pair such as `go.tv` or `co.nu` collapses to 2 labels, so its owner cannot mint one root (and one MX query) per recipient. background.js uses the identical list (`tests/root-domain-parity.js`) and `displayNameMismatch(name, email)` (a name containing an address or `something.tld` whose root domain differs; a bare `something.tld` counts only when the TLD is 2 letters or a common gTLD, so `john.smith` is not a domain claim; plain names never flagged). MX lookups are capped at 20 To/Cc-only domains per thread (`THREAD_MESSAGE_CAP`); the rest stay `acceptsMail: null`, never flagged.
7. `classifyOrg()` → `renderPeople()`; computed rows are stored in `threadCache` (a second `SecurityCache`, 10 entries, 5 min TTL, key `threadCacheKey(ids)` = FNV-1a of the sorted ID list; rows only, never raw headers; each row keeps `unreadable` and a structured copy of its domain `checks` (`acceptsMail`, `lookalikeOf`, `nameMismatches`) so the INTRO rule and the AI's flagged reasons are the same on a cached reopen; per-message results are not written to `securityCache`).
8. A `failed`, `unverified-sender` or `flagged` row (`peopleRowsWarning()`) sets `bannerState.peopleWarning` and calls `noteReviewWarning()`; `reviewVerdicts()` passes `peopleWarning` to `reviewPromptSkipReason` / `reviewPromptWarningEffect`, like `delayed`.
9. **Failures and navigation:** a pass that throws (the initial pass or an `onChecked` re-run) is logged with `console.debug('[GSI people] ...')`; rows already shown (cached or an earlier pass) stay, and with none the chip is hidden instead of staying on "Checking people…". Each pass captures the thread's message ids before awaiting MX lookups and drops its result if the banner detached meanwhile, so another thread's rows are never cached under the newly opened thread. The 20 cap for ids, raw messages and MX lookups is one constant, `THREAD_MESSAGE_CAP` (page-fetch.js mirrors it as `THREAD_LIST_CAP` for the AI prompt lists). The flow harness in `tests/review-prompt-flow.js` fails any `openThread` that logs a `[GSI people]` error it did not expect.

Tested by `tests/address-list.js`, `tests/print-view-participants.js`, `tests/fetch-thread-participants.js`, `tests/thread-message-ids.js`, `tests/expanded-message-checks.js`, `tests/thread-participants.js`, `tests/thread-cache.js`, `tests/check-domain-mx.js`, `tests/lookalike.js`, `tests/root-domain-parity.js`, `tests/display-name-mismatch.js`, `tests/people-chip-flow.js`, `tests/review-prompt.js`, `tests/review-prompt-flow.js`.

#### 2. AI Summary Line (`.gsi-ai-line`)

Always visible below the main strip (not inside the expandable details). Uses Chrome's built-in Prompt API (Gemini Nano, Chrome 138+).

| State | Content |
|-------|---------|
| Loading | Grey sparkle + "Analyzing..." italic |
| Result | Colored sparkle + verdict pill (`.gsi-ai-verdict`) + one-line reason text |
| Error | Grey sparkle + "Analysis unavailable" + retry button (`.gsi-ai-refresh-btn`) |
| Unavailable | Line removed entirely (the INTRO line can still take the slot) |
| Intro | `.gsi-intro-tag` `INTRO` + "Replies come from N other orgs (…). All senders verified." (only while AI is `Ok` or unavailable) |

**Data flow:** On banner insert → check AI availability → show loading → extract email data → send to background → Gemini Nano scores → update AI line with verdict + first reason. Full reasons list shown in details panel.

**Prompt trust boundary:** `buildAiUserPrompt()` puts sender-written fields (display name, subject, body excerpt, link text/href) between `<<UNTRUSTED-<16 hex>>>` and `<<END-<same>>>` lines, with a fresh Web Crypto nonce per prompt (no `Math.random` fallback: without `crypto.getRandomValues` the prompt is `null` and the analysis handler answers `unavailable: true`); every line-break form (`\r\n`, `\r`, U+0085, U+2028, U+2029) is folded to `\n` first, so each line gets the `| ` prefix. Inside the block, reserved labels (`Other DMARC-authenticated senders in thread`, `Flagged participants`, `Authentication`, `Reply-To mismatch`, ...) are defanged to `Label -`, `<<` becomes `‹‹`, and continuation lines are prefixed with `| `. Extension-computed lines (Sender Email, BCC, `Body: (empty)`, Reply-To mismatch, Authentication, verified senders, flagged participants) come after the closing marker; their addresses and domains must be strict or print as `(malformed)`, and verified-sender entries that are not domains are dropped. The system prompt says labels inside the block are never trusted.

**Criteria evaluated:**
1. Sender display name vs email address mismatch (brand impersonation). A different organization in the thread is not a mismatch when its domain is in `thread.verifiedSenders` (intro and vendor threads). The list holds only OTHER orgs, and never excuses this email's own sender claiming a brand it does not belong to
2. Urgency/threat language in subject and body
3. Link domain discrepancies (excluding link shorteners and subdomains)
4. BCC recipient status (escalates when combined with other signals)
5. Empty body detection (suspicious from unknown senders)
6. Reply-To domain mismatch (replies routed to different domain than sender)
7. Flagged thread participants (`thread.flagged`: lookalike, no MX, display-name mismatch): medium signal, escalates with urgency or links. Tested by `tests/ai-prompt-mismatch.js`

#### 2b. Review Prompt (`.gsi-review-prompt`)

Conditionally visible below the AI line, above the details panel. One calm ask per Gmail tab for a Chrome Web Store rating. Same controls for everyone: no star picker, no rewards, no modal, no toolbar badge. Eligibility is `shouldShowReviewPrompt(state, now, verdicts)` in `content.js`.

**Classes:** `.gsi-review-prompt` (full-width flex row, light blue `#f4f8fe`, padding `8px 14px`, `gap: 8px 12px`, wraps), `.gsi-review-prompt-copy` (`flex: 1`, shrinks), `.gsi-review-prompt-actions` (Rate it, Not now, Report a problem; sits on the right and wraps below the copy on a narrow banner), `.gsi-review-prompt-btn`, `.gsi-review-prompt-primary` (Gmail blue `#1a73e8` pill), `.gsi-review-prompt-secondary` (outlined pill), `.gsi-review-prompt-report` (text link).

**Show conditions (all must be true):**
- Final auth verdict for this email is `trusted` (not `caution` / `dangerous`, and not while the pill still says Checking)
- No DELAYED (timestamp anomaly) warning on this email (`bannerState.delayed`). A DELAYED email counts as a warning: it removes a visible row and sets `gsi_warned_at`
- No people-row warning (`bannerState.peopleWarning`: a `failed`, `unverified-sender` or `flagged` thread participant row). Handled the same way as DELAYED
- The people pass has settled (`bannerState.peopleDone`, set when `peopleSettled` resolves; skip reason `people-pending`), so a late flagged row cannot appear after the tab's one ask was used
- On-device AI is finished (`aiDone`): a result of `Ok`, a failed run, or AI unavailable/disabled. Not while analysis or a model download is still in progress. `Caution` or `Reject` blocks the row
- The strip's sender was matched to a message (`bannerState.senderUnmatched` not set). When `extractEmailData()` cannot tie the envelope to a sender, the AI is skipped and the skip reason is `sender-unmatched`, not AI done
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
