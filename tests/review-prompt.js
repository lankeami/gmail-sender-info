/**
 * Eligibility for the in-email review prompt.
 * Extracts shouldShowReviewPrompt() and effectiveReviewDismissCount() from
 * src/content.js so the tests exercise the shipped decision, not a copy.
 * Run: node tests/review-prompt.js
 *
 * Thread participants (issue #79): a `failed`, `unverified-sender` or
 * `flagged` people row is a review warning, handled like DELAYED.
 *   peopleRowsWarning(rows) -> boolean  true when any row has one of those states
 *   reviewVerdicts(bannerState).peopleWarning  is !!bannerState.peopleWarning
 *   reviewPromptSkipReason / reviewPromptWarningEffect treat
 *   verdicts.peopleWarning like verdicts.delayed.
 */

const fs = require('fs');
const path = require('path');

function extractFunction(filePath, name) {
  const source = fs.readFileSync(filePath, 'utf8');
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found in ${filePath}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced braces extracting ${name} from ${filePath}`);
}

const srcDir = path.join(__dirname, '..', 'src');
const contentPath = path.join(srcDir, 'content.js');
const loaded = eval(
  '(function(){\n' +
  extractFunction(contentPath, 'effectiveReviewDismissCount') + '\n' +
  extractFunction(contentPath, 'reviewPromptSkipReason') + '\n' +
  extractFunction(contentPath, 'reviewAiResultSettlement') + '\n' +
  extractFunction(contentPath, 'reviewAiAvailabilitySettlement') + '\n' +
  extractFunction(contentPath, 'reviewPromptWarningEffect') + '\n' +
  extractFunction(contentPath, 'shouldShowReviewPrompt') + '\n' +
  'return { effectiveReviewDismissCount, reviewPromptSkipReason, reviewAiResultSettlement, reviewAiAvailabilitySettlement, reviewPromptWarningEffect, shouldShowReviewPrompt };\n' +
  '})()'
);
const {
  effectiveReviewDismissCount,
  reviewPromptSkipReason,
  reviewAiResultSettlement,
  reviewAiAvailabilitySettlement,
  reviewPromptWarningEffect,
  shouldShowReviewPrompt,
} = loaded;

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  PASS: ${name}`); }
  else { failed++; console.log(`  FAIL: ${name}`); }
}

const DAY = 86400000;
const now = Date.parse('2026-11-11T00:00:00.000Z');

function eligible(over) {
  return Object.assign({
    gsi_first_use_time: now - 40 * DAY,
    gsi_email_view_count: 214,
    gsi_warned_at: now - 10 * DAY,
    gsi_review_dismiss_count: 0,
    shownThisTab: false,
  }, over || {});
}

function show(overState, overVerdicts) {
  return shouldShowReviewPrompt(
    eligible(overState),
    now,
    Object.assign({ auth: 'trusted', ai: null, aiDone: true }, overVerdicts || {})
  );
}

console.log('trusted vs warning vs loading');
check('trusted auth, AI settled with no verdict: show', show() === true);
check('trusted auth, AI Ok: show', show(null, { ai: 'Ok' }) === true);
check('auth caution: hide', show(null, { auth: 'caution' }) === false);
check('trusted auth but DELAYED (timestamp anomaly): hide', show(null, { delayed: true }) === false);
check('DELAYED skip reason is warning',
  reviewPromptSkipReason(eligible(), now, { auth: 'trusted', ai: null, aiDone: true, delayed: true }) === 'warning');
check('DELAYED removes a visible row',
  reviewPromptWarningEffect({ shownThisTab: true }, { auth: 'trusted', ai: null, aiDone: true, delayed: true }).removeRow === true);
check('auth dangerous: hide', show(null, { auth: 'dangerous' }) === false);
check('auth still loading: hide', show(null, { auth: null }) === false);
check('auth loading string: hide', show(null, { auth: 'loading' }) === false);
check('auth Checking label: hide', show(null, { auth: 'Checking' }) === false);
check('AI Caution blocks a trusted email', show(null, { ai: 'Caution' }) === false);
check('AI Reject blocks a trusted email', show(null, { ai: 'Reject' }) === false);
check('missing verdicts: hide', shouldShowReviewPrompt(eligible(), now, null) === false);
check('missing state: hide', shouldShowReviewPrompt(null, now, { auth: 'trusted', ai: null }) === false);

