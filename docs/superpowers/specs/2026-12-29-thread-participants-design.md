# Thread Participants Design

**Date:** 2026-12-29
**Branch:** `feature/thread-participants`
**Feature:** Show and check everyone on a thread, not just the first sender
**Sketch:** [`2026-12-29-thread-participants-sketch.png`](2026-12-29-thread-participants-sketch.png) (domains and names in it are example data)

## Problem

The banner verifies one person: the sender of the first message in the thread. Everyone else is unchecked.

- `getMessageId()` returns the first `[data-legacy-message-id]` on the page, so replies are never authenticated.
- The AI sees only the opener's data. On an intro thread, a reply from a second organization looks like impersonation, and the AI line says "Sender mismatch, potential phishing" (criterion #1 in `page-fetch.js`).
- People on To/Cc are never shown, so a lookalike address (`guidepoint-security.co` instead of `guidepointsecurity.com`) on a CC line goes unnoticed.

## What can and can't be verified

- **Senders** (anyone who sent a message in the thread) can be verified. Each message has its own `Authentication-Results`, so each reply gets SPF/DKIM/DMARC checked against its own `From` domain.
- **To/CC-only people** cannot be identity-checked. Anyone can type any address. We can only check the domain: does it accept mail, does it look like a known domain, and does the display name match the address.

## Scope decisions

| Decision | Choice |
|----------|--------|
| Domain age (RDAP) | **Dropped.** Avoids a new host permission and a new third party |
| "New to you" history | **Dropped from v1.** Needs a local history Gmail doesn't provide |
| Long threads | **Check the latest 20 messages.** Unchecked messages show on their org's row as "k of n checked" (the row stays `sender-unchecked`); there is no separate older-message count |
| Mailbox existence (SMTP probing) | **Not done.** It's unreliable and looks like spam |
| New permissions | **None.** MX lookups use the existing `https://dns.google/*` permission |

## UI

The banner stays the same height as today. It gets one new chip at the right end of the strip, and the org list sits under the strip.

### Chip (`.gsi-people-chip`)

| State | Class | Text |
|-------|-------|------|
| All clean | `.gsi-people-chip-ok` (blue) | `N people · M orgs · all checks pass ▼` |
| A To/CC row has a ⚠ | `.gsi-people-chip-warn` (amber) | `N people · K to check ▼` |
| A sender failed auth | `.gsi-people-chip-fail` (red) | `N people · K failed ▼` |
| Loading | `.gsi-people-chip-loading` (grey) | `Checking people…` |

Clicking the chip toggles the full org list (`▼`/`▲`). `N` counts unique addresses, including you. `M` counts unique root domains.

### Org list (`.gsi-people-list` > `.gsi-people-row`)

There is one row per root domain:

| Column | Class | Content |
|--------|-------|---------|
| Status icon | `.gsi-people-status` | ✓ / ✗ / ○ / ⚠ |
| Domain | `.gsi-people-domain` | Root domain, bold |
| People | `.gsi-people-names` | Senders first with `· sent N`, then To/CC-only names. You show as "You". Each name's `title` is the full address |
| Facts | `.gsi-people-facts` | Right-aligned, grey: `DMARC pass`, `your org`, `CC only`, `looks like X`, `doesn't accept mail`, `name doesn't match address` |

| Row state | Icon | When |
|-----------|------|------|
| `verified` | ✓ green | At least one person from this domain sent a message, and every message from the domain passed DMARC (or SPF+DKIM pass, matching `getVerdict()` trusted) |
| `failed` | ✗ red | A message from this domain failed auth (`getVerdict()` = dangerous) |
| `unverified-sender` | ⚠ amber | Sent a message whose auth is caution (missing or partial results) |
| `domain-only` | ○ grey | To/CC only, all domain checks clean |
| `flagged` | ⚠ amber | To/CC only with a lookalike match, no MX, or a display-name mismatch |
| `own` | ✓ grey | Your root domain (signed-in Gmail account, never `Delivered-To`). Facts say `your org` |

**Expansion rule:** collapsed by default. If any row is `failed`, `unverified-sender` or `flagged`, the list shows **only those rows** without a click. Clicking the chip then shows all rows.

### INTRO line

When there are verified senders from more than one org and none failed, the AI line slot shows an `INTRO` tag (`.gsi-intro-tag`) followed by: "Replies come from N other orgs (a.com, b.com). All senders verified." This replaces the AI one-liner only while the AI verdict is `Ok`. A Caution/Reject AI result still takes the slot. When AI is unavailable, the line is shown on its own.

## Data flow

