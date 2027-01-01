/**
 * Tests for extractProfileImageUrl() — Gmail profile image extraction.
 * Covers three bugs from issue #52:
 *   1. Strategy 1 requires img.ajn class — should work with any class
 *   2. Strategy 2 only searches inside .gE/.gs/.adn — avatar can be a sibling
 *   3. Strategy 2 requires googleusercontent.com/a — too strict
 *
 * Run: node tests/profile-image-extraction.js
 */

const fs = require('fs');
const path = require('path');

// --- Extract function from source (same pattern as parse-auth-results.js) ---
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

// --- CSS.escape polyfill (browser API, not in Node) ---
global.CSS = {
  escape(value) {
    return String(value).replace(/([^\w-])/g, '\\$1');
  },
};

// --- Minimal DOM mock ---
// Just enough to exercise extractProfileImageUrl's querySelector/closest/querySelectorAll calls.

function cssUnescape(s) {
  return s.replace(/\\(.)/g, '$1');
}

class El {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this._attrs = attrs;
    this.className = attrs.class || '';
    this.src = attrs.src || '';
    this._children = [];
    this.parentElement = null;
  }

  append(...children) {
    for (const c of children) {
      c.parentElement = this;
      this._children.push(c);
    }
    return this;
  }

  getAttribute(name) {
    return this._attrs[name] ?? null;
  }

  /** Minimal compound-selector matching: tag.class[attr="val"] */
  _matches(sel) {
    let remaining = sel.trim();

    const tagMatch = remaining.match(/^([a-zA-Z][a-zA-Z0-9]*)/);
    if (tagMatch) {
      if (this.tagName !== tagMatch[1].toUpperCase()) return false;
      remaining = remaining.slice(tagMatch[1].length);
    }

    while (remaining.startsWith('.')) {
      const classMatch = remaining.match(/^\.([a-zA-Z0-9_-]+)/);
      if (classMatch) {
        const classes = (this.className || '').split(/\s+/).filter(Boolean);
        if (!classes.includes(classMatch[1])) return false;
        remaining = remaining.slice(classMatch[0].length);
      } else break;
    }

    while (remaining.startsWith('[')) {
      const attrMatch = remaining.match(/^\[([a-zA-Z0-9_:-]+)(?:="((?:[^"\\]|\\.)*)")?\]/);
      if (attrMatch) {
        const attrName = attrMatch[1];
        const attrVal = attrMatch[2];
        if (attrVal !== undefined) {
          if (this._attrs[attrName] !== cssUnescape(attrVal)) return false;
        } else {
          if (!(attrName in this._attrs)) return false;
        }
        remaining = remaining.slice(attrMatch[0].length);
      } else break;
    }

    return remaining.length === 0;
  }

  /** Selector list ("a, b"): matches when any compound selector does. */
  _matchesList(sel) {
    return sel.split(',').some(s => this._matches(s));
  }

  querySelector(sel) {
    for (const child of this._children) {
      if (child._matchesList(sel)) return child;
      const found = child.querySelector(sel);
      if (found) return found;
    }
    return null;
  }

  querySelectorAll(sel) {
    const results = [];
    for (const child of this._children) {
      if (child._matchesList(sel)) results.push(child);
      results.push(...child.querySelectorAll(sel));
    }
    return results;
  }

  closest(sel) {
    const selectors = sel.split(',').map(s => s.trim());
    let el = this;
    while (el) {
      if (selectors.some(s => el._matches(s))) return el;
      el = el.parentElement;
    }
    return null;
  }
}

// --- Test runner ---
let passed = 0;
let failed = 0;

function assert(name, actual, expected) {
  const pass = actual === expected || (actual == null && expected == null);
  if (pass) {
    console.log(`  PASS: ${name}`);
    passed++;
  } else {
    console.log(`  FAIL: ${name}`);
    console.log(`    expected: ${JSON.stringify(expected)}`);
    console.log(`    actual:   ${JSON.stringify(actual)}`);
    failed++;
  }
}