console.log('thread participants: the prompt waits for the people pass');
{
  check('people pass pending → people-pending',
    reviewPromptSkipReason(eligible(), now, { auth: 'trusted', ai: 'Ok', aiDone: true, peopleDone: false }) === 'people-pending');
  check('people pass pending hides the prompt',
    shouldShowReviewPrompt(eligible(), now, { auth: 'trusted', ai: 'Ok', aiDone: true, peopleDone: false }) === false);
  check('a people warning still wins over people-pending',
    reviewPromptSkipReason(eligible(), now, { auth: 'trusted', ai: 'Ok', aiDone: true, peopleDone: false, peopleWarning: true }) === 'warning');
  check('no people pass on this email (peopleDone undefined) does not block',
    reviewPromptSkipReason(eligible(), now, { auth: 'trusted', ai: 'Ok', aiDone: true }) === null);
}

console.log('thread participants: failed / unverified-sender / flagged rows are warnings');
{
  const trustedOk = { auth: 'trusted', ai: 'Ok', aiDone: true };
  const withPeople = (extra) => Object.assign({}, trustedOk, { peopleWarning: true }, extra || {});
  check('people warning hides a trusted email', show(null, { ai: 'Ok', peopleWarning: true }) === false);
  check('people warning skip reason is warning',
    reviewPromptSkipReason(eligible(), now, withPeople()) === 'warning');
  check('people warning wins while AI is still pending',
    reviewPromptSkipReason(eligible(), now, withPeople({ ai: null, aiDone: false })) === 'warning');
  const effect = reviewPromptWarningEffect({ shownThisTab: true }, withPeople());
  check('people warning removes a visible row', effect.removeRow === true);
  check('people warning keeps a consumed tab consumed and writes no storage',
    effect.shownThisTab === true && effect.storage === null);
  const unseen = reviewPromptWarningEffect({ shownThisTab: false }, withPeople());
  check('people warning before any showing leaves the tab unused',
    unseen.shownThisTab === false && unseen.removeRow === true);
  check('no people warning: trusted+Ok still shows', show(null, { ai: 'Ok', peopleWarning: false }) === true);

  let peopleRowsWarning = null;
  let reviewVerdicts = null;
  try {
    const extra = eval('(function(){\n'
      + extractFunction(contentPath, 'peopleRowsWarning') + '\n'
      + extractFunction(contentPath, 'reviewVerdicts') + '\n'
      + 'return { peopleRowsWarning, reviewVerdicts };\n})()');
    peopleRowsWarning = extra.peopleRowsWarning;
    reviewVerdicts = extra.reviewVerdicts;
  } catch (err) {
    console.log('  (extract failed: ' + err.message + ')');
  }
  const rows = (...states) => states.map((state, i) => ({ domain: 'd' + i + '.test', state, facts: [] }));
  const rowsWarn = (r) => !!peopleRowsWarning && peopleRowsWarning(r) === true;
  const rowsOk = (r) => !!peopleRowsWarning && peopleRowsWarning(r) === false;
  check('peopleRowsWarning: failed row warns', rowsWarn(rows('verified', 'failed')));
  check('peopleRowsWarning: unverified-sender row warns', rowsWarn(rows('own', 'unverified-sender')));
  check('peopleRowsWarning: flagged row warns', rowsWarn(rows('domain-only', 'flagged')));
  check('peopleRowsWarning: verified, own, domain-only and sender-unchecked do not warn',
    rowsOk(rows('verified', 'own', 'domain-only', 'sender-unchecked')));
  check('peopleRowsWarning: empty or missing rows do not warn',
    rowsOk([]) && rowsOk(null) && rowsOk(undefined));
  check('reviewVerdicts carries peopleWarning', !!reviewVerdicts && reviewVerdicts({
    authVerdict: 'trusted', aiVerdict: 'Ok', aiDone: true, delayed: false, peopleWarning: true,
  }).peopleWarning === true);
  check('reviewVerdicts peopleWarning defaults to false', !!reviewVerdicts && reviewVerdicts({
    authVerdict: 'trusted', aiVerdict: 'Ok', aiDone: true,
  }).peopleWarning === false);
  check('reviewVerdicts carries senderUnmatched', !!reviewVerdicts && reviewVerdicts({
    authVerdict: 'trusted', aiVerdict: null, aiDone: true, senderUnmatched: true,
  }).senderUnmatched === true);
  check('reviewVerdicts senderUnmatched defaults to false', !!reviewVerdicts && reviewVerdicts({
    authVerdict: 'trusted', aiVerdict: 'Ok', aiDone: true,
  }).senderUnmatched === false);
}

