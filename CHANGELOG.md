# Changelog

## 2027-01-01

- [6355f36](https://github.com/lankeami/gmail-sender-info/commit/6355f362593d8dcb2eccbc20963eccdfbf229af8) Require a manifest bump commit on every release run
- [79d8c0a](https://github.com/lankeami/gmail-sender-info/commit/79d8c0ac821118d55f59d37fa710f023ec470eff) Make release tag always match the manifest.json version
  The release skill now uses one version string for manifest.json and the tag (v<manifest version>), lands the manifest bump through a PR instead of a direct commit to main, and refuses to tag unless the tagged commit's manifest.json carries that exact version.

## 2026-12-31

- [b513b8e](https://github.com/lankeami/gmail-sender-info/commit/b513b8ed0aabd99faf0b5e5f004b70485b0936ae) Accept Workspace custom-domain Google Groups as list-forwarded via Google ARC proof (#94)
  Add parseGoogleArcProof(): reads the topmost Authentication-Results, extracts the arc=pass (i=N ... dmarc=pass fromdomain=D) clause with a balanced-paren scan, and requires the ARC-Seal with i=N to carry tag d=google.com (tag-list parsed). computeRecipientChecks() ORs this as a separate term next to the unchanged googlegroups.com path.
- [44d7fb2](https://github.com/lankeami/gmail-sender-info/commit/44d7fb261b13d03f04a9f510749dc7ce866a75a2) Add custom-domain Google Group ARC gate tests and fixture for #94 (red)
- [6129460](https://github.com/lankeami/gmail-sender-info/commit/6129460f1b930eaf3841a3ad53c52f9b1d9087e9) test: banner and gating tests for custom-domain Group ARC proof (#94) (red)
  tests/original-sender-strip-gating.js drives the real #94 fixture (tests/fixtures/custom-domain-group-arc.eml) through tests/helpers/jsdom-banner.js on the raw headers path and the HTML authData path (real page-fetch.js handler): strip shows notify.cloudflare.com with a via badge, verdict not capped to Caution, no .gsi-claim-unverified, Reply-To pill hidden. With its ARC-Seal i=2 removed the fixture still fails closed. Adds a synthetic custom-domain relay with Google ARC proof (b3) and one with a d=evil.example seal (b4).
- [add045c](https://github.com/lankeami/gmail-sender-info/commit/add045c4e52c78be9b0263324d86a80e6985db9c) Raw path recipient headers keep the first occurrence (#90)
- [9888d16](https://github.com/lankeami/gmail-sender-info/commit/9888d16e8d55990488ac930c88e6052f9b0c9a23) Test: recipient headers keep the first occurrence on the raw path (#90) (red)
- [348bbed](https://github.com/lankeami/gmail-sender-info/commit/348bbedda96e5e17623b4b4b73879435a16f14d8) rawHeaderBlockOf() docstring states only the block boundary; duplicate-header handling is up to each parser (Copilot review)
- [5f9d96b](https://github.com/lankeami/gmail-sender-info/commit/5f9d96b4fa5648d2ed5955742233838e526fae62) One header-block rule in content.js, raw/HTML path parity test, wider whitespace-line coverage (#89 review)
  - isSentByMeHeaders() calls rawHeaderBlockOf() instead of its own split; docstrings say "first empty line" - tests/header-block-parity.js: rawHeaderBlockOf() and page-fetch.js extractRawHeaderBlock() cut at the same place (whitespace-only lines, LF/CRLF/mixed, folded headers) - original-sender-gating: group headers and To/Delivered-To after a whitespace-only line, LF and mixed-ending empty lines - README and CLAUDE.md describe the empty-line rule
- [9ea7b30](https://github.com/lankeami/gmail-sender-info/commit/9ea7b307fa4de3d1958ecf47983708bca2a9665b) Raw-path header block ends only at an empty line, so a whitespace-only line cannot hide Reply-To
- [7cf9753](https://github.com/lankeami/gmail-sender-info/commit/7cf9753da743f508dd2ff777875afec5458d8f15) Add original-sender strip gating flow test for #87 (red)
- [86d5555](https://github.com/lankeami/gmail-sender-info/commit/86d555575722d5cd05b2f5dc6172ee16535dfb42) Add docs test for original-sender strip gate and verdict cap (#87) (red)

## 2026-12-30

- [597dfcc](https://github.com/lankeami/gmail-sender-info/commit/597dfcc5e5d51899f5167b513c2e60129969c6c2) Docs: single scored-sender extraction; tests: negative omitted counts and combined link notes (#84 review round 2)
- [585965d](https://github.com/lankeami/gmail-sender-info/commit/585965da715b0e62d752bae3a688a8b98538f5b7) Single AI extraction with the scored sender; slot-pass and cap-sync tests (#84 review round 2)
  - aiScoringSender() resolves X-Original-Sender vs envelope; the AI flow awaits recipient checks first and extracts once with that sender, so no second extraction can read a re-rendered body after the await.
  - Behavioral tests for aiScoringSender and single-extraction ranking replace the source regex in tests/banner-message-id.js.
  - Discriminating tests for the distinct-URL and 3-texts-per-URL slot passes, a content.js/page-fetch.js link-cap parity check, and the prompt() helper now forwards visibleLinksOmitted.
- [f05878c](https://github.com/lankeami/gmail-sender-info/commit/f05878c361a118c0033e60bb3394f4fd641fe346) Select AI link slots by origin, strip userinfo, keep hidden-text anchors (#83)
  - realLinkUrl removes user:pass@ before the host; collectBodyLinks flags such links (userinfo: true) and the prompt marks them, so a long fake prefix cannot push the real host past the href length cap.
  - Visible slots fill by passes: distinct origins (non-sender first), distinct URLs, up to 3 texts per URL, then leftovers, with hiddenText entries first in each pass; a dropped hidden-text entry marks the kept entry for its URL.
- [4a67603](https://github.com/lankeami/gmail-sender-info/commit/4a67603b32932c357e99e7b4c0b83114f59e2c55) Canonicalize AI link hrefs and cap anchor texts per URL (#83)
  - realLinkUrl returns the WHATWG-serialized href for unwrapped Google redirects and plain http(s) links, so the AI sees the host the browser actually opens (tabs/newlines stripped, backslash read as slash).
  - collectBodyLinks gives each distinct URL a visible slot before extra anchor texts, keeps at most 3 texts per URL, and reports visibleLinksOmitted; buildAiUserPrompt adds "+N more visible links".
- [a50313d](https://github.com/lankeami/gmail-sender-info/commit/a50313d898602c5d09e39d48d4f2fa6c2d489b90) Visible links first with separate dedupe sets so a hidden link cannot suppress a visible one; stricter withheld-body test; JSDoc names MESSAGE_CONTAINER_SEL (#81)
- [2da3e03](https://github.com/lankeami/gmail-sender-info/commit/2da3e0351db6a93949fdd3730aa39c9e0a65c8df) Docs: getMessageId strategies match the fail-closed code; CLAUDE.md names resolveSenderEl for extractEmailData/extractProfileImageUrl (#81)
- [9f186ce](https://github.com/lankeami/gmail-sender-info/commit/9f186ce16cf7b92903451c27254b766631c5b78a) Body only from the sender's own container (incl. data-message-id); honest hidden-text docs; real flex-shrink style check (#81)
- [dcd30be](https://github.com/lankeami/gmail-sender-info/commit/dcd30be6082ff27539b7176290baa0b379dcc0dc) Test: behavioral coverage for the bannerKey rebuild and keepChecks no-loop guarantee (#81)
- [37406b8](https://github.com/lankeami/gmail-sender-info/commit/37406b8f58dee7ed97aaf1d51ee15ac0c1517f5b) Test: flow coverage for the extractEmailData-null branch (AI skipped, banner settles) (#81)
- [3c2e443](https://github.com/lankeami/gmail-sender-info/commit/3c2e443b99e775307dbb5515b602a7aa78bbc7e4) Test: rendered people chip title equals its full text in ok and not-checked states (#81)
- [21f24f8](https://github.com/lankeami/gmail-sender-info/commit/21f24f8cf059496eb19a4144f55897ad15a9c719) Keep the gsi-print-view policy and toPrintViewHTML out of Gmail's global scope (#81)
- [0c6ee8a](https://github.com/lankeami/gmail-sender-info/commit/0c6ee8a3903f631a1f1ddd254824fcf7761d857b) Test: gsi-print-view policy and toPrintViewHTML are not page globals (red)
- [479ec8f](https://github.com/lankeami/gmail-sender-info/commit/479ec8fceda5c89391b26f1254ecd7e9002daa9a) Share normEmail/senderAddr and MESSAGE_CONTAINER_SEL across sender and message-id resolution (#81)
- [891b771](https://github.com/lankeami/gmail-sender-info/commit/891b771733cd889d11745bfd86d91e63e26d4479) Test: one email normalization helper and one message-container selector (red)
- [c96b0d5](https://github.com/lankeami/gmail-sender-info/commit/c96b0d503f8be42f0885bc6dff80b99dcfd3ca3a) Reattach JSDoc blocks to messageIdHex, confirmedSentByMe, getBannerSenderEl and getEmailFromView (#81)
- [f6d01bb](https://github.com/lankeami/gmail-sender-info/commit/f6d01bbb6d1aff90b7c58f588cf7c2c59f97e421) Profile photo uses resolveSenderEl: same message as the verdict, no photo when the envelope matches no sender (#81)
- [2a42d65](https://github.com/lankeami/gmail-sender-info/commit/2a42d657b505f823a1e041e63b5a15f05af927f8) Test: profile photo never comes from another sender's message; full getBannerSenderEl deps in tests (red)
- [9bad17f](https://github.com/lankeami/gmail-sender-info/commit/9bad17f302b14d221c87183508581742e16d2b01) Fetch data-message-id-only messages under their hex id so your own reply can be confirmed (#81)
- [18222b4](https://github.com/lankeami/gmail-sender-info/commit/18222b48e7d02a9c45913919863b585b6f04cce3) Test: data-message-id-only messages reach the sent-by-you confirmation (red)
- [4b69c7e](https://github.com/lankeami/gmail-sender-info/commit/4b69c7ef774a35b7db057f4adaa0d0d38379780d) Restore CHANGELOG history and prepend the #81 entries (#81)
- [ab87903](https://github.com/lankeami/gmail-sender-info/commit/ab87903b6458c4d67fe4167a3d05390e2b3f7ed9) Test: CHANGELOG keeps its heading and pre-#81 history (red)
- [4e8fb87](https://github.com/lankeami/gmail-sender-info/commit/4e8fb87351f2e45f59b6eae5063f18f6da1781ee) Link list: visible links first, concealed ones capped at 5 and sent as origin only; descendant-aware visibility (#81)
- [c726b7d](https://github.com/lankeami/gmail-sender-info/commit/c726b7d55ce3d17e59005cbd87fabefeab3f8cd2) Keep boxed but concealed links as '(hidden link)' instead of dropping them; drop only box-less links (#81)
- [eb4052e](https://github.com/lankeami/gmail-sender-info/commit/eb4052eaa46295e8258e60a707a3b466ad3dc6f4) Trust the banner element only inside an expanded message; scan data-message-id too; stricter visibility check (#81)
- [4715481](https://github.com/lankeami/gmail-sender-info/commit/47154815dc6eb038d13a6cd210c3ecdb7e5616cf) Keep checks across same-thread rebuilds; carry the selected message identity; drop hidden links and bodies (#81)
  - removeBanner({ keepChecks }) and insertBanner -> keepChecks: true, so a rebuild in the same thread keeps sent-by-you confirmations instead of looping confirm -> rebuild -> reset -> refetch
  - resolveSenderEl(envelopeEmail): the banner's own element when it has that address, so getMessageId/extractEmailData use the selected message (an unconfirmed own-address spoof is not swapped for your confirmed reply)
  - extractEmailData: a non-rendered body (checkVisibility false) yields no text or links; hidden anchors are dropped; link text is innerText
- [cff79d8](https://github.com/lankeami/gmail-sender-info/commit/cff79d8f68b8a48fdb3669f0af1d019c5bf718e2) Skip your own message only once its headers confirm you sent it; rendered body text only (#81)
  - confirmedSentByMe(id): a message from your address is skipped by getBannerSenderEl only when its fetched raw headers pass isSentByMeHeaders (a From address alone is spoofable); unconfirmed, failed or inbound-looking messages are still described, and bannerKey rebuilds the banner when the confirmation arrives
  - extractEmailData reads innerText only (no textContent fallback), which reduces hidden text reaching the AI (not font-size 0, background-colored, clipped or off-screen text); tests mirror innerText in jsdom instead
- [6260ec0](https://github.com/lankeami/gmail-sender-info/commit/6260ec074d82dd17797f62f12cf7c87e21ecdb9e) Describe the latest other sender; refuse contradicted fallbacks; never analyze another sender's mail; refresh per message (#81)
  - getBannerSenderEl skips your own messages (getAccountEmail), so a thread you replied to last describes the latest other sender (live Gmail showed the strip on your own sent reply with grey pills and Caution)
  - getMessageId: the single-message fallbacks refuse a container that holds a different sender or excludes the matched sender -> null (Caution)
  - extractEmailData returns null when the envelope matches no sender (AI then treated as unavailable) and reads the body only from the resolved message
  - bannerKey(email) = address + resolved message id drives the refresh check
  - Test DOMs nest the sender header inside its message container, as Gmail does
- [aec4dae](https://github.com/lankeami/gmail-sender-info/commit/aec4dae78b3caa8669d9720b42059f33c6c83c7d) Localized Gmail: neutral grey chip and no INTRO line when recipients were not checked (#79)
- [9e0ff74](https://github.com/lankeami/gmail-sender-info/commit/9e0ff74735a74c4940d9f067e5177b4962559831) Address review round 2 (seventh run): review prompt waits for the people pass; neutral state for localized Gmail; prompt hardening and test fixes (#79)
  - bannerState.peopleDone + 'people-pending' skip reason: the review prompt waits for the people pass, so with AI unavailable a late flagged row can no longer arrive after the tab's one ask was used (flow test)
  - Localized Gmail (no recognized To/Cc label): records get recipientsUnchecked instead of ambiguous; recipientsUncheckedRow() adds a neutral grey "Recipients not checked" row that is never a review warning
  - buildAiUserPrompt: no Math.random fallback; without Web Crypto it returns null and the analysis handler answers unavailable. fold() turns \r\n, \r, U+0085, U+2028 and U+2029 into \n so every line gets the "| " prefix
  - PEOPLE_CONTEXT_WAIT_MS replaces the 12000 ms literal
  - Tests: AI prompt caps both lists at 20 (behavioral), onPassError with only cached rows, guarded src.match() in two test files, fixed doc comment
- [59aa620](https://github.com/lankeami/gmail-sender-info/commit/59aa620c3ee5af3360f3c989ba86e42f6806cd08) Address review round 2: explicit aiUnavailable flag for INTRO; cover header-fetch failure and no message id; exact MX cap counts (#79)
  - introLineAction(bannerState): clear / render / wait, using an explicit bannerState.aiUnavailable flag set where the AI line is hidden, instead of the AI line's display (renderIntroLine un-hides it, so a later INTRO text change never re-rendered)
  - review-prompt-flow: header fetch error and no message id with AI on: the AI request is still sent without recipientStatus/replyToMismatch and the AI line settles
  - MX cap test: all 30 CC domains scripted no-MX; exactly 20 looked up, exactly 20 flagged rows, the 10 past the cap stay domain-only
- [cb00226](https://github.com/lankeami/gmail-sender-info/commit/cb00226125d41fd9b94a1d164804ea7758a3e816) Count your own messages in the own-org check; INTRO uses the shared warning gate; keep undated raw messages (#79)
  - buildThreadParticipants counts confirmedSent per sender (isSentByMeHeaders); classifyOrg's own-org partial-check rule now includes messages from your address: each must be checked or confirmed sent, else sender-unchecked
  - introLineText: suppressed by peopleRowsWarning() (failed, unverified-sender, flagged) or an unreadable row, and requires every sender's messages to be accounted for, including yours
  - setThreadRows keeps confirmedSent
  - threadRawMessage keeps a record with a readable From but no Date, so it is matched by address and its auth (or caution) is not dropped
- [ae159d8](https://github.com/lankeami/gmail-sender-info/commit/ae159d82c4b53b3ddf1d0fc1a8584fe23a96f062) Fail closed on unconfirmed own-address mail; block INTRO on any unverified row; keep 1-edit lookalikes of 5+ char brands (#79)
  - isSentByMeHeaders(result): a message from your address skips its verdict only when the raw header block was read and has no Authentication-Results and no Delivered-To (both present on every inbound Gmail message). Errors, a missing header block or inbound markers keep getVerdict(null) = caution, so a spoof whose auth could not be read no longer passes silently
  - introLineText returns null when any row is unverified-sender
  - findLookalike: <=2 edits when both labels have 5+ chars, <=1 when only the longer does (appl vs apple), none when both are short (ups vs usps)
- [aa1c6f2](https://github.com/lankeami/gmail-sender-info/commit/aa1c6f29cc3d363d8f35d6199aacbd5286b4febb) Address review round 2: your own sent mail adds no verdict; no edit-distance lookalikes for short labels (#79)
  - buildThreadParticipants: a message you sent with no Authentication-Results adds no verdict, so your own replies no longer mark your org "auth incomplete", raise a review warning or block INTRO. A message from your address that arrives with auth results (a spoof) is still checked
  - introLineText: your own sent messages never block INTRO; an org whose only sender is you counts as verified when it is your own org
  - findLookalike: edit distance only when both labels have 5+ chars; short labels match only on TLD swap, hyphens or the confusables skeleton (ups/usps, ibm/ibn no longer flagged)
- [59dc5ce](https://github.com/lankeami/gmail-sender-info/commit/59dc5ce0f9d3549d0047f9ba6b5c8b6ac3a82bf4) Bound expanded-message retries; keep checks and unreadable in the thread cache (#79)
  - checkExpandedMessages: failed fetches go to state.failures with exponential backoff (2s, 4s) and stop after 3 tries; reset on thread change and in removeBanner(); onChecked fires only when a fetch succeeded, so a failing fetch can no longer loop through re-render -> scan -> retry
  - setThreadRows: keep `unreadable` and a structured copy of `checks`, so a cached reopen still suppresses INTRO for unreadable rows and still sends the AI its flagged reasons
- [a663300](https://github.com/lankeami/gmail-sender-info/commit/a6633003dd6c26c6062e5714a39e6976ec1068ec) Address review round 2: own sender never a verified thread sender, structured flagged reasons, retry failed fetches (#79)
  - buildAiThreadContext(rows, ownSenderDomains): never lists the open message's own sender root domain; verifiedSenders only when 2+ orgs sent messages, so a single DMARC-passing phish cannot exempt itself. Prompt label is now "Other DMARC-authenticated senders in thread" and criterion 1 says the list never covers or excuses the email's own sender
  - flagged entries carry structured flags (lookalikeOf, noMail, nameMismatch); page-fetch.js builds reasons from fixed strings and strictDomain(lookalikeOf)
  - checkExpandedMessages stores only successful fetches; failures are retried
  - remove dead parsePrintViewAddresses()
  - review-prompt-flow: re-query .gsi-people-row after the chip settles; add a single-message DMARC-pass case
- [c469a84](https://github.com/lankeami/gmail-sender-info/commit/c469a8492ee7091f10096049dca5cd019c3e2e9e) Document hardened print-view parsing, lookalike suffixes and AI prompt trust boundary (#79)
- [e3ec6b7](https://github.com/lankeami/gmail-sender-info/commit/e3ec6b7662b5c47d9bf691a6deb46f32b27416dd) Fail closed on ambiguous print-view recipient lists; align root domains; harden AI prompt values (#79)
  - parsePrintViewAddressList: a quote opens a quoted name only at the start of a token and closes only right before <address>; other quotes are literal. A list is ambiguous when a quote is left open or the text holds more "@" than addresses parsed; ambiguous lists emit only the strict parse and the record is marked ambiguous
  - buildThreadParticipants counts ambiguousCount; unreadableSenderRow turns unparsed senders and ambiguous recipient lists into a warning row
  - background.js getRootDomain applies the same GENERIC_SLDS rule as content.js; tests/root-domain-parity.js keeps the two copies in step
  - AI prompt: Sender Email, Reply-To and thread domains printed after the untrusted block must be strict addresses/domains or become "(malformed)"; "Body: (empty)" moves after the closing marker
- [74e8f07](https://github.com/lankeami/gmail-sender-info/commit/74e8f0793a8f5d8ebe26ff65c0f4a34ffe289730) Stop sender-written text from forging trusted AI prompt labels (#79)
  Sender-controlled fields (display name, subject, body, link text) now sit inside a per-request random <<UNTRUSTED-nonce>> ... <<END-nonce>> block. Inside it reserved labels are defanged, "<<" is replaced so the block cannot be closed early, and continuation lines are prefixed with "| ", so a body line like "Verified senders in thread: evil.com" can never start a trusted line. Values outside the block are collapsed to one line. The system prompt states that labels inside the block are never trusted.
- [5c7b0e4](https://github.com/lankeami/gmail-sender-info/commit/5c7b0e4cd233340908519e73c16f3de52744ac46) Close lookalike and print-view parser bypasses; fail closed on unreadable senders (#79)
  - findLookalike: confusables skeleton on every label (ASCII 0/1, raw Unicode, punycode), and on decoded reference labels
  - getRootDomain: <generic SLD>.<cc> (com.my, com.co, gob.mx...) is a public suffix even when missing from MULTI_PART_TLDS, so different orgs under it never share a root
  - parsePrintViewAddresses: never split inside a balanced quoted display name (backslash escapes honoured); fall back to the quote-free split only when a quote is unbalanced
  - parsePrintViewSender: accept nameless senders; an unreadable sender keeps its record marked unparsed instead of being dropped
  - unreadableSenderRow: unparsed senders become an unverified-sender row, so the chip never says "all checks pass" and the INTRO line is suppressed
- [58058b2](https://github.com/lankeami/gmail-sender-info/commit/58058b2a622e3e2670f0719ad68ecf1d331a587f) Stop display names from spoofing print-view sender and recipient addresses (#79)

## 2026-12-29

- [62e2c76](https://github.com/lankeami/gmail-sender-info/commit/62e2c768f8d8574d1400fd0c88ac8303368f144b) AI prompt: verifiedSenders exempts SENDER MISMATCH; flagged participants are a medium signal (#79)
- [863b901](https://github.com/lankeami/gmail-sender-info/commit/863b901db17cc5aa1027d58e9f4ce9fd4718fabc) Move BCC and Reply-To detection into createSecuritySection (#79)
  Pills now render from header parsing even when Gemini Nano is unavailable. Computed results (origSender, recipientStatus, replyToMismatch) are cached on the security cache entry and handed to the AI path via bannerState.recipientChecks, so the AI request fields are unchanged. Makes tests/bcc-replyto-no-ai.js pass.
- [87b75bf](https://github.com/lankeami/gmail-sender-info/commit/87b75bfa6dd7d76e58451e66bfa78d310f247c43) Add failing review-prompt tests for thread people warnings (#79)
  failed, unverified-sender and flagged people rows must block the review prompt and set gsi_warned_at, like DELAYED. Unit cases pin the peopleRowsWarning(rows) / reviewVerdicts().peopleWarning contract; the jsdom flow drives real print-view and view=om replies for each row state plus a clean-thread control. Red until step 26 wires bannerState.peopleWarning.
- [20071ea](https://github.com/lankeami/gmail-sender-info/commit/20071ea21540f92e93066f4355d4ae67ef72b98b) Add failing AI prompt tests for thread verifiedSenders/flagged context (#79)
  Step 23 (red): amended SENDER MISMATCH criterion exempting verifiedSenders domains, flagged as a medium signal, and buildAiUserPrompt rendering thread: { verifiedSenders, flagged } with sanitization.
- [f0d4154](https://github.com/lankeami/gmail-sender-info/commit/f0d41545728dd2a931fe2c02e82f1af3596f2cdb) Add failing test: BCC and Reply-To pills render when AI is unavailable (#79)
  Red by design (TDD step 21). Step 22 moves detection into createSecuritySection().
- [42472d3](https://github.com/lankeami/gmail-sender-info/commit/42472d37fa75677c6dbbbf0322fa46b1418efa77) Add print-view participant parser to page-fetch.js (#79)
  parsePrintViewParticipants(html) reads only the header rows of each top-level table.message in Gmail's print view: the sender cell and date, then To:/Cc: rows up to the body row (first row holding a nested table). Body cells and table.message elements nested in a body are never read, so injected From:/To:/Cc: lines cannot add participants. Makes tests/print-view-participants.js pass.
- [cd9cc1b](https://github.com/lankeami/gmail-sender-info/commit/cd9cc1b49b152d6bdc791d3c512801f49da7bc0a) Add failing address-list parser tests (#79)
  Red step for parseAddressList(): quoted names with commas, RFC 2047 encoded words, group syntax, bare addresses, and duplicate removal.
- [cbaa31c](https://github.com/lankeami/gmail-sender-info/commit/cbaa31c1dd80fab4fe55d72b6211052bb5ac638e) Add failing print-view participant parser test (#79)
  Fixture of Gmail print-view table.message elements whose body cells carry fake From:/To:/Cc: lines, a quoted block and a nested table.message. Asserts parsePrintViewParticipants() in src/page-fetch.js reads only header rows. Red: function not yet implemented.
- [0d583c0](https://github.com/lankeami/gmail-sender-info/commit/0d583c0a0c3f626319ccb87f03e7129c38a2abf4) Add failing thread participants tests (#79)
  Covers buildThreadParticipants(), groupByOrg() and classifyOrg(): sender vs To/Cc-only split, you labeled "You", raw/print-view match by address and minute, latest-20 cap with older count, root-domain grouping, and row states verified/failed/sender-unchecked/unverified-sender/domain-only/flagged/own. Red until step 6 implements the functions in src/content.js.
- [7b2ae4f](https://github.com/lankeami/gmail-sender-info/commit/7b2ae4f8e025ef16ae77c1c1aaf83dc06268c57d) Add failing tests/lookalike.js for findLookalike (#79)
- [00aa327](https://github.com/lankeami/gmail-sender-info/commit/00aa327ba285b8a8073cf4cdb96c3ec87d1c5ae6) Add failing tests for displayNameMismatch (#79)
  Covers address in display name, domain in display name, plain personal names untouched, and missing input. Red until displayNameMismatch() is added to src/content.js (step 10).
- [6ad2091](https://github.com/lankeami/gmail-sender-info/commit/6ad2091e3f602cf69ba84899f290176ea9d26058) test: add failing check-domain-mx tests for checkDomain MX lookup (#79)
- [3321804](https://github.com/lankeami/gmail-sender-info/commit/3321804e15d939e9c01464f63669aaeed8e09eaf) feature | checkDomain MX lookup in background via dns.google, cached 24h (#79)
  Adds checkDomainMx() and the { action: 'checkDomain', domain, ownDomain? } message. Root domain only is sent to dns.google; own domain is skipped; true/false cached 24h under gsi_mx:<root>, failed lookups (null) not cached. Extends tests/check-domain-mx.js with cache, normalization, own-domain and invalid-input cases.
- [f1f41bf](https://github.com/lankeami/gmail-sender-info/commit/f1f41bfd182699b3066b385e783537dbd4cb217e) Add findLookalike(domain, references) for thread participants (#79)
  Flags a domain whose registrable label looks like a reference domain: hyphen removal, TLD swap, edit distance (<=2 for 5+ char labels, 1 for shorter), and a punycode confusables skeleton. Same root is never flagged. Tested by tests/lookalike.js.
- [84179d7](https://github.com/lankeami/gmail-sender-info/commit/84179d753121cbcab390d6f92cbbd1cca565ddf1) Use Gmail's placeholder avatar for the sender-search fallback
  When the sender has no real photo, reuse Gmail's own default-user avatar image (from the sender's avatar element) inside the fallback link instead of the envelope glyph. The glyph remains when no placeholder is found or the image fails to load, and a glyph fallback is upgraded on a later retry.

## 2026-12-28

- [b8e8bba](https://github.com/lankeami/gmail-sender-info/commit/b8e8bbabd28af051105391efa4d2f1b811b5831c) Add createSenderSearchFallback helper and tests (#75)
- [b959fbf](https://github.com/lankeami/gmail-sender-info/commit/b959fbf693cc83903c79692cc9c4ab86b90ee3af) Wire sender-search fallback into profile link paths (#75)
- [f27e3bc](https://github.com/lankeami/gmail-sender-info/commit/f27e3bc80521550a566eb0272ef1ca1a03cde4a6) Update createProfileLink comment for fallback swap (#75)
- [1b5838c](https://github.com/lankeami/gmail-sender-info/commit/1b5838cccaa55871eb0a2fd68a1d6ade847d85f3) Stop late envelope retries overwriting the original sender's profile link (#75)
- [a956753](https://github.com/lankeami/gmail-sender-info/commit/a956753bf90093c872c2cc5d3d09b4534ddce3d5) Add aria-label and text-presentation glyph to the sender-search fallback (#75)
- [b8d4ac1](https://github.com/lankeami/gmail-sender-info/commit/b8d4ac17d847d390657acca7f485e30e61d54b64) Size the fallback glyph and drop dead fallback CSS selectors (#75)
- [b7a0344](https://github.com/lankeami/gmail-sender-info/commit/b7a0344ff2ec1fe899b112fb48a7a494a17a1562) Add failing wiring assertions for sender-search fallback (#75)
- [0343e25](https://github.com/lankeami/gmail-sender-info/commit/0343e2577d2cc5ce3cf8b910c7cc5672ec65145f) Style .gsi-profile-fallback avatar glyph (#75)
- [500b681](https://github.com/lankeami/gmail-sender-info/commit/500b6811cedf7490a5fa5cf364f9ba1a38626f66) Document .gsi-profile-fallback and its data flow in CLAUDE.md (#75)

## 2026-12-26

- [62a0ef7](https://github.com/lankeami/gmail-sender-info/commit/62a0ef79b6d7fd675d6da1ef82a7fe5156ae022c) Deduplicate concurrent fetchEmailHeaders calls by messageId (#69)
  Concurrent callers for the same messageId now share a single postMessage and promise via a pendingHeaderFetches Map, matching the existing requestSenderInfo dedup pattern. The Map is cleaned on success, error, and timeout.
- [12f6c1b](https://github.com/lankeami/gmail-sender-info/commit/12f6c1bd1ce437ac9794fbfdd2c1135c41ea0bbf) Add SecurityCache helper with TTL expiry, size cap, and tests (#69)
  Bounded in-memory cache for content-script auth-results lookups: 5-min TTL with lazy removal on read and eager sweep on write, max 20 entries with oldest-insertion eviction. Includes 33 assertions covering expiry, eviction, overwrite, and delete.
- [fdea2f8](https://github.com/lankeami/gmail-sender-info/commit/fdea2f80a9b1512c4940afbcc51b2583ab81679c) fix: extract recipient headers from raw header block only
  Recipient headers (Reply-To, Delivered-To, X-Original-Sender, To, Cc, Bcc, mailing-list markers) were extracted from the full stripped HTML text of Gmail's "Show original" page. An attacker could inject fake header values via the summary-table Subject field or the message body.
- [a45d980](https://github.com/lankeami/gmail-sender-info/commit/a45d980ddc944aeaa4a790489ba5aef918b9a433) Share timestamp analysis between pill and Debug; one threshold (#21)
  Review follow-ups: - analyzeTimestamps() is the single path for the DELAYED pill and the Debug section, so they can't disagree. Debug now shows every Date value, which oldest Date was used, and the last-hop receive time, even when nothing is flagged. - timestampDelayThresholdHours() replaces the three hardcoded copies of 24 (detection, pill title, Debug label).

## 2026-12-24

- [8b8affe](https://github.com/lankeami/gmail-sender-info/commit/8b8affed7882013ded1d3ab9453756e09470ba2f) Address review: DELAYED blocks the review prompt, round delay up, test wiring (#21)
  - A DELAYED email counts as a warning for the review prompt (removes a visible row, sets gsi_warned_at). A replayed DKIM-signed email can pass auth, so the "Rate it" ask must not appear next to the DELAYED pill. - Round the reported delay up so a flagged email never reads "24h". - Tests: banner wiring under jsdom (pill text/tooltip, Trusted verdict kept, prompt blocked, cache reuse, rawHeaderBlock not retained, 1h negative), the real page-fetch handler attaching rawHeaderBlock (vm), entity-decoder branches, CRLF/no-blank-line blocks, 24h/48h boundaries.
- [4031cf6](https://github.com/lankeami/gmail-sender-info/commit/4031cf617bafbe778141b4ab4ebfd5f14fe2e803) Don't keep raw header text in the security cache (#21)
- [57b4f45](https://github.com/lankeami/gmail-sender-info/commit/57b4f456956507b29cc9be1fba9c6dce4fb57e2b) Harden timestamp anomaly parsing against header injection (#21)
  - HTML "Show original" path: read Date/Received only from the raw-message <pre> header block, decoding entities once, instead of regexing the whole tag-stripped page (summary table and body were attacker-reachable, and double entity decoding let "&amp;#10;" become a newline). - Both paths now share extractRawHeaderLines (case-insensitive, unfolded). - Use the oldest of multiple Date headers so a prepended unsigned Date cannot mask a replayed DKIM-signed one.
- [c1ae225](https://github.com/lankeami/gmail-sender-info/commit/c1ae2254b151588e6d32b6e2a275bff700b23ba6) Flag delayed delivery from Date vs Received headers (#21)
  Compare the Date header with the timestamp on the topmost Received header and show an orange DELAYED pill when delivery lagged by more than 24 hours (delayed-delivery and replay patterns). Works on both the raw and HTML "Show original" header paths, runs in createSecuritySection so it is not gated on on-device AI, and shows the exact sent/received times in the tooltip and Debug section.

## Unreleased

- Replace the in-email review nag with one calm prompt. It shows only when that email's final auth verdict is Trusted and on-device AI has finished without Caution or Reject (a failed or unavailable AI check does not block), after 7 days and 20 opened emails, and only once a warning has been shown or 30 days have passed with none. The ask waits until AI is done, so it does not appear and then vanish. Seeing it once consumes that Gmail tab. A warning removes the row if it is up and does not change that, and it does not snooze. A warning before the prompt has been shown leaves the tab free to ask on the next Trusted email. Rate it opens the Chrome Web Store reviews page and never asks again. Not now waits 30 days; a second Not now, or Report a problem, never asks again. The row is one full-width line: "Checked {count} emails for you." on the left, buttons on the right.
- Chrome Web Store summary in `manifest.json` is now the approved 129-character description. The version is unchanged.

## 2026-10-29

- [5ddfd06](https://github.com/lankeami/gmail-sender-info/commit/5ddfd06d46458536c266bd4087627397945a7c4e) Remove tracked Playwright log and sync CLAUDE.md permissions (#61)
  .playwright-mcp/ is already in .gitignore, but one console log was committed before that and is still tracked.
- [256b61b](https://github.com/lankeami/gmail-sender-info/commit/256b61bf5e5d6f2ab9bd048b4bd3d3e6daeeff00) Add GitHub Actions workflow to run tests (#59)
  None of the test scripts in tests/ ran in CI, so regressions in the auth-results parser, profile image extraction, or AI prompt could merge unnoticed.
- [abb1df1](https://github.com/lankeami/gmail-sender-info/commit/abb1df18ef94d6016b6ec51d5dbc1151841debcc) Require https for BIMI logos and scope postMessage to page origin (#60)
  BIMI logo URLs come from the sender's DNS TXT record, but lookupBimi() only checked for a .svg suffix, so http: (and odd schemes such as data: or javascript:) URLs were passed on to the page as image sources. Also, every window.postMessage between content.js and page-fetch.js used '*' as the target origin even though both scripts share one window.
- [7f75551](https://github.com/lankeami/gmail-sender-info/commit/7f75551708711db4919a01b180de2185f12dbba8) Escape envelope email in extractEmailData selector (#58)
  extractEmailData() interpolated the envelope email straight into a .gD[email="..."] attribute selector. An address containing a quote or bracket would break the selector (querySelector throws, or matches something unintended). The other two selectors built from the envelope email already use CSS.escape().
- [16bfcf2](https://github.com/lankeami/gmail-sender-info/commit/16bfcf258302087ffdd506f34d10d3c57255cabd) Key sender info cache by domain instead of full email (#57)
  Cached sender info is now stored per sending domain rather than per full address, so one lookup serves every sender at that domain.
- [7caf429](https://github.com/lankeami/gmail-sender-info/commit/7caf4298f40ac7bc83b75dbeb9f7280fbbc8da8e) Align privacy policy and store docs with actual data handling (#56)
  The privacy policy said the extension never reads email body content and never contacts non-Google servers. The on-device AI check, which runs automatically when Chrome's Gemini Nano is available, reads the open email's subject, up to 2000 characters of body, and up to 20 links, and the browser loads BIMI logos and favicon.ico files directly from sender-controlled hosts.

## 2026-10-20

- [d5cdd18](https://github.com/lankeami/gmail-sender-info/commit/d5cdd18a1a288f534aae6544f0591113a68ab0e6) chore: bump manifest version to 2026.1020.1117
- [37702f7](https://github.com/lankeami/gmail-sender-info/commit/37702f7cc1333b29cbe1138368ffbdb92d80f65a) Accept lh{N}.google.com as avatar hostname
  Google serves profile photos from both lh3.googleusercontent.com and lh3.google.com. The strict hostname check was rejecting the latter, causing Strategy 1 to find the correct hovercard element but then discard it because the URL did not match.
- [2e8cac0](https://github.com/lankeami/gmail-sender-info/commit/2e8cac051394cd9d0fa3ed6e16f6cba427f3ec16) Skip other users' avatars in Strategy 2 container search
  Strategy 2 was picking up the reply-box avatar (current user's photo when the sender had no hovercard image. Now checks data-hovercard-id on candidate images and skips any that belong to a different email than the sender.
- [3172813](https://github.com/lankeami/gmail-sender-info/commit/3172813ae088d834def4b37fa964d194517bf26b) Harden profile image URL validation against body-embedded spoofing
  Replace substring-based googleusercontent.com check with strict isGoogleAvatarUrl() that parses the URL and validates hostname (lh{N}.googleusercontent.com) and avatar-specific paths (/a/, /a-/, /cm/, /ogw/). Skip images inside Gmail message body (.a3s, .ii) in Strategy 2 to prevent malicious emails from injecting fake sender avatars.

## 2026-10-16

- [1742665](https://github.com/lankeami/gmail-sender-info/commit/17426651361d9f9eae1e3d2d8dfb9937e46825b4) chore: release 2026.1016.1019
- [ef64ec8](https://github.com/lankeami/gmail-sender-info/commit/ef64ec8077b796a4b32dffbc34ed2577eb7f0b80) Fix AI setup button showing for users with working models
  The availability check condition in content.js ignored the `available` flag and checked the raw `status` string, so Chrome returning "downloadable" (even when the model worked) triggered the setup button. Trust `available` as the source of truth instead.

## 2026-10-08

- [b0933e2](https://github.com/lankeami/gmail-sender-info/commit/b0933e2c2151a12ea878745d5309d069919ee395) chore: release 2026.1008.1142
- [316884e](https://github.com/lankeami/gmail-sender-info/commit/316884e810196517bb6df5cf56a5c0e7c3efa0de) Show refresh nudge instead of removing banner on extension update
  When Chrome auto-updates the extension, the old content script runtime context is invalidated. Previously this removed the banner entirely, leaving users with no UI until a manual page refresh.

## 2026-10-07

- [2ef1c94](https://github.com/lankeami/gmail-sender-info/commit/2ef1c944b144e1d0a4da32226a96b22cf1ac8bf2) chore: bump manifest version to 2026.1007.1045
- [8b30c99](https://github.com/lankeami/gmail-sender-info/commit/8b30c99bdebb80273ad1fe69dc6562d6538dd279) Update README sender-mismatch description to match broadened criterion
- [a52ac04](https://github.com/lankeami/gmail-sender-info/commit/a52ac049c1f84c8dbd971b725a5a3152c3fee9c0) Broaden AI sender-mismatch check to detect brand impersonation in body (#44)
  Criterion 1 now instructs Gemini Nano to check the subject and body content (company names, portal names, department names, "signed by" attributions) for brand claims that conflict with the sending domain, even when the display name itself is generic (e.g. "HR", "IT Support").

## 2026-10-04

- [c5d414d](https://github.com/lankeami/gmail-sender-info/commit/c5d414d6ea31f36db9a579ddb843f8f6cfa6f45c) Make auth-results sanitizer escape-aware for quoted-pairs
  - Quoted-string strip is now quoted-pair aware, so an escaped quote does not close the string: reason="trusted \"; spf=pass" can no longer fabricate an SPF pass, while an escaped backslash before a real closing quote still closes correctly - Comment stripping replaced with an escape-aware depth scanner: an escaped close-paren inside a comment no longer ends it, and an unterminated comment discards the rest of the field instead of leaking its contents into method matching; text before the unterminated comment still parses - Adds 10 assertions covering escaped quotes, escaped backslashes, escaped parens, nested comments with escapes, and unterminated comments (60 total)
- [d223094](https://github.com/lankeami/gmail-sender-info/commit/d223094d2a879e8f15adcb1231d558fbe0120da2) Harden auth-results parsing against quoted/comment injection and header leaks
  Raw header path (content.js): - Strip quoted strings and (nested) parenthesized comments from the whole header before splitting on semicolons — RFC 7601 allows ';' inside both, so per-segment stripping severed the pairs and let reason text like reason="policy; spf=pass" or comments be parsed as real results - Truncate at an unterminated quote instead of parsing its contents - First result wins when a method repeats across segments (restores pre-refactor behavior; last-wins flipped dual-signed dkim=pass;dkim=fail emails from Trusted to Dangerous) - Restore per-method value lists (softfail is SPF-only, bestguesspass is DMARC-only) so dkim=softfail no longer renders a red fail pill
- [409b67e](https://github.com/lankeami/gmail-sender-info/commit/409b67e726d68a2ff85ef2e6d0c696bcea1490a5) Fix quoted reason text misparsing and gateway matcher word boundary
  - Strip RFC 7601 quoted strings from segments before matching methods, preventing reason="policy says spf=pass" from producing false passes - Add trailing \b to gateway.spf regex to prevent prefix matches like gateway.spf=passive matching as pass - Add test cases for both issues (34 total, all passing)
- [6f0f14a](https://github.com/lankeami/gmail-sender-info/commit/6f0f14a2cb48d4913c1e08dcdd5edfcbdb1c24a0) Address Copilot review feedback on auth-results parsing
  - Add trailing \b word boundary to all value regexes (prevents "PASSIVE" matching as "PASS") - Fix Gateway SPF lookbehind for variable whitespace by splicing out the gateway match before running the plain SPF regex - Remove whole-segment `continue` for arc/i prefixes that dropped valid dkim/dmarc in space-separated fallback - Use (?:^|\s) anchor on spf= to prevent matching inside reason strings like reason="spf=pass" - Update README with gateway SPF docs in auth checks and AI signals - Add test cases: PASSIVE prefix, multi-space gateway, reason string spf, space-separated i.spf fallback (28 total)
- [02e20ad](https://github.com/lankeami/gmail-sender-info/commit/02e20ad84d3dd771e8f99b54ded2cb11e0a16737) Add edge case tests for auth-results parsing
  Covers: no-semicolons with gateway.spf, i.spf prefix exclusion, softfail/bestguesspass values, case insensitivity, gateway-only results, and folded multiline headers.
- [03dc22d](https://github.com/lankeami/gmail-sender-info/commit/03dc22def67898d8a7daadfdb9f8f6b3fb59bb05) Refactor Authentication-Results parsing to use RFC 7601 semicolon splitting
  Split on semicolons per RFC 7601 instead of matching bare substrings against the full header line. This prevents gateway.spf=pass (a Google Workspace relay result) from being misread as a genuine spf=pass.

## 2026-10-01

- [9e9d4be](https://github.com/lankeami/gmail-sender-info/commit/9e9d4beee8850267f786b50dec4e1057bd17acca) Keep exact from:@ search for full domain; wildcard only for root domain
- [8400b3e](https://github.com/lankeami/gmail-sender-info/commit/8400b3ed535674336f82684e4d7048c6691f4250) Use from:*domain in Gmail search links to match subdomains and prefixes

## 2026-09-28

- [93dc51e](https://github.com/lankeami/gmail-sender-info/commit/93dc51e3899820d6481374cb1fcdeff8e31d4b4a) Add clickable domain links and external site icon to banner strip
  Full domain and root domain text now link to Gmail searches for from:@domain, and a small external-link icon opens the root domain website in a new tab. Mailing-list domain restore logic updated to preserve link hrefs.

## 2026-08-05

- [d30563a](https://github.com/lankeami/gmail-sender-info/commit/d30563af0ad6678b5d99f129cf5f240e4ce963eb) chore: release v20260805.1956
- [55cf219](https://github.com/lankeami/gmail-sender-info/commit/55cf219447895d0c2e18d791bbaf8ffe6c9d2b21) Fix AI availability: handle model download, crash recovery, and timeouts
  - Only treat status "available" as ready (not "downloading"/"downloadable") - Add "Set up AI safety check" button to trigger model download with user gesture (Chrome requires a click to start the ~2GB Gemini Nano download) - Add withTimeout wrapper to prevent LanguageModel.create/clone/prompt from hanging indefinitely (60s create, 30s clone, 60s prompt) - Show user-friendly messages for each unavailable state: downloading, needs restart, timed out - Try LanguageModel.create() directly when availability() returns "unavailable" to get a more specific error message - Check window.ai.languageModel as fallback API path - Bump version to 2026.0805.2012
- [e40f61a](https://github.com/lankeami/gmail-sender-info/commit/e40f61aa8be9b4a4fd9d21b810dc6f91da6e8b2b) chore: release v20260805.1201
- [2d0e279](https://github.com/lankeami/gmail-sender-info/commit/2d0e27925478ae07644e9b67cb0689fc1818459f) Fix AI summaries by moving LanguageModel from service worker to MAIN world (#37)
  Chrome Prompt API is no longer available in service workers (removed when API moved from origin trial to stable in Chrome 148+). Moved all AI analysis to page-fetch.js (MAIN world) where LanguageModel is available, using the existing postMessage pattern.

## 2026-08-01

- [0983cfc](https://github.com/lankeami/gmail-sender-info/commit/0983cfc23687cbc8fdfea369ff02d841c5c8d270) chore: release v20260801.1037
- [e0155f4](https://github.com/lankeami/gmail-sender-info/commit/e0155f42421cac124f131a07de184950f9026aed) Fix review nag store URL and update copy