// --- Extract functions under test ---
const srcFile = path.join(__dirname, '..', 'src', 'content.js');
const isGoogleAvatarUrl = eval(
  '(' + extractFunction(srcFile, 'isGoogleAvatarUrl') + ')'
);
const isGoogleDefaultAvatarUrl = eval(
  '(' + extractFunction(srcFile, 'isGoogleDefaultAvatarUrl') + ')'
);
const isGmailInlineAvatarUrl = eval(
  '(' + extractFunction(srcFile, 'isGmailInlineAvatarUrl') + ')'
);
// extractProfileImageUrl finds the sender via these helpers (issue #81).
// The full dependency set of getBannerSenderEl is loaded, so a fixture whose
// account matches a sender exercises the sent-by-you skip instead of throwing.
const expandedMessageChecks = { results: new Map() };
const MESSAGE_CONTAINER_SEL = (fs.readFileSync(srcFile, 'utf8').match(/const MESSAGE_CONTAINER_SEL = '([^']+)';/) || [])[1];
if (!MESSAGE_CONTAINER_SEL) throw new Error('MESSAGE_CONTAINER_SEL not found in src/content.js');
const normEmail = eval('(' + extractFunction(srcFile, 'normEmail') + ')');
const senderAddr = eval('(' + extractFunction(srcFile, 'senderAddr') + ')');
const rawHeaderBlockOf = eval('(' + extractFunction(srcFile, 'rawHeaderBlockOf') + ')');
const isSentByMeHeaders = eval('(' + extractFunction(srcFile, 'isSentByMeHeaders') + ')');
const messageIdHex = eval('(' + extractFunction(srcFile, 'messageIdHex') + ')');
const messageKey = eval('(' + extractFunction(srcFile, 'messageKey') + ')');
const confirmedSentByMe = eval('(' + extractFunction(srcFile, 'confirmedSentByMe') + ')');
const getAccountEmail = eval('(' + extractFunction(srcFile, 'getAccountEmail') + ')');
const findSenderEl = eval('(' + extractFunction(srcFile, 'findSenderEl') + ')');
const getBannerSenderEl = eval('(' + extractFunction(srcFile, 'getBannerSenderEl') + ')');
const resolveSenderEl = eval('(' + extractFunction(srcFile, 'resolveSenderEl') + ')');
const extractProfileImageUrl = eval(
  '(' + extractFunction(srcFile, 'extractProfileImageUrl') + ')'
);

// =========================================================================
// Bug #1: Strategy 1 should not require .ajn class on the <img>
// Gmail rotates CSS class names; only data-hovercard-id is stable.
// =========================================================================
console.log('\n--- Bug 1: Strategy 1 without .ajn class ---');
{
  const email = 'alice@example.com';
  const photoUrl = 'https://lh3.googleusercontent.com/a/photo123';

  const avatarImg = new El('img', {
    class: 'xyz',
    'data-hovercard-id': email,
    'data-name': 'Alice',
    src: photoUrl,
  });
  const doc = new El('div');
  doc.append(avatarImg);
  global.document = doc;

  const result = extractProfileImageUrl(email);
  assert('finds img by data-hovercard-id regardless of class', result.url, photoUrl);
  assert('match source is hovercard-src', result.debug.matchSource, 'hovercard-src');
  delete global.document;
}

// =========================================================================
// Bug #2: Strategy 2 — avatar is a sibling of .gE (in a .go container),
// not a child. Need to traverse up to the common parent before searching.
// =========================================================================
console.log('\n--- Bug 2: Avatar in sibling container of .gE ---');
{
  const email = 'bob@example.com';
  const photoUrl = 'https://lh3.googleusercontent.com/a/bob-photo';

  const senderSpan = new El('span', { class: 'gD', email });
  const gE = new El('div', { class: 'gE' });
  gE.append(senderSpan);

  const avatarImg = new El('img', { src: photoUrl });
  const goContainer = new El('div', { class: 'go' });
  goContainer.append(avatarImg);

  const parent = new El('div', { class: 'nH' });
  parent.append(gE, goContainer);

  const doc = new El('div');
  doc.append(parent);
  global.document = doc;

  const result = extractProfileImageUrl(email);
  assert('finds avatar in sibling .go container', result.url, photoUrl);
  delete global.document;
}