console.log('sender never matched to a message: no prompt (#81 review)');
{
  // The AI was skipped because the strip's sender could not be tied to a
  // message. That is not "AI unavailable": the prompt must not show.
  check('senderUnmatched skip reason is sender-unmatched',
    reviewPromptSkipReason(eligible(), now, { auth: 'trusted', ai: null, aiDone: true, senderUnmatched: true }) === 'sender-unmatched');
  check('senderUnmatched hides a trusted email',
    shouldShowReviewPrompt(eligible(), now, { auth: 'trusted', ai: null, aiDone: true, senderUnmatched: true }) === false);
  check('senderUnmatched false does not block',
    reviewPromptSkipReason(eligible(), now, { auth: 'trusted', ai: null, aiDone: true, senderUnmatched: false }) === null);
}

console.log('day and count thresholds');
check('exactly 7 days and warned: show', show({ gsi_first_use_time: now - 7 * DAY }) === true);
check('just under 7 days: hide', show({ gsi_first_use_time: now - 7 * DAY + 1 }) === false);
check('20 opened emails: show', show({ gsi_email_view_count: 20 }) === true);
check('19 opened emails: hide', show({ gsi_email_view_count: 19 }) === false);
check('missing view count: hide', show({ gsi_email_view_count: undefined }) === false);
check('missing first use: hide', show({ gsi_first_use_time: undefined }) === false);

console.log('warned_at vs 30-day fallback');
check('warned after 7 days, before 30: show', show({
  gsi_warned_at: now - DAY,
  gsi_first_use_time: now - 7 * DAY,
}) === true);
check('no warning at 7 days: hide', show({
  gsi_warned_at: null,
  gsi_first_use_time: now - 7 * DAY,
}) === false);
check('no warning just under 30 days: hide', show({
  gsi_warned_at: null,
  gsi_first_use_time: now - 30 * DAY + 1,
}) === false);
check('no warning at exactly 30 days: show', show({
  gsi_warned_at: null,
  gsi_first_use_time: now - 30 * DAY,
}) === true);

console.log('dismiss counts 0/1/2');
check('dismiss count 0: show', show({ gsi_review_dismiss_count: 0 }) === true);
check('dismiss count 1 after the snooze expired: show', show({
  gsi_review_dismiss_count: 1,
  gsi_review_snoozed_at: now - 30 * DAY,
}) === true);
check('dismiss count 2: hide', show({ gsi_review_dismiss_count: 2 }) === false);
check('dismiss count 2 after the snooze expired: hide', show({
  gsi_review_dismiss_count: 2,
  gsi_review_snoozed_at: now - 31 * DAY,
}) === false);

console.log('30-day snooze');
check('snoozed 29 days ago: hide', show({
  gsi_review_dismiss_count: 1,
  gsi_review_snoozed_at: now - 29 * DAY,
}) === false);
check('snoozed just under 30 days: hide', show({
  gsi_review_dismiss_count: 0,
  gsi_review_snoozed_at: now - 30 * DAY + 1,
}) === false);
check('snoozed exactly 30 days: show', show({
  gsi_review_dismiss_count: 0,
  gsi_review_snoozed_at: now - 30 * DAY,
}) === true);

console.log('clicked');
check('already rated: hide', show({ gsi_review_clicked_at: now - DAY }) === false);
check('clicked wins over a fresh install otherwise eligible', show({
  gsi_review_clicked_at: 1,
  gsi_review_dismiss_count: 0,
}) === false);

console.log('per-tab once');
check('already shown this tab: hide', show({ shownThisTab: true }) === false);
check('not yet shown this tab: show', show({ shownThisTab: false }) === true);