```
banner insert
  └─ createSecuritySection()            (not gated on AI)
       ├─ existing: auth for the open message
       └─ new: checkThreadParticipants()
            ├─ getThreadMessageIds()           → latest 20 ids
            ├─ fetchEmailHeaders(id) ×N        → concurrency 3, deduped, 10s timeout each
            ├─ per message: From/To/Cc/Delivered-To + resolveAuthResults()
            ├─ buildThreadParticipants()       → senders + To/CC-only
            ├─ groupByOrg()
            ├─ background: checkDomain(d)      → MX for To/CC-only domains (24h cache)
            ├─ classifyOrg() + findLookalike() + displayNameMismatch()
            └─ render chip + rows; flagged/failed → noteReviewWarning()
```

### Spike findings (2026-12-29, live Gmail, read-only)

| Check | Result |
|-------|--------|
| Normal 15-message inbox thread | Only **1** `[data-legacy-message-id]` in the DOM (the expanded latest message). 2 collapsed `.kv` rows show `From` (`.gD[email]`) but **no message ID**. 12 messages sit behind the `span.adx` "12 older messages" bar |
| After clicking the "older messages" bar | 15 list items. 14 are collapsed `.kv` rows with `From` but no ID. Still 1 ID |
| Clicking a collapsed message | It expands and gains `data-legacy-message-id` within about 2s |
| Thread opened from search results | Gmail expands every matching message (27 of 31 had IDs). Not representative of normal use |
| Thread ID | `h2.hP` has `data-legacy-thread-id` (hex) and `data-thread-perm-id` (`thread-f:<dec>`) |
| `view=om&th=<legacy thread id>` | Returns the raw source of the **first** message in the thread (2 Authentication-Results, From, Date) |
| Print view `?view=pt&search=all&permthid=<thread-perm-id>` | One same-origin GET returns **every** message (15 `table.message`), each with the sender's name and address, date, To and Cc. No auth headers. Hex IDs in it come only from attachment and image links, so it is **not** a source of message IDs |
| Existing `getMessageId()` | Returns the first ID in the DOM. In a normal thread that's the latest (expanded) message. In a search-opened thread it's the oldest. That inconsistency is a pre-existing bug |

**Conclusion:** the DOM can't supply IDs for most messages in a thread. Auto-expanding messages to get them would change the user's view and is rejected. Parsing Gmail's internal sync data is undocumented and fragile, and is also rejected.

### Participants and auth: two sources

1. **Who is on the thread: print view** (`fetchThreadParticipants(threadPermId)` in page-fetch.js, MAIN world, same-origin, no new permission).
   - One fetch per thread gives every message's sender, To, Cc and date. The latest-20 cap doesn't apply here, so the participant list is always complete.
   - Parsing is structural. Use only the header rows of each `table.message` (the sender cell, then the `To:`/`Cc:` rows before the body cell). Never use the body cell, so quoted text in a body can't add people. This needs a fixture test with a body that contains fake `From:`/`To:`/`Cc:` lines.
   - This is Gmail's rendering of the headers. It's good enough for showing names and domains, but it isn't authentication.
2. **Who is verified: raw headers (`view=om`)**, for the messages we have IDs for, capped at the latest 20:
   - the latest message (its DOM ID; the existing check)
   - the first message (`data-legacy-thread-id`)
   - any message the user has expanded. The existing MutationObserver sees new `data-legacy-message-id` nodes and checks them as they appear, so a row upgrades from "not checked" to ✓/✗ when the user opens that message.

The two sources are matched by sender address and `Date` (print-view date vs raw `Date` header, closest within 2 minutes), falling back to the address alone when it has exactly one unmatched print-view message.

### Sender row states (revised)

| State | Icon | When |
|-------|------|------|
| `verified` | ✓ green | Every checked message from this domain passed, and at least one was checked. Facts: `DMARC pass · 3 of 5 checked` when some weren't checked |
| `failed` | ✗ red | Any checked message from this domain failed |
| `sender-unchecked` | ○ grey | Sent messages, but none could be checked (all collapsed). Facts: `sent N · open a message to verify` |
| `unverified-sender` | ⚠ amber | A checked message had caution-level auth |

The chip's all-clear text becomes `all checks pass` only when no row is `failed`, `unverified-sender` or `flagged`. `sender-unchecked` rows don't block it, but the chip reads `· K not checked`.

### Message IDs (`getThreadMessageIds()`)

- Returns the latest message's ID, the thread's first-message ID (`data-legacy-thread-id`), and every expanded `[data-legacy-message-id]`. Duplicates are removed and at most the latest 20 are kept.
- The open message's existing check is unchanged. The thread check only adds to it.

### Headers (page-fetch.js)

- Add `authData.fromHeader`, taken from `extractRawHeaderBlock()` with the same `firstHeader()` helper as To/Cc. It never comes from the summary table or the body.
- The raw-header path uses `parseRecipientHeaders()`, extended with `from:`.

### Caching