// =========================================================================
// Bug #3: Strategy 2 URL check requires /a path — should accept any
// googleusercontent.com path (e.g. /ogw/, /ci/).
// =========================================================================
console.log('\n--- Bug 3: googleusercontent URL without /a/ path ---');
{
  const email = 'carol@example.com';
  const photoUrl = 'https://lh3.googleusercontent.com/ogw/carol-photo';

  const senderSpan = new El('span', { class: 'gD', email });
  const avatarImg = new El('img', { src: photoUrl });
  const container = new El('div', { class: 'gE' });
  container.append(senderSpan, avatarImg);

  const doc = new El('div');
  doc.append(container);
  global.document = doc;

  const result = extractProfileImageUrl(email);
  assert('finds img with non-/a/ googleusercontent URL', result.url, photoUrl);
  delete global.document;
}

// =========================================================================
// Regression: Strategy 1 still works with .ajn class
// =========================================================================
console.log('\n--- Regression: Strategy 1 with .ajn class ---');
{
  const email = 'dave@example.com';
  const photoUrl = 'https://lh3.googleusercontent.com/a/dave-photo';

  const avatarImg = new El('img', {
    class: 'ajn',
    'data-hovercard-id': email,
    'data-name': 'Dave',
    src: photoUrl,
  });
  const doc = new El('div');
  doc.append(avatarImg);
  global.document = doc;

  const result = extractProfileImageUrl(email);
  assert('still works with .ajn class', result.url, photoUrl);
  assert('match source is hovercard-src', result.debug.matchSource, 'hovercard-src');
  delete global.document;
}

// =========================================================================
// Regression: default-user placeholder is still rejected
// =========================================================================
console.log('\n--- Regression: Rejects default-user placeholder ---');
{
  const email = 'eve@example.com';

  const avatarImg = new El('img', {
    class: 'ajn',
    'data-hovercard-id': email,
    src: 'https://lh3.googleusercontent.com/a/default-user=s40',
  });
  const doc = new El('div');
  doc.append(avatarImg);
  global.document = doc;

  const result = extractProfileImageUrl(email);
  assert('rejects default-user URL', result.url, null);
  assert('returns default-user URL as placeholderUrl', result.placeholderUrl,
    'https://lh3.googleusercontent.com/a/default-user=s40');
  delete global.document;
}