console.log('migration of old snooze');
{
  const recent = eligible();
  delete recent.gsi_review_dismiss_count;
  recent.gsi_review_snoozed_at = now - 10 * DAY;
  check('old snooze with no count is still inside the 30-day wait',
    shouldShowReviewPrompt(recent, now, { auth: 'trusted', ai: null, aiDone: true }) === false);
  check('old snooze counts as dismiss 1', effectiveReviewDismissCount(recent) === 1);

  const expired = eligible();
  delete expired.gsi_review_dismiss_count;
  expired.gsi_review_snoozed_at = now - 31 * DAY;
  check('old snooze past 30 days can ask once more',
    shouldShowReviewPrompt(expired, now, { auth: 'trusted', ai: 'Ok', aiDone: true }) === true);
  check('that second chance is still only one dismissal',
    effectiveReviewDismissCount(expired) === 1);
  check('the next Not now after an old snooze is the last',
    effectiveReviewDismissCount(expired) + 1 === 2);
}
check('no snooze and no count is zero dismissals', effectiveReviewDismissCount({}) === 0);
check('explicit count 0 is not rewritten to 1',
  effectiveReviewDismissCount({ gsi_review_dismiss_count: 0, gsi_review_snoozed_at: now }) === 0);
check('explicit count 2 is kept',
  effectiveReviewDismissCount({ gsi_review_dismiss_count: 2, gsi_review_snoozed_at: now }) === 2);
check('decision does not mutate the state object', (() => {
  const state = eligible();
  shouldShowReviewPrompt(state, now, { auth: 'trusted', ai: null });
  return state.gsi_email_view_count === 214 && state.gsi_review_dismiss_count === 0;
})());

console.log('AI completion');
{
  check('no show while AI is pending', show(null, { aiDone: false, ai: null }) === false);
  const ok = reviewAiResultSettlement({ verdict: 'Ok' }, null);
  check('Ok result is done', ok.aiDone === true && ok.ai === 'Ok' && ok.failed === false);
  check('show after AI Ok', show(null, { ai: ok.ai, aiDone: ok.aiDone }) === true);
  const timedOut = reviewAiResultSettlement({ timeout: true }, null);
  const unavailable = reviewAiResultSettlement(null, null);
  const parseFailed = reviewAiResultSettlement({ parseError: 'bad json' }, null);
  check('timeout is done and does not block', timedOut.aiDone === true && timedOut.ai == null && timedOut.failed === true);
  check('missing result is done and does not block', unavailable.aiDone === true && unavailable.failed === true);
  check('parse error is done and does not block', parseFailed.aiDone === true && parseFailed.failed === true);
  check('show after AI failure', show(null, { ai: timedOut.ai, aiDone: timedOut.aiDone }) === true);
  const caution = reviewAiResultSettlement({ verdict: 'Caution' }, null);
  const reject = reviewAiResultSettlement({ verdict: 'Reject' }, null);
  check('no show after AI Caution', show(null, { ai: caution.ai, aiDone: caution.aiDone }) === false);
  check('no show after AI Reject', show(null, { ai: reject.ai, aiDone: reject.aiDone }) === false);
  check('failed retry keeps an earlier Caution', reviewAiResultSettlement({ timeout: true }, 'Caution').ai === 'Caution');
  const noModel = reviewAiAvailabilitySettlement({ available: false, status: 'unavailable' });
  const disabled = reviewAiAvailabilitySettlement({ available: false, status: 'downloadable' });
  const downloading = reviewAiAvailabilitySettlement({ available: false, status: 'downloading' });
  check('on-device AI unavailable is done', noModel.aiDone === true && noModel.ai == null);
  check('AI disabled is done', disabled.aiDone === true && disabled.ai == null);
  check('show when on-device AI is not available', show(null, { ai: noModel.ai, aiDone: noModel.aiDone }) === true);
  check('a download still in progress is not done', downloading.aiDone === false);
  check('no show while the model is downloading', show(null, { ai: null, aiDone: downloading.aiDone }) === false);
}

