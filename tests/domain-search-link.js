/**
 * Tests the Gmail search links on the sender strip. A root domain uses
 * from:*domain so subdomain senders are matched; a subdomain keeps the exact
 * from:@domain search. Extracts gmailFromSearchHref() from src/content.js and
 * also checks every call site passes the root/subdomain flag as intended.
 * Run: node tests/domain-search-link.js
 */

const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error(`Unbalanced braces extracting ${name}`);
}

// eval is safe here: input is this repo's own committed source.
const gmailFromSearchHref = eval('(' + extractFunction(src, 'gmailFromSearchHref') + ')');
const gmailSenderSearchHref = eval('(' + extractFunction(src, 'gmailSenderSearchHref') + ')');

// Minimal DOM stub for createProfileLink().
function makeEl(tag) {
  const el = { tagName: tag, children: [], classes: new Set(), removed: false,
    classList: { add(c) { el.classes.add(c); } },
    appendChild(c) { el.children.push(c); c.parent = el; },
    remove() { el.removed = true; },
    attrs: {},
    setAttribute(k, v) { el.attrs[k] = String(v); },
    replaceWith(n) { el.replacedWith = n; } };
  return el;
}
const document = { createElement: makeEl };
// createProfileLink's onerror swaps in createSenderSearchFallback(email). Use
// the real helper when present; otherwise a marker stub so the wiring is still
// observable (the helper's own shape is asserted separately).
let createSenderSearchFallback;
try {
  createSenderSearchFallback = eval('(' + extractFunction(src, 'createSenderSearchFallback') + ')');
} catch (_) {
  createSenderSearchFallback = (email) => ({ stubFallbackFor: email });
}
const createProfileLink = eval('(' + extractFunction(src, 'createProfileLink') + ')');

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  PASS: ${name}`); }
  else { failed++; console.log(`  FAIL: ${name}`); }
}

const base = 'https://mail.google.com/mail/u/0/#search/';
check('root domain uses from:*domain',
  gmailFromSearchHref('example.com', true) === base + 'from%3A*example.com');
check('subdomain keeps exact from:@domain',
  gmailFromSearchHref('mail.example.com', false) === base + 'from%3A%40mail.example.com');
check('domain is URI-encoded',
  gmailFromSearchHref('a b.com', true) === base + 'from%3A*a%20b.com');

check('sender search uses the exact address',
  gmailSenderSearchHref('jane@mail.example.com') === base + 'from%3Ajane%40mail.example.com');

const link = createProfileLink('https://img/x.png', 'Jane', 'jane@example.com');
const img = link.children[0];
check('profile image is wrapped in a link', link.tagName === 'a' && img && img.tagName === 'img');
check('profile link searches that sender', link.href === base + 'from%3Ajane%40example.com' && link.target === '_top');
check('img keeps gsi-profile-img class, link has gsi-profile-link',
  img.classes.has('gsi-profile-img') && link.classes.has('gsi-profile-link'));
check('img src/alt/size set', img.src === 'https://img/x.png' && img.alt === 'Jane' && img.width === 20 && img.height === 20);
img.onerror();
check('failed image swaps the link for the sender-search fallback',
  link.removed === false && !!link.replacedWith && link.replacedWith !== link);
check('fallback swapped in on error is for the same sender',
  link.replacedWith && (link.replacedWith.stubFallbackFor === 'jane@example.com' ||
    link.replacedWith.href === base + 'from%3Ajane%40example.com'));

// --- Source-level wiring ---
check('createProfileLink onerror replaces the link with the fallback',
  src.includes('img.onerror = () => link.replaceWith(createSenderSearchFallback(email));'));
check('createProfileLink onerror no longer just removes the link',
  !src.includes('img.onerror = () => link.remove();'));

let tryAddSrc = '';
try { tryAddSrc = extractFunction(src, 'tryAddProfileImage'); } catch (_) { /* reported below */ }
check('banner path inserts the fallback for the envelope sender when no photo resolves',
  tryAddSrc.includes('createSenderSearchFallback(envelopeEmail, result.placeholderUrl)'));
check('banner path only inserts the fallback when no profile link exists yet',
  tryAddSrc.includes("stripRow.querySelector('.gsi-profile-link')"));
const bannerFallbackIdx = tryAddSrc.indexOf('createSenderSearchFallback(envelopeEmail, result.placeholderUrl)');
check('banner fallback is inserted before the first .gsi-strip-divider',
  bannerFallbackIdx !== -1 &&
  /querySelector\('\.gsi-strip-divider'\)[\s\S]*insertBefore\(/.test(tryAddSrc.slice(bannerFallbackIdx)));
check('banner path still returns false while only the fallback is shown (retries continue)',
  bannerFallbackIdx !== -1 && /return false;/.test(tryAddSrc.slice(bannerFallbackIdx)));
check('retry guards still check .gsi-profile-img, not the fallback link',
  (src.match(/!stripRow\.querySelector\('\.gsi-profile-img'\)\) tryAddProfileImage\(\)/g) || []).length === 3);

const origStart = src.indexOf('const origProfileResult = extractProfileImageUrl(verifiedOrigSender);');
const origEnd = src.indexOf("const domainEl = stripRowEl.querySelector('.gsi-strip-domain');", origStart);
const origSeg = origStart !== -1 && origEnd !== -1 ? src.slice(origStart, origEnd) : '';
check('original-sender path found', origSeg.length > 0);
check('original-sender path inserts the fallback for the original sender when no photo resolves',
  origSeg.includes('createSenderSearchFallback(verifiedOrigSender, origProfileResult.placeholderUrl)'));
const origFallbackIdx = origSeg.indexOf('createSenderSearchFallback(verifiedOrigSender, origProfileResult.placeholderUrl)');
check('original-sender fallback replaces the old profile or goes before the first .gsi-strip-divider',
  origFallbackIdx !== -1 &&
  /oldProfile\.replaceWith\(/.test(origSeg) &&
  /querySelector\('\.gsi-strip-divider'\)[\s\S]*insertBefore\(/.test(origSeg));
check('original-sender path no longer leaves the strip without a search link',
  !origSeg.includes('oldProfile.remove()'));
check('original-sender fallback never uses the group/envelope address',
  !origSeg.includes('createSenderSearchFallback(envelopeEmail)'));

check('both profile image sites use createProfileLink',
  (src.match(/createProfileLink\(/g) || []).length === 3);
check('createSenderSearchFallback: definition + onerror + banner + original-sender',
  (src.match(/createSenderSearchFallback\(/g) || []).length === 4);
check('old profile lookup also finds the link wrapper',
  (src.match(/querySelector\('\.gsi-profile-link, \.gsi-profile-img'\)/g) || []).length === 2);

check('no hard-coded from: search URLs left outside the helpers',
  (src.match(/#search\/from/g) || []).length === 2);
check('strip domain link wildcards only when it is the root domain',
  src.includes('domainLink.href = gmailFromSearchHref(info.fullDomain, info.rootDomain === info.fullDomain);'));
check('restored domain link uses the same rule',
  src.includes('domainA.href = gmailFromSearchHref(origInfo.fullDomain, origInfo.rootDomain === origInfo.fullDomain);'));
check('root domain links always wildcard',
  (src.match(/gmailFromSearchHref\((info|origInfo)\.rootDomain, true\)/g) || []).length === 3);

// Fallback link shown when Gmail has no real profile photo for the sender.
// createSenderSearchFallback is loaded near the top (real helper, or a stub
// when it is missing from src).
const fallbackDefined = /function createSenderSearchFallback\(/.test(src);
check('createSenderSearchFallback exists', fallbackDefined);
if (fallbackDefined) {
  const fb = createSenderSearchFallback('jane@example.com');
  const hasImg = (el) => el.children.some((c) => c.tagName === 'img' || hasImg(c));
  check('fallback is a link', fb && fb.tagName === 'a');
  check('fallback has gsi-profile-link and gsi-profile-fallback classes',
    fb.classes.has('gsi-profile-link') && fb.classes.has('gsi-profile-fallback'));
  check('fallback searches that sender',
    fb.href === gmailSenderSearchHref('jane@example.com') && fb.target === '_top');
  check('fallback title names the sender', fb.title === 'Search mail from jane@example.com');
  check('fallback has a text/icon child',
    fb.children.length > 0 || (typeof fb.textContent === 'string' && fb.textContent.length > 0));
  const findImg = (el) => el.children.find((c) => c.tagName === 'img') || el.children.map(findImg).find(Boolean);
  const img = findImg(fb);
  check('fallback defaults to Gmail profile_mask_2x.png avatar', !!img && img.src === 'https://ssl.gstatic.com/ui/v1/icons/mail/profile_mask_2x.png');
  check('fallback avatar is not .gsi-profile-img', !!img && !img.classes.has('gsi-profile-img'));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