// =========================================================================
// Placeholder: a real photo has no placeholderUrl; non-Google src is ignored
// =========================================================================
console.log('\n--- Placeholder avatar URL ---');
{
  const email = 'frank@example.com';
  const doc = new El('div');
  doc.append(new El('img', { 'data-hovercard-id': email, src: 'https://lh3.googleusercontent.com/a/photo9' }));
  global.document = doc;
  const r = extractProfileImageUrl(email);
  assert('real photo: url set', r.url, 'https://lh3.googleusercontent.com/a/photo9');
  assert('real photo: no placeholderUrl', r.placeholderUrl, null);
  delete global.document;
}
{
  const email = 'gina@example.com';
  const doc = new El('div');
  doc.append(new El('img', { 'data-hovercard-id': email, src: 'https://evil.com/a/default-user=s40' }));
  global.document = doc;
  const r = extractProfileImageUrl(email);
  assert('non-Google default-user src: no placeholderUrl', r.placeholderUrl, null);
  delete global.document;
}
{
  assert('isGoogleDefaultAvatarUrl accepts lh3 default-user', isGoogleDefaultAvatarUrl('https://lh3.googleusercontent.com/a/default-user=s80-p'), true);
  assert('isGoogleDefaultAvatarUrl accepts lh3.google.com', isGoogleDefaultAvatarUrl('https://lh3.google.com/a/default-user=s40'), true);
  assert('isGoogleDefaultAvatarUrl rejects real photo', isGoogleDefaultAvatarUrl('https://lh3.googleusercontent.com/a/photo'), false);
  assert('isGoogleDefaultAvatarUrl rejects http', isGoogleDefaultAvatarUrl('http://lh3.googleusercontent.com/a/default-user=s40'), false);
  assert('isGoogleDefaultAvatarUrl rejects other host', isGoogleDefaultAvatarUrl('https://evil.googleusercontent.com/a/default-user'), false);
  assert('isGoogleDefaultAvatarUrl rejects malformed', isGoogleDefaultAvatarUrl('nope'), false);
  // Gmail's mask avatar (rendered as //ssl.gstatic.com/..., resolved to https by img.src).
  const MASK = 'https://ssl.gstatic.com/ui/v1/icons/mail/profile_mask2.png';
  assert('isGoogleDefaultAvatarUrl accepts gstatic profile_mask2', isGoogleDefaultAvatarUrl(MASK), true);
  assert('isGoogleDefaultAvatarUrl rejects http gstatic mask', isGoogleDefaultAvatarUrl(MASK.replace('https:', 'http:')), false);
  assert('isGoogleDefaultAvatarUrl rejects other gstatic host', isGoogleDefaultAvatarUrl('https://evil.gstatic.com/ui/v1/icons/mail/profile_mask2.png'), false);
  assert('isGoogleDefaultAvatarUrl rejects lookalike host', isGoogleDefaultAvatarUrl('https://ssl.gstatic.com.evil.com/ui/v1/icons/mail/profile_mask2.png'), false);
  assert('isGoogleDefaultAvatarUrl rejects other gstatic path', isGoogleDefaultAvatarUrl('https://ssl.gstatic.com/ui/v1/icons/mail/other.png'), false);
  assert('isGoogleDefaultAvatarUrl rejects mask with query', isGoogleDefaultAvatarUrl(MASK + '?x=1'), false);
  // Gmail renders this 2x mask on the avatar of a sender with no photo (live DOM, 2026-12-31).
  assert('isGoogleDefaultAvatarUrl accepts gstatic profile_mask_2x', isGoogleDefaultAvatarUrl('https://ssl.gstatic.com/ui/v1/icons/mail/profile_mask_2x.png'), true);
  assert('isGoogleDefaultAvatarUrl rejects profile_mask_3x', isGoogleDefaultAvatarUrl('https://ssl.gstatic.com/ui/v1/icons/mail/profile_mask_3x.png'), false);
}