- Add a new thread cache: `threadCache` keyed by the sorted ID list hash, 5 min TTL, 10 entries. It stores computed rows only, never raw headers.
- Per-message results are not written into `securityCache`, so a long thread can't push out the open message's entry (that cache is capped at 20).

### Domain checks (background.js)

- New message `{ action: 'checkDomain', domain }` → `{ domain, acceptsMail: true|false|null }`.
- Uses `dns.google/resolve?name=<domain>&type=MX`:
  - An MX answer means `true`.
  - NXDOMAIN, or a null MX (`0 .`), means `false`. If there's no MX record but an A record exists, that also means `true` (RFC 5321 fallback).
  - Errors and timeouts give `null`, and `null` is never flagged.
- Cached in `chrome.storage.local` for 24h under the same scheme as BIMI.
- Only To/CC-only domains get this check, and your own domain is never looked up.

### Lookalike (`findLookalike(domain, references)`)

- References: your root domain, every verified sender root domain in the thread, and the open message's sender domain.
- Compares the registrable label (the part before the public suffix) and the TLD separately. A match means a different domain where any of these hold:
  - label edit distance ≤ 2 (for labels of 5+ characters; ≤ 1 when only the longer label has 5+ characters, e.g. appl/apple; none when both are short, which collide too often, e.g. ups/usps. Changed in review)
  - labels equal once hyphens are removed (`guidepoint-security` vs `guidepointsecurity`)
  - same label with a different TLD (`.co` vs `.com`)
  - punycode (`xn--`) whose skeleton (a small confusables map: Cyrillic а/е/о/р/с/х, Latin rn→m, 0→o, 1→l) equals a reference
- Returns `{ lookalikeOf }` or `null`. Exact matches are never flagged.

### Display-name mismatch (`displayNameMismatch(name, email)`)

- Flags a display name that contains an email address or a `something.tld` domain whose root domain differs from the actual address's root domain. Example: `"ceo@company.com" <x@evil.com>`.
- A plain personal name is never flagged.

## AI changes

- `gsi-analyze-email` data gains `thread: { verifiedSenders: [{ domain, count }], flagged: [{ domain, reason }] }`.
- Criterion #1 (SENDER MISMATCH) gains this rule: "A different organization in the thread is not a mismatch when that domain appears in `verifiedSenders`. Replies from other organizations are normal in intro and vendor threads."
- `flagged` entries are a medium signal, and they escalate when combined with urgency or links.

## Related fix in the same change

BCC and Reply-To detection currently run inside the AI flow (`content.js` ~2082), so they never run when Gemini Nano is unavailable. Move them into `createSecuritySection()`, next to the thread check, and keep passing their results to the AI.

## Review prompt

A `failed`, `unverified-sender` or `flagged` row counts as a warning. It calls `noteReviewWarning()`, sets `bannerState.peopleWarning`, and `reviewVerdicts()` passes it to `reviewPromptSkipReason` / `reviewPromptWarningEffect`, the same way `delayed` is handled.

## Security

- All header values come only from the raw header block, keeping the existing protection against injection through the summary table or body.
- The DOM is built with `createElement`/`textContent` only.
- Only root domains are sent off the machine (dns.google, which already gets the sender domain). Addresses are never sent. Update the README's external-services section and `docs/privacy-policy.html` to say recipient domains are looked up.

## Tests

| File | Covers |
|------|--------|
| `tests/address-list.js` | Quoted names with commas, encoded words, group syntax, bare addresses, duplicates |
| `tests/thread-participants.js` | Sender vs To/CC-only split, you labeled "You", latest-20 cap, grouping by root domain, row states |
| `tests/lookalike.js` | Hyphen, TLD swap, edit distance, punycode skeleton, exact match not flagged, short labels |
| `tests/display-name-mismatch.js` | Address in name, domain in name, plain names untouched |
| `tests/check-domain-mx.js` | MX / null MX / NXDOMAIN / A fallback / error → null |
| `tests/people-chip-flow.js` (jsdom) | Chip states, auto-expand shows only problem rows, INTRO line, body-injected `From`/`Cc` ignored |

## Implementation order

1. ~~**Spike:** thread message IDs in live Gmail~~. Done, see Spike findings.
2. Pure functions and tests: address list, print-view parser (with a body-injection fixture), participants, grouping, lookalike, name mismatch.
3. Add `fromHeader` to page-fetch.js, then `fetchThreadParticipants()`, `getThreadMessageIds()`, the per-message fetch, observer-driven checks of newly expanded messages, and `threadCache`.
4. background.js `checkDomain` (MX) with cache.
5. UI: chip, rows, auto-expand, INTRO line, styles.
6. Move BCC/Reply-To out of the AI path, then add the thread context and criterion change to the AI prompt.
7. Review-prompt wiring.
8. Docs: CLAUDE.md banner tables and architecture tree, README, privacy policy.