console.log('warning removal leaves the per-tab showing alone');
{
  const session = {
    shownThisTab: true,
    gsi_review_dismiss_count: 1,
    gsi_review_snoozed_at: now - 2 * DAY,
  };
  const cautionAuth = reviewPromptWarningEffect(session, { auth: 'caution', ai: null, aiDone: true });
  check('auth warning keeps a consumed tab consumed', cautionAuth.shownThisTab === true && cautionAuth.removeRow === true);
  check('auth warning writes no storage', cautionAuth.storage === null);
  check('auth warning leaves the dismiss count', session.gsi_review_dismiss_count === 1);
  check('auth warning leaves the snooze', session.gsi_review_snoozed_at === now - 2 * DAY);
  const aiCaution = reviewPromptWarningEffect(session, { auth: 'trusted', ai: 'Caution', aiDone: true });
  check('AI Caution keeps a consumed tab consumed', aiCaution.shownThisTab === true && aiCaution.storage === null);
  check('AI Reject keeps a consumed tab consumed',
    reviewPromptWarningEffect(session, { auth: 'trusted', ai: 'Reject', aiDone: true }).shownThisTab === true);
  check('dangerous verdict keeps a consumed tab consumed',
    reviewPromptWarningEffect(session, { auth: 'dangerous', ai: null, aiDone: true }).shownThisTab === true);
  const unseen = reviewPromptWarningEffect({ shownThisTab: false }, { auth: 'caution', ai: 'Caution', aiDone: true });
  check('a warning before any showing leaves the tab unused', unseen.shownThisTab === false && unseen.removeRow === true && unseen.storage === null);
  check('a settled Trusted result leaves a real showing in place',
    reviewPromptWarningEffect({ shownThisTab: true }, { auth: 'trusted', ai: 'Ok', aiDone: true }).shownThisTab === true);
  check('next Trusted email stays hidden after a seen prompt', shouldShowReviewPrompt(
    eligible({ shownThisTab: cautionAuth.shownThisTab }),
    now,
    { auth: 'trusted', ai: 'Ok', aiDone: true }
  ) === false);
  check('next Trusted email can show if this tab never showed the prompt', shouldShowReviewPrompt(
    eligible({ shownThisTab: unseen.shownThisTab }),
    now,
    { auth: 'trusted', ai: 'Ok', aiDone: true }
  ) === true);
}

console.log('shipped copy');
{
  const content = fs.readFileSync(contentPath, 'utf8');
  const css = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
  const summary = 'Spot phishing in Gmail. See who really sent each email: verified logo, domain, and a Trusted, Use Caution or Not Trusted verdict.';
  check('old nag class removed from content script', !content.includes('gsi-review-nag'));
  check('old nag class removed from css', !css.includes('gsi-review-nag'));
  check('store reviews url', content.includes('https://chromewebstore.google.com/detail/aogdnanhellgfimhgebopmcpaagoeckk/reviews'));
  check('support url', content.includes('https://lankeami.github.io/gmail-sender-info/support.html'));
  check('new-tab links set rel noopener', (content.match(/rel = 'noopener'/g) || []).length >= 2);
  check('Rate it and Not now are buttons', content.includes("rate.type = 'button'") && content.includes("later.type = 'button'"));
  check('prompt copy', content.includes("Checked ' + count.toLocaleString() + ' emails for you."));
  check('prompt follow-up sentence', content.includes("If it's helped, a quick rating helps other people find it."));
  check('old long lead is gone', !content.includes('Gmail Sender Info has checked '));
  check('sync uses the warning effect', content.includes('reviewPromptWarningEffect('));
  check('DELAYED email marks bannerState.delayed and notes a warning',
    /bannerState\.delayed = true;\s*noteReviewWarning\(\);/.test(content));
  check('every review verdict object carries delayed', (content.match(/delayed: !!bannerState\.delayed/g) || []).length >= 1
    && !/\{ auth: bannerState\.authVerdict, ai: bannerState\.aiVerdict, aiDone: bannerState\.aiDone \}/.test(content));
  // People-row warnings (bannerState.peopleWarning -> noteReviewWarning) are
  // checked by behavior in tests/review-prompt-flow.js ("row blocks the
  // review prompt", "row sets gsi_warned_at", "clean thread does not set
  // gsi_warned_at"), not by matching source text.
  check('AI result uses settlement', content.includes('reviewAiResultSettlement('));
  check('unavailable AI uses settlement', content.includes('reviewAiAvailabilitySettlement('));
  check('one review debug line', (content.match(/console\.debug\('\[GSI review\] '/g) || []).length === 1);
  check('manifest description is the approved summary', manifest.description === summary);
  check('manifest description is 129 characters', manifest.description.length === 129);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