// =========================================================================
// Gmail BIMI avatar: inline data: PNG on the sender's avatar <img> (live DOM:
// <img id="undefined_bimi" class="ajn ajo afo" data-hovercard-id=... src="data:image/png;base64,...">)
// =========================================================================
console.log('\n--- BIMI inline avatar ---');
{
  const BIMI = 'data:image/png;base64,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';
  assert('isGmailInlineAvatarUrl accepts BIMI png data URL', isGmailInlineAvatarUrl(BIMI), true);
  assert('isGmailInlineAvatarUrl accepts jpeg data URL', isGmailInlineAvatarUrl('data:image/jpeg;base64,/9j/4AAQ'), true);
  assert('isGmailInlineAvatarUrl rejects svg data URL', isGmailInlineAvatarUrl('data:image/svg+xml;base64,PHN2Zz4='), false);
  assert('isGmailInlineAvatarUrl rejects non-base64 data URL', isGmailInlineAvatarUrl('data:image/png,abc'), false);
  assert('isGmailInlineAvatarUrl rejects text data URL', isGmailInlineAvatarUrl('data:text/html;base64,PGI+'), false);
  assert('isGmailInlineAvatarUrl rejects junk after base64', isGmailInlineAvatarUrl('data:image/png;base64,abc"onerror=x'), false);
  assert('isGmailInlineAvatarUrl rejects empty payload', isGmailInlineAvatarUrl('data:image/png;base64,'), false);
  assert('isGmailInlineAvatarUrl rejects https', isGmailInlineAvatarUrl('https://lh3.googleusercontent.com/a/x'), false);
  assert('isGmailInlineAvatarUrl rejects null', isGmailInlineAvatarUrl(null), false);

  // Strategy 1: BIMI on the hovercard <img> is the sender's photo.
  {
    const email = 'atu@cloudflare.com';
    const doc = new El('div');
    doc.append(new El('img', { id: 'undefined_bimi', class: 'ajn ajo afo', 'data-hovercard-id': email, src: BIMI }));
    global.document = doc;
    const r = extractProfileImageUrl(email);
    assert('BIMI hovercard img: returned as photo url', r.url, BIMI);
    assert('BIMI hovercard img: no placeholderUrl', r.placeholderUrl, null);
    delete global.document;
  }
  // A data: image inside the message body is never the sender's avatar.
  {
    const email = 'atu@cloudflare.com';
    const doc = new El('div');
    const body = new El('div', { class: 'a3s' });
    body.append(new El('img', { 'data-hovercard-id': email, src: BIMI }));
    doc.append(body);
    global.document = doc;
    const r = extractProfileImageUrl(email);
    assert('data: img inside body: not used as photo', r.url, null);
    delete global.document;
  }
  // Strategy 1 hovercard img with the 2x mask: placeholder, not photo.
  {
    const email = 'angelina@onetrust.com';
    const M2 = 'https://ssl.gstatic.com/ui/v1/icons/mail/profile_mask_2x.png';
    const doc = new El('div');
    doc.append(new El('img', { class: 'ajn ajo', 'data-hovercard-id': email, src: M2 }));
    global.document = doc;
    const r = extractProfileImageUrl(email);
    assert('2x mask hovercard img: no photo url', r.url, null);
    assert('2x mask hovercard img: placeholderUrl', r.placeholderUrl, M2);
    delete global.document;
  }
}
{
  const email = 'mask@example.com';
  const MASK = 'https://ssl.gstatic.com/ui/v1/icons/mail/profile_mask2.png';
  const doc = new El('div');
  doc.append(new El('img', { 'data-hovercard-id': email, src: MASK }));
  global.document = doc;
  const r = extractProfileImageUrl(email);
  assert('gstatic mask src: no photo url', r.url, null);
  assert('gstatic mask src: returned as placeholderUrl', r.placeholderUrl, MASK);
  delete global.document;
}

// =========================================================================
// Regression: null / empty email returns null without error
// =========================================================================
console.log('\n--- Regression: null email ---');
{
  const doc = new El('div');
  global.document = doc;
  const result = extractProfileImageUrl(null);
  assert('null email returns null url', result.url, null);
  delete global.document;
}

// =========================================================================
// Security: isGoogleAvatarUrl rejects non-avatar URLs
// =========================================================================
console.log('\n--- Security: isGoogleAvatarUrl validation ---');
{
  assert('accepts /a/ path', isGoogleAvatarUrl('https://lh3.googleusercontent.com/a/photo'), true);
  assert('accepts /a-/ path', isGoogleAvatarUrl('https://lh3.googleusercontent.com/a-/ALV-photo'), true);
  assert('accepts /cm/ path', isGoogleAvatarUrl('https://lh3.googleusercontent.com/cm/AGP-photo'), true);
  assert('accepts /ogw/ path', isGoogleAvatarUrl('https://lh3.googleusercontent.com/ogw/AF2b-photo'), true);
  assert('accepts lh3.google.com host', isGoogleAvatarUrl('https://lh3.google.com/a-/ALV-photo'), true);
  assert('accepts lh5.google.com host', isGoogleAvatarUrl('https://lh5.google.com/a/photo'), true);
  assert('rejects /ci/ path (inline content)', isGoogleAvatarUrl('https://ci3.googleusercontent.com/meips/img'), false);
  assert('rejects non-lh hostname', isGoogleAvatarUrl('https://evil.googleusercontent.com/a/photo'), false);
  assert('rejects non-google host', isGoogleAvatarUrl('https://evil.com/a/lh3.googleusercontent.com'), false);
  assert('rejects default-user', isGoogleAvatarUrl('https://lh3.googleusercontent.com/a/default-user=s40'), false);
  assert('rejects empty string', isGoogleAvatarUrl(''), false);
  assert('rejects malformed URL', isGoogleAvatarUrl('not-a-url'), false);
}

