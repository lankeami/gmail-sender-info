# Gmail Sender Info

Chrome extension that displays sender domain information and email authentication results directly in Gmail. Shows a tooltip on inbox row hover and a detailed banner when viewing an email.

## Table of Contents

- [External Services](#external-services)
- [Security Measures](#security-measures)
  - [Permissions (Minimal)](#permissions-minimal)
  - [Header Fetching and Caching](#header-fetching-and-caching)
  - [Content Security](#content-security)
  - [Caching](#caching)
- [How Sender Safety Is Determined](#how-sender-safety-is-determined)
  - [1. Logo Resolution Chain](#1-logo-resolution-chain)
  - [2. Email Authentication Checks](#2-email-authentication-checks)
  - [3. Mailing List / Google Groups Resolution](#3-mailing-list--google-groups-resolution)
  - [4. AI Spam/Phishing Analysis](#4-ai-spamphishing-analysis)
  - [5. Verdict Logic](#5-verdict-logic)
- [Architecture](#architecture)
  - [Message Flow](#message-flow)
- [Chrome Web Store Assets](#chrome-web-store-assets)
  - [Regenerating Icons](#regenerating-icons)
- [Development](#development)

### Chrome Web Store Documents

- [Privacy Policy](https://lankeami.github.io/gmail-sender-info/privacy-policy.html)
- [Terms of Service](https://lankeami.github.io/gmail-sender-info/terms-of-service.html)
- [Support & FAQ](https://lankeami.github.io/gmail-sender-info/support.html)

## External Services

| Service | URL | Purpose |
|---------|-----|---------|
| Google DNS-over-HTTPS | `https://dns.google/resolve` | BIMI TXT record lookups to find verified brand logos; MX (and A fallback) lookups for the recipient root domains of To/Cc-only thread participants |
| Google Favicon Service | `https://www.google.com/s2/favicons` | Fetches website favicons for sender domains |
| gstatic Favicon V2 | `https://t0.gstatic.com/faviconV2` | Detects generic globe icons (no real favicon exists) |
| Gmail `view=om` endpoint | `https://mail.google.com/mail/u/{n}/?view=om` | Fetches raw email headers for authentication checks (the open message, plus up to the latest 20 thread messages) |
| Gmail print view | `https://mail.google.com/mail/u/{n}/?view=pt&search=all&permthid=...` | One same-origin fetch per thread to list who sent each message and who was on To/Cc |

Only root domains are sent to `dns.google`: the sender's domain (BIMI) and, for thread participants, the recipient root domains of people who are only on To/Cc (MX lookups, at most 20 per thread, never your own domain). Email addresses are never sent. Every query asks `dns.google` not to forward EDNS Client Subnet (`edns_client_subnet=0.0.0.0/0`), so the nameserver of a domain a sender chose does not receive part of your IP address. Both Gmail endpoints are same-origin requests made with your existing session.

No data is sent to any analytics, advertising, or tracking service. Apart from these, your browser may load a sender's BIMI logo or `https://<sender-domain>/favicon.ico` directly from the sender's host when displaying the logo, which reveals to that host that the image was requested. The optional AI check (see section 4) reads the open email's subject, up to 2000 characters of body, and up to 20 links, and processes them on-device only.

## Security Measures

### Permissions (Minimal)

The extension requests only two permissions:

- **`storage`** -- Caches BIMI/favicon results locally with a 24-hour TTL. Cache is cleared on extension install/update.
- **`host_permissions`** for `dns.google` and `*.gstatic.com` -- Required for BIMI DNS lookups, MX lookups for To/Cc-only recipient domains, and globe-icon detection. No broad host access. Thread participants needed no new permissions.

### Header Fetching and Caching

Email headers are fetched using a MAIN-world content script (`page-fetch.js`) that runs in Gmail's own page context. This means `fetch()` calls to Gmail's `view=om` endpoint are same-origin and use the existing session cookies -- no additional permissions (like `cookies` or broad host access) are needed.

**In-flight fetch sharing:** Multiple callers (security checks, AI analysis, original-sender resolution) share a single in-flight `fetchEmailHeaders()` request per message ID. If a fetch is already pending for a given message, additional callers receive the same promise. The pending entry is removed as soon as the promise settles (success, error, or timeout), so no raw header data is retained after the response is consumed.

**Auth-results cache:** Computed authentication results (SPF/DKIM/DMARC verdicts, timestamp anomaly, recipient metadata) are held in a bounded in-memory cache (`SecurityCache` in `src/security-cache.js`). Entries expire after **5 minutes** and the cache holds at most **20 entries**. Expired entries are removed lazily on read and swept eagerly on write; inserting a 21st entry evicts the oldest by insertion time. The cache lives only in the content script's JavaScript heap -- nothing is written to `chrome.storage` or persisted across page reloads.

**Header-block-only parsing:** On Gmail's HTML "Show original" page, recipient and envelope headers (`To`, `Cc`, `Bcc`, `Delivered-To`, `Reply-To`, `X-Original-Sender`, and mailing-list headers such as `List-Id`) are extracted exclusively from the raw message's header block (the `<pre>` element containing the RFC 5322 headers), not from the full page text. This prevents sender-controlled content in the summary table or message body from injecting fake header values via double-decoded HTML entities (e.g. `&amp;#10;` becoming a real newline). Folded header lines are unfolded first and header names only match at the start of a line, so a header name inside another header's value (for example `Reply-To:` typed into the `Subject`) is ignored. When a header appears more than once, both the HTML page and the raw-headers path keep the first occurrence of `To`, `Cc`, `Bcc`, `Delivered-To` and `Reply-To`. Gmail prepends its own `Delivered-To` at the top on delivery, so that one always wins: a sender cannot add a lower `Delivered-To` matching `To` to hide a BCC. No server prepends a `Reply-To`, so the first one is not more trustworthy than a later one: the Reply-To mismatch check looks at every `Reply-To` in the header block on both paths, and an off-domain `Reply-To` raises the pill even when a same-domain one comes first (a mail client might reply to either). Within each `Reply-To` line, every address in the list is checked too: RFC 5322 allows several addresses in one `Reply-To` (`<billing@sender.com>, <pay@evil.example>`), and many clients reply to all of them, so any address whose root domain differs from the sender's raises the pill. Quoted display names (including ones containing commas) and encoded-word names are parsed, not split. A list that cannot be read unambiguously (an unclosed quote or angle bracket, a comment in parentheses, where a `"` is ordinary text, an address before a group colon such as `<pay@evil.example>:`, or an address-like token the parser rejects) fails closed: the pill says the list could not be read (its tooltip quotes the value with bidi, zero-width and control characters replaced, so it cannot be visually reordered), and the AI is told so in a fixed line that never repeats the sender-written value. A `Reply-To` with no address at all (for example `undisclosed-recipients:;`) routes no reply and raises nothing. The header block ends at the first truly empty line, on both the HTML page and the raw-headers path: a line containing only spaces or tabs is folding whitespace (RFC 5322), not the end of the headers, so a sender cannot insert one to hide a later `Reply-To` or `To`. A test keeps the two paths in step. If no raw-message `<pre>` is present, these values are left unset rather than read from the page text. SPF, DKIM and DMARC results are read the same way: only from the topmost `Authentication-Results` header in that header block (see **Email Authentication Checks** below). The same approach is used for `Date` and `Received` headers (see **Header timestamp anomaly** below).

### Content Security

- All DOM elements (tooltips, banners, badges) are created with `document.createElement` -- no `innerHTML` from untrusted input.
- The only use of `innerHTML` is for hardcoded SVG verdict icons defined as string constants in the source code.
- Input emails are lowercased and trimmed; invalid addresses (missing `@`) are rejected before processing.

### Caching

- **Sender info** (BIMI/favicon results) is stored in `chrome.storage.local` keyed by sender domain (`gsi_cache:<domain>`) with a 24-hour TTL. Stale entries are evicted on read. All cache is cleared on extension install or update.
- **Auth results** are held in a bounded in-memory cache with a 5-minute TTL and a 20-entry cap (see **Header Fetching and Caching** above). Nothing is written to `chrome.storage`.
- **Thread participant rows** are held in a separate in-memory `threadCache` (5-minute TTL, 10 entries) keyed by a hash of the thread's sorted message IDs. It stores computed rows only, never raw headers, and per-message results never go into the auth-results cache, so a long thread cannot evict the open message's entry.
- **MX results** for recipient root domains are stored in `chrome.storage.local` under `gsi_mx:<root domain>` with the same 24-hour TTL as sender info. Failed lookups are not cached.
- In-memory request deduplication prevents redundant concurrent lookups for the same email.

## How Sender Safety Is Determined

The extension evaluates sender trustworthiness using two independent signals: **logo resolution** (brand identity) and **email authentication** (SPF/DKIM/DMARC).

### 1. Logo Resolution Chain

When a sender email is encountered, the background service worker resolves a logo through this fallback chain:

1. **BIMI lookup on full domain** -- Queries `default._bimi.{full-domain}` via DNS-over-HTTPS for a `v=BIMI1` TXT record containing an `l=` SVG logo URL.
2. **BIMI lookup on root domain** -- If the full domain (e.g. `newsletter.stripe.com`) has no BIMI record, tries the root domain (`stripe.com`).
3. **Google favicon (root domain)** -- Uses Google's favicon service. The background script also checks the gstatic endpoint to detect if the returned icon is the generic gray globe (meaning no real favicon exists).
4. **Direct `/favicon.ico`** -- Falls back to `https://{root-domain}/favicon.ico`.
5. **Caution icon** -- If all above fail, displays a yellow warning triangle (`caution.svg`).

The resolved logo source determines the badge behavior:
- **BIMI** -- If all auth checks pass, the source badge is hidden (no warning needed). If any check fails or softfails, the badge shows the failures (e.g. "SPF: softfail") colored to match the verdict (orange for caution, red for dangerous).
- **Favicon** -- Badge is hidden. Logo came from the favicon service, not a verified BIMI record.
- **Unknown** (red) -- No logo could be resolved; caution icon is displayed, badge shows "unknown".

### 2. Email Authentication Checks

When viewing an email, the extension fetches the raw message headers from Gmail's `view=om` endpoint and parses the `Authentication-Results` header for three checks:

| Check | What It Verifies |
|-------|-----------------|
| **SPF** (Sender Policy Framework) | The sending server's IP is authorized by the domain's DNS records |
| **DKIM** (DomainKeys Identified Mail) | The email's cryptographic signature matches the domain's public key |
| **DMARC** (Domain-based Message Authentication) | The domain's policy for handling SPF/DKIM failures was satisfied |

Each check is displayed with a pass/fail/neutral badge in the banner's details accordion.

**Source of auth results:** Results come only from the **topmost** `Authentication-Results` header, which Gmail adds on delivery. A lower `Authentication-Results` added by the sender is ignored, and quoted strings and comments inside the header are stripped before parsing. On Gmail's HTML "Show original" page, the header is read from the raw message's header block (the `<pre>` with the RFC 5322 headers) and parsed by the same `parseAuthResults()` used for raw headers. The page's summary table and message body are never read for auth results, so a sender who puts `SPF: PASS DKIM: PASS DMARC: PASS` in the Subject or body cannot turn failing checks into a Trusted verdict. If the page has no raw-message `<pre>`, or the header block has no `Authentication-Results`, auth is treated as unknown and the verdict is **Use Caution**. The Debug section shows the `Authentication-Results` lines that were found.

**Gateway SPF:** Some emails pass through Google Workspace relay allow-lists, which produce a `gateway.spf=pass` result instead of a standard `spf=pass`. The extension distinguishes these: gateway SPF is displayed as a neutral SPF pill with an explanatory tooltip and is not treated as a genuine SPF pass for trust evaluation.

**Header timestamp anomaly:** The same fetched headers are used to compare the `Date` header (when the sender says it was written) with the timestamp on the topmost `Received` header (final delivery hop). If delivery happened **more than 24 hours** after the `Date`, an orange `DELAYED` pill (e.g. `DELAYED 3d`) appears in the banner. This catches delayed-delivery campaigns and replays of old messages. The 24-hour threshold tolerates normal delays such as mailing-list moderation queues and scheduled sends. Negative delays (clock skew) are ignored. If several `Date` headers are present, the oldest is used, so a newer `Date` added above a replayed, DKIM-signed one cannot hide the delay. On Gmail's HTML "Show original" page, only the header block of the raw message is read (not the summary table or the body), with HTML entities decoded once, so sender-controlled text cannot inject fake headers. The pill tooltip and the Debug section show the exact sent and received times. This is a warning only and does not change the SPF/DKIM/DMARC verdict, but it counts as a warning for the review prompt: the "Rate it" ask never appears on a DELAYED email, since a replayed DKIM-signed message can still pass authentication. No new permissions or network requests are involved.

### 3. Mailing List / Google Groups Resolution

When an email arrives via a Google Groups address or mailing list, Gmail's DOM shows the **group address** as the sender. The extension detects the real sender using the `X-Original-Sender` header:

1. Headers are fetched for the security checks (already happening).
2. If `X-Original-Sender` is present, differs from the envelope sender, and the message is really list-forwarded (`listForwarded`, the same rule used for AI scoring below), the extension fetches sender info for the original sender.
3. The banner updates progressively: it initially shows the group domain, then replaces it with the original sender's domain, logo, and source badge. This swap happens only for list-forwarded mail.
4. A gray "via groupdomain.com" pill badge is appended to indicate the email was relayed through a group.

When the message is not list-forwarded (for example a forged `X-Original-Sender: ceo@bank.com` on an attacker's own DMARC-passing domain, or a Workspace group on a custom domain that rewrites From to `Name via Group <group@company.com>` and does not carry Google's ARC proof described below), the banner keeps the envelope sender's domain and logo, adds no via badge, and shows the `X-Original-Sender` claim as unverified: the strip domain's tooltip reads "Claims original sender ... (unverified)" and the details panel gets an "Original Sender — unverified" row.

The security verdict (SPF/DKIM/DMARC) continues to reflect the **delivery path** through the group relay -- those checks verify what actually delivered the email. Because they prove only the relay, a Trusted verdict is capped at **Caution** ("Relay trusted, sender unverified") when an `X-Original-Sender` on another organisation (a different root domain, so a same-company subdomain relay is not affected) is present but the message is not list-forwarded, so a green Trusted pill is never shown for a claimed sender that nothing verified. Genuine list-forwarded Google Groups mail keeps its verdict.

**AI scoring of the original sender:** `X-Original-Sender` (like `List-Id` and `X-Google-Group-Id`) can be set by any sender, so the AI analysis scores it only when the message is really list-forwarded: a Google Groups message (`X-Google-Group-Id` in the raw header block) whose envelope (From) address is on `googlegroups.com` and passes DMARC in the topmost `Authentication-Results`. Only Google can pass DMARC for `googlegroups.com`, so a sender who adds `X-Google-Group-Id` to mail from their own DMARC-passing domain does not qualify. Google relaying a post does not prove who wrote it (anyone can post to a public group with a From on a domain without an enforcing DMARC policy), so the topmost `X-Original-Authentication-Results` that Google adds must also show `dmarc=pass` with a `header.from` on the `X-Original-Sender`'s domain; otherwise the claim stays unverified. A Google Group on a Workspace custom domain (for example `tech-accounts@company.com` relaying `noreply@notify.vendor.com`) has an envelope on the group's own domain, so it is accepted through Google's ARC proof instead, and only when all of these hold: `X-Google-Group-Id` is in the raw header block, the envelope passes DMARC in the topmost `Authentication-Results`, that same topmost `Authentication-Results` (added by Gmail on delivery) has an `arc=pass (i=N ... dmarc=pass fromdomain=D)` result whose `fromdomain` D is on the `X-Original-Sender`'s root domain, the `ARC-Seal` with `i=N` in the raw header block is signed `d=google.com`, and Google's own `ARC-Authentication-Results` with `i=N` (exactly one, from `mx.google.com`) shows a `dmarc=pass` for a `header.from` on the same root domain as D. `N` must be between 1 and 50 (RFC 8617). A sender cannot add a lower `Authentication-Results`, an `ARC-Authentication-Results` or `arc=pass` text in another header to qualify, and a seal from any other domain, a missing seal, `arc=fail` or `arc=none` fail closed. Without that proof a custom-domain Group cannot be told apart from a forgery, so it still fails closed. Otherwise the AI scores the envelope sender. The Reply-To mismatch pill is suppressed for a Reply-To on the original sender's domain only under the same rule, so a forged `X-Original-Sender` cannot hide a Reply-To mismatch. The AI prompt always sends the envelope address and the original-sender claim as separate fields and labels the claim as unverified and not covered by the authentication results, so a forged `X-Original-Sender: ceo@bank.com` is never shown next to another domain's passing SPF/DKIM/DMARC as if it were authenticated.

For inbox row tooltips, if Gmail displays "via GroupName" text in the row, the tooltip includes a matching "via" indicator.

### 4. AI Spam/Phishing Analysis

When viewing an email, the extension uses Chrome's built-in [Prompt API](https://developer.chrome.com/docs/ai/prompt-api) (Gemini Nano) to perform on-device AI analysis of the email content. This requires **Chrome 138+** with the Gemini Nano model downloaded locally.

The extension extracts key data points from the email DOM and sends them to the on-device model:

| Signal | What It Checks |
|--------|---------------|
| **Sender Mismatch** | Does the display name, subject, or body content claim a brand identity that the sending domain doesn't belong to? Catches generic display names (e.g., "HR") with body-level brand impersonation (e.g., "OLX People Portal" from an unrelated domain). |
| **Urgency/Threat Language** | Does the subject or body contain urgent threats, scare tactics, or pressure to act immediately? |
| **Link Discrepancies** | Do links in the email point to domains different from the sender? Link shorteners and subdomains are treated as acceptable. Gmail's own `https://www.google.com/url?q=` redirect is unwrapped to its destination only when `q=` is an http(s) URL; any other host (such as a lookalike `evilgoogle.com/url?q=`), plain http, or a non-http(s) `q=` is not unwrapped, so the real landing domain is checked. Every http(s) link is sent in the browser's canonical form (tabs and newlines stripped, `\` read as `/`), so a link like `https://evil.example\@bank.com` shows the host it really opens; a `user:pass@` prefix before the host is removed and the link is marked. Up to 20 visible links (deduped on URL and text; slots go first to one link per distinct site, preferring sites other than the sender's (for mailing-list mail, the original sender), then one per distinct URL, then up to 3 anchor texts per URL, then any leftovers, with links containing hidden text picked first in each round and a "+N more visible links" count) and 5 hidden-link origins (preferring origins other than the sender's, with a "+N more hidden links" count) reach the AI; a visible link that contains hidden text is marked. |
| **Gateway SPF** | When only a gateway relay SPF result is present (no direct SPF), the AI is told to treat SPF as unknown for trust evaluation. |
| **Thread context** | Other organizations whose messages in the thread passed DMARC are listed (never the open message's own sender, and only when 2+ organizations sent messages); a different organization in that list is not a sender mismatch (intro and vendor threads), but it never excuses the open message's own sender claiming another brand. Flagged To/Cc participants (see section 6) are a medium signal that escalates with urgency or suspicious links. |

BCC and Reply-To detection run from the fetched headers whether or not the AI is available; their results are also passed to the AI as signals.

**Prompt trust boundary:** text the sender wrote (display name, subject, body, link text) is placed inside a block marked with a random code that changes for every email, and the AI is told that anything inside that block is data, not fact. Inside it, labels the extension uses (such as "Other DMARC-authenticated senders in thread") are defanged, so an email cannot claim to be a verified sender by writing that label in its body. Signals the extension computes (authentication results, BCC, empty body, Reply-To mismatch, thread context) come after the block, and any address or domain there that is not well formed is replaced with `(malformed)`.

The AI returns one of three verdicts:
- **Ok** -- No significant phishing indicators found.
- **Caution** -- Some suspicious signals that warrant user attention.
- **Reject** -- Strong phishing/spam indicators, likely malicious.

The AI verdict is displayed in a separate "AI Analysis" section inside the banner's details accordion, with a colored verdict pill and a list of reasons. It is **advisory only** and does not override the SPF/DKIM/DMARC-based verdict.

**Privacy:** All AI analysis runs entirely on-device using Gemini Nano. No email content is sent to any external server.

**Graceful degradation:** If the Prompt API is unavailable (unsupported browser, model not downloaded, insufficient hardware), the AI section simply doesn't appear. The rest of the extension works normally.

### 5. Verdict Logic

The extension combines the authentication results into a single verdict:

| Verdict | Condition | Display |
|---------|-----------|---------|
| **Trusted** | SPF pass AND DKIM pass AND DMARC pass | Verdict badge and accordion summary both hidden |
| **Not Trusted** | DMARC fail, OR DKIM fail, OR (SPF fail AND DKIM not pass) | Red X icon in banner top row; red "Not Trusted" in accordion |
| **Use Caution** | Everything else (partial passes, missing results, errors) | Amber triangle in banner top row; orange "Use Caution" in accordion |

The verdict appears in two places: an **inline badge** in the banner top row (between the logo and the domain text, icon only) and the **accordion summary column** (icon + label). Both are hidden when the verdict is "Trusted".

**Which message is checked:** in a thread, the banner describes the latest expanded message from someone other than you (your own reply is skipped once its fetched headers confirm you sent it, since a From address alone can be forged, unless every open message is yours; until then the strip describes your reply, so it may switch to the other sender a moment after opening): the strip shows its sender, and the verdict comes from that message's own headers (the sender is matched regardless of letter case). Your own sent reply at the top of a thread therefore cannot leave the pills grey when the latest sender passed. If the message cannot be pinned down while several messages are open, the verdict is Use Caution rather than borrowing another sender's result; with a single message open, that message is used.

If headers cannot be fetched (timeout, missing message ID, etc.), the verdict defaults to **Use Caution**.

### 6. Thread Participants

The banner also shows and checks everyone on the open thread, not just the first sender. A chip at the right end of the strip summarizes the result (`N people · M orgs · all checks pass`, `N people · K to check`, or `N people · K failed`) and opens a list with one row per root domain.

**Who is on the thread:** one same-origin request to Gmail's print view (`view=pt`) returns every message's sender, To and Cc. Only each message's header rows are parsed; the message body is never read, so quoted `From:`/`To:`/`Cc:` lines in a body cannot add people. A display name cannot stand in for an address: in `Patrick <ceo@victim.com> <attacker@evil.com>`, the address is `attacker@evil.com`. If a sender cannot be read, or a To/Cc list cannot be read unambiguously (an unclosed quote, or address-like text the parser could not account for), the list shows an "Unreadable sender" or "Unreadable recipients" warning row instead of dropping it, and the chip never says all checks pass. If Gmail is in a language whose To/Cc labels the extension does not recognize, recipients are not checked and a neutral grey "Recipients not checked" row says so (not a warning). Only English `To:`/`Cc:` labels in the print view are recognized: in a Gmail interface set to another language, the recipient lists are treated as unreadable ("Unreadable recipients") rather than empty, and print-view dates may not match raw message dates, so more senders can show as Not checked.

**Trusted Types:** Gmail enforces Trusted Types in its page context, where `page-fetch.js` runs, so a plain HTML string cannot be parsed there. The print view is parsed with `DOMParser` through a dedicated Trusted Types policy named `gsi-print-view`, created once and used only for that inert parse (nothing is inserted into Gmail's page). The policy is held in a private closure, so Gmail's own page scripts cannot reach it. If the policy cannot be created, the participant check fails closed and the people chip stays hidden.

**Narrow reading pane:** the people chip shrinks first and truncates with an ellipsis (its tooltip shows the full text), so the banner never scrolls sideways and the expand arrow stays visible.

**Who is verified:** senders can be authenticated, because each message has its own `Authentication-Results`. The extension fetches raw headers (`view=om`) for the latest message, the first message, and any message you expand, up to 20 messages (the first message always keeps a slot; the rest are the latest). It never expands messages for you; a sender row upgrades from "not checked" to verified or failed when you open one of their messages. Values come only from each message's raw header block, as in section 2.

**Row states:**

| State | Meaning |
|-------|---------|
| Verified (✓ green) | Every checked message from this domain passed authentication |
| Failed (✗ red) | A checked message from this domain failed authentication |
| Not checked (○ grey) | Sent messages, but none were open to check |
| Unverified sender (⚠ amber) | A checked message had incomplete authentication |
| Domain only (○ grey) | On To/Cc only, and all domain checks are clean |
| Flagged (⚠ amber) | On To/Cc only, and the domain looks like a lookalike, does not accept mail, or the display name names a different address |
| Your org (✓ grey) | Your own root domain (from the signed-in Gmail account, never from message headers). If a message from your domain, including one from your own address that could not be confirmed as sent by you, was not checked, the row shows as Not checked instead. A consumer mail provider (`gmail.com`, `outlook.com`, `icloud.com`...) is never "your org": other people on it are checked like any other org, so a stranger CC'd at your provider still gets the display-name and lookalike checks (your provider's domain is not MX-looked-up) |

People who are only on To/Cc cannot be identity-checked, since anyone can type any address. For them, only the domain is checked:

- **Accepts mail:** an MX lookup for the recipient root domain at `dns.google` (an A record counts when there is no MX; a null MX or NXDOMAIN means it does not accept mail; a failed lookup is never flagged). At most 20 domains are looked up per thread; the rest are left unknown and never flagged. Your own domain is never looked up; when the signed-in account cannot be read from the Gmail page, no MX lookups are made at all. These lookups run automatically when a thread is opened, with no click. The To/Cc list is sender-controlled, so a sender who operates the nameserver of a CC'd domain can see a lookup arrive and infer that the thread was opened, and roughly when (an open signal that bypasses Gmail's image proxy). EDNS Client Subnet is disabled, so your IP is not passed on, and the 24-hour `gsi_mx` cache limits this to one signal per domain per day.
- **Lookalike:** compared with your domain and every sender domain in the thread: small spelling differences (two letters for names of 5+ letters, one letter when only the real name is that long, e.g. `appl` vs `apple`, and none between two short names, so `ups` and `usps` are not confused), hyphens removed (`guidepoint-security` vs `guidepointsecurity`), the same name with a different TLD (`.co` vs `.com`), and look-alike characters (Cyrillic letters, `0` for `o`, `1` for `l`, `rn` for `m`) whether written in plain ASCII, Unicode or punycode. Known country suffixes from the Public Suffix List, such as `com.my` and `com.co`, are treated as suffixes (a pair that anyone can register, like `go.tv`, is not, so each of its subdomains is not counted as its own domain), so `maybannk.com.my` is compared with `maybank.com.my` rather than lumped together under `com.my`. Exact matches are never flagged, and real consumer mail providers (`gmail.com`, `ymail.com`, `yahoo.co.uk`...) are never flagged as lookalikes of each other.
- **Display name:** a display name that contains an email address or a domain from a different organization than the actual address (for example `"ceo@company.com" <x@evil.com>`). A bare domain counts only when it ends in a country code or a common TLD such as `.com`, so plain personal names, including dotted ones like `john.smith`, are never flagged.

The list stays collapsed unless a row is failed, unverified or flagged; then only those rows show. When senders from more than one organization are all verified, the AI line shows an `INTRO` note ("Replies come from N other orgs … All senders verified.") while the AI verdict is Ok or AI is unavailable. A failed, unverified or flagged row counts as a warning for the review prompt. Domain age, "new to you" history, and SMTP mailbox probing are not used.

## Architecture

```
gmail-sender-info/
├── manifest.json           # Manifest V3 config
├── src/
│   ├── background.js       # Service worker: BIMI DNS, MX checks for recipient domains, favicon resolution, caching
│   ├── content.js          # Isolated world: tooltip, banner, auth header parsing, thread participants
│   ├── page-fetch.js       # MAIN world: fetches raw headers and the thread print view using Gmail's session, AI analysis
│   └── styles.css          # Tooltip, banner, accordion, verdict styles
├── images/
│   ├── icon.svg            # Source SVG for icon (512×512)
│   ├── icon16.png          # Extension toolbar icon (16×16)
│   ├── icon48.png          # Extensions management page icon (48×48)
│   ├── icon128.png         # Chrome Web Store listing icon (128×128)
│   ├── promo-small.png     # Chrome Web Store small promo tile (440×280)
│   ├── promo-large.png     # Chrome Web Store large/marquee promo tile (1400×560)
│   └── caution.svg         # Fallback warning icon for unknown senders
├── CLAUDE.md               # Development notes
└── README.md               # This file
```

### Message Flow

```
[Inbox hover / Email view]
        │
   content.js ──sendMessage──▶ background.js
        │                          │
        │                     BIMI DNS lookup (dns.google)
        │                     MX lookup for To/Cc-only recipient root domains (dns.google)
        │                     Favicon resolution (gstatic)
        │                          │
        │◀──── sender info ────────┘
        │
   content.js ──postMessage──▶ page-fetch.js (MAIN world)
        │                          │
        │                     fetch(view=om) with session cookies
        │                     fetch(view=pt) thread print view (participants)
        │                     Parse Authentication-Results header
        │                          │
        │◀── auth results ─────────┘
        │
   Render tooltip/banner with logo + verdict
        │
   content.js ──sendMessage──▶ background.js (AI analysis)
        │                          │
        │                     LanguageModel.create() / clone / prompt
        │                     (Gemini Nano, on-device, Chrome 138+)
        │                          │
        │◀── AI verdict + reasons ─┘
        │
   Render AI Analysis section in accordion
```

## Chrome Web Store Assets

All store assets live in `images/`. The logo is a `#d6d8ff` rounded square with "GSI" in Google brand colors: **G** (Blue `#4285F4`), **S** (Red `#EA4335`), **I** (Green `#34A853`).

| File | Dimensions | Where It's Used |
|------|-----------|-----------------|
| `icon.svg` | 512×512 | Source SVG — re-export PNGs from this if the design changes |
| `icon16.png` | 16×16 | Extension toolbar icon (referenced in `manifest.json`) |
| `icon48.png` | 48×48 | `chrome://extensions/` management page (referenced in `manifest.json`) |
| `icon128.png` | 128×128 | Chrome Web Store listing + install dialog (referenced in `manifest.json`) |
| `promo-small.png` | 440×280 | Chrome Web Store small promotional tile |
| `promo-large.png` | 1400×560 | Chrome Web Store large/marquee promotional tile |
| `caution.svg` | — | In-extension fallback icon for senders with no BIMI or favicon |

### Regenerating Icons

Edit `icon.svg`, then render and resize:

```bash
qlmanage -t -s 512 -o /tmp/ images/icon.svg
sips -z 128 128 /tmp/icon.svg.png --out images/icon128.png
sips -z 48 48 /tmp/icon.svg.png --out images/icon48.png
sips -z 16 16 /tmp/icon.svg.png --out images/icon16.png
```

## Development

1. Go to `chrome://extensions/` with Developer Mode enabled
2. Click "Load unpacked" and select this directory
3. Open Gmail -- hover inbox rows for tooltips, open emails for the full banner
4. After code changes, click the refresh icon on the extension card and reload Gmail