// =========================================================================
// Security: Strategy 2 skips images inside message body (.a3s, .ii)
// =========================================================================
console.log('\n--- Security: Skips body-embedded images ---');
{
  const email = 'mallory@evil.com';
  const fakeAvatar = 'https://lh3.googleusercontent.com/a/fake-trusted-photo';

  const senderSpan = new El('span', { class: 'gD', email });
  const bodyImg = new El('img', { src: fakeAvatar });
  const messageBody = new El('div', { class: 'a3s' });
  messageBody.append(bodyImg);
  const container = new El('div', { class: 'gE' });
  container.append(senderSpan, messageBody);

  const doc = new El('div');
  doc.append(container);
  global.document = doc;

  const result = extractProfileImageUrl(email);
  assert('rejects avatar-like img inside .a3s message body', result.url, null);
  delete global.document;
}

// =========================================================================
// Security: Strategy 2 accepts avatar outside message body
// =========================================================================
console.log('\n--- Security: Accepts avatar outside message body ---');
{
  const email = 'frank@example.com';
  const realAvatar = 'https://lh3.googleusercontent.com/cm/real-photo';

  const senderSpan = new El('span', { class: 'gD', email });
  const headerImg = new El('img', { src: realAvatar });
  const bodyImg = new El('img', { src: 'https://lh3.googleusercontent.com/a/fake' });
  const messageBody = new El('div', { class: 'a3s' });
  messageBody.append(bodyImg);
  const container = new El('div', { class: 'gE' });
  container.append(senderSpan, headerImg, messageBody);

  const doc = new El('div');
  doc.append(container);
  global.document = doc;

  const result = extractProfileImageUrl(email);
  assert('picks header avatar, skips body img', result.url, realAvatar);
  delete global.document;
}

// =========================================================================
// Bug: Strategy 2 must not pick up another person's hovercard avatar
// (e.g. the reply-box shows the current user's photo, not the sender's)
// =========================================================================
console.log('\n--- Bug: Skips other person\'s hovercard avatar ---');
{
  const senderEmail = 'scott@bollandbranch.com';
  const userAvatar = 'https://lh3.googleusercontent.com/a/jay-photo';

  const senderSpan = new El('span', { class: 'gD', email: senderEmail });
  const gE = new El('div', { class: 'gE' });
  gE.append(senderSpan);

  // Reply-box avatar for a different user
  const replyImg = new El('img', {
    src: userAvatar,
    'data-hovercard-id': 'jay@bollandbranch.com',
  });
  const replyBox = new El('div', { class: 'cf wS' });
  replyBox.append(replyImg);

  const parent = new El('div', { class: 'nH' });
  parent.append(gE, replyBox);

  const doc = new El('div');
  doc.append(parent);
  global.document = doc;

  const result = extractProfileImageUrl(senderEmail);
  assert('rejects avatar belonging to a different user', result.url, null);
  delete global.document;
}

// Same scenario but with the sender's own hovercard img present too
console.log('\n--- Bug: Picks sender avatar, skips other person\'s ---');
{
  const senderEmail = 'scott@bollandbranch.com';
  const senderAvatar = 'https://lh3.googleusercontent.com/cm/scott-photo';
  const userAvatar = 'https://lh3.googleusercontent.com/a/jay-photo';

  const senderSpan = new El('span', { class: 'gD', email: senderEmail });
  const gE = new El('div', { class: 'gE' });
  gE.append(senderSpan);

  // Reply-box avatar for a different user (appears first in DOM order)
  const replyImg = new El('img', {
    src: userAvatar,
    'data-hovercard-id': 'jay@bollandbranch.com',
  });
  const replyBox = new El('div', { class: 'cf wS' });
  replyBox.append(replyImg);

  // Sender's avatar (no hovercard id, just a googleusercontent img)
  const senderImg = new El('img', { src: senderAvatar });
  const goContainer = new El('div', { class: 'go' });
  goContainer.append(senderImg);

  const parent = new El('div', { class: 'nH' });
  parent.append(gE, replyBox, goContainer);

  const doc = new El('div');
  doc.append(parent);
  global.document = doc;

  const result = extractProfileImageUrl(senderEmail);
  assert('picks sender avatar, skips other user', result.url, senderAvatar);
  delete global.document;
}

// --- Summary ---
// =========================================================================
// Issue #81 review: the avatar comes from the same message as the verdict
// (resolveSenderEl). An envelope that matches no sender gets no photo, never
// another sender's avatar.
// =========================================================================
console.log('\n--- Envelope with no matching sender: no photo from another sender ---');
{
  const bobPhoto = 'https://lh3.googleusercontent.com/a/bob-photo';
  const bobSpan = new El('span', { class: 'gD', email: 'bob@example.com' });
  const gE = new El('div', { class: 'gE' });
  gE.append(bobSpan);
  const avatar = new El('img', { class: 'ajn', src: bobPhoto });
  const msg = new El('div', { class: 'adn', 'data-legacy-message-id': '18c0000000000001' });
  msg.append(gE, avatar);
  const doc = new El('div');
  doc.append(msg);
  global.document = doc;
  const result = extractProfileImageUrl('alice@example.com');
  assert('no photo when the envelope matches no .gD[email]', result.url, null);
  delete global.document;
}
{
  // Your own confirmed reply is the latest message: its avatar is not used
  // for the external sender, the account fixture does not throw, and the
  // sent-by-you skip in getBannerSenderEl depends on the header confirmation.
  const alicePhoto = 'https://lh3.googleusercontent.com/a/alice-photo';
  const mePhoto = 'https://lh3.googleusercontent.com/a/me-photo';
  const mk = (id, email, src) => {
    const span = new El('span', { class: 'gD', email });
    const gE = new El('div', { class: 'gE' });
    gE.append(span);
    const m = new El('div', { class: 'adn', 'data-legacy-message-id': id });
    m.append(gE, new El('img', { class: 'ajn', src }));
    return m;
  };
  const doc = new El('div');
  doc.title = 'Subj - me@mycorp.example - Gmail';
  doc.append(mk('18c0000000000001', 'alice@example.com', alicePhoto), mk('18c0000000000002', 'me@mycorp.example', mePhoto));
  global.document = doc;
  expandedMessageChecks.results.set('18c0000000000002', { headers: 'From: Me <me@mycorp.example>\r\nTo: alice@example.com\r\n' });
  let result = null;
  let error = null;
  try { result = extractProfileImageUrl('alice@example.com'); } catch (e) { error = e; }
  assert('account fixture matching a sender does not throw', error && String(error), null);
  assert('external sender gets their own avatar', result && result.url, alicePhoto);
  // Contrast (#81 review): the avatar lookup above resolves Alice either way
  // (resolveSenderEl falls through to findSenderEl), so check the skip itself.
  // Confirmed own reply: the banner describes Alice. Without the header
  // confirmation the latest message (yours) is described.
  const bannerWith = getBannerSenderEl();
  assert('confirmed own reply is skipped: banner sender is the external sender',
    bannerWith && bannerWith.getAttribute('email'), 'alice@example.com');
  expandedMessageChecks.results.clear();
  const bannerWithout = getBannerSenderEl();
  assert('unconfirmed own reply is not skipped: banner sender is your own message',
    bannerWithout && bannerWithout.getAttribute('email'), 'me@mycorp.example');
  delete global.document;
}

console.log('\n--- Sender inside a legacy-only message container ---');
{
  // The container carries only data-legacy-message-id and none of the
  // .gE/.gs/.adn classes: the photo is found through MESSAGE_CONTAINER_SEL,
  // the same container getMessageId and extractEmailData use.
  const email = 'dana@example.com';
  const photoUrl = 'https://lh3.googleusercontent.com/a/dana-photo';
  const msg = new El('div', { 'data-legacy-message-id': '18c0000000000005' });
  msg.append(new El('span', { class: 'gD', email }), new El('img', { src: photoUrl }));
  const doc = new El('div');
  doc.append(msg);
  global.document = doc;
  const result = extractProfileImageUrl(email);
  assert('legacy-only container: sender photo found', result.url, photoUrl);
  delete global.document;
}

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
