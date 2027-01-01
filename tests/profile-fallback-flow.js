/**
 * Behavioral test for the sender-strip profile link (photo or sender-search
 * fallback). Runs the real tryAddProfileImage(), createProfileLink() and
 * createSenderSearchFallback() from src/content.js against a jsdom strip row:
 *   - no photo: the fallback is inserted once, before the first divider
 *   - a photo arriving later replaces it, leaving exactly one profile link
 *   - a photo that fails to load swaps the fallback back in
 *   - once the original-sender (Google Groups) path owns the profile slot,
 *     late envelope retries do not replace it with the group address's photo
 * Run: node tests/profile-fallback-flow.js
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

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

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`  FAIL ${name}`); }
}

const ENVELOPE = 'list@groups.example.com';
const ORIGINAL = 'jane@example.com';

function setup() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const { document } = dom.window;
  const banner = document.createElement('div');
  banner.id = 'gsi-banner';
  const stripRow = document.createElement('div');
  stripRow.className = 'gsi-strip-row';
  const domain = document.createElement('span');
  domain.className = 'gsi-strip-domain';
  const divider = document.createElement('span');
  divider.className = 'gsi-strip-divider';
  stripRow.append(domain, divider);
  banner.appendChild(stripRow);
  document.body.appendChild(banner);

  const photo = { url: null, placeholderUrl: null };
  const extractProfileImageUrl = () => ({ url: photo.url, placeholderUrl: photo.placeholderUrl, debug: { dataName: 'Sender' } });

  // eval is safe here: input is this repo's own committed source.
  const factory = new Function(
    'document', 'banner', 'stripRow', 'envelopeEmail', 'extractProfileImageUrl',
    [
      extractFunction(src, 'gmailSenderSearchHref'),
      extractFunction(src, 'createProfileLink'),
      extractFunction(src, 'createSenderSearchFallback'),
      extractFunction(src, 'tryAddProfileImage'),
      'return { tryAddProfileImage, createProfileLink, createSenderSearchFallback };',
    ].join('\n'),
  );
  const fns = factory(document, banner, stripRow, ENVELOPE, extractProfileImageUrl);
  return { document, stripRow, divider, photo, ...fns };
}

const links = (row) => row.querySelectorAll('.gsi-profile-link');

// --- No photo -> fallback once, before the divider; photo later replaces it ---
{
  const t = setup();
  const r1 = t.tryAddProfileImage();
  t.tryAddProfileImage();
  check('no photo: tryAddProfileImage returns false (retries continue)', r1 === false);
  check('no photo: exactly one profile link', links(t.stripRow).length === 1);
  const fb = t.stripRow.querySelector('.gsi-profile-fallback');
  check('no photo: the link is the fallback for the envelope sender',
    !!fb && fb.href.endsWith('from%3A' + encodeURIComponent(ENVELOPE)));
  check('no photo: fallback sits right before the first divider', fb && fb.nextSibling === t.divider);

  t.photo.url = 'https://img/x.png';
  const r2 = t.tryAddProfileImage();
  check('photo arrives: returns true', r2 === true);
  check('photo arrives: exactly one profile link', links(t.stripRow).length === 1);
  check('photo arrives: fallback is gone', !t.stripRow.querySelector('.gsi-profile-fallback'));
  const img = t.stripRow.querySelector('.gsi-profile-link > img.gsi-profile-img');
  check('photo arrives: link wraps img.gsi-profile-img', !!img);

  img.dispatchEvent(new t.document.defaultView.Event('error'));
  check('photo fails: exactly one profile link', links(t.stripRow).length === 1);
  check('photo fails: fallback swapped back in', !!t.stripRow.querySelector('.gsi-profile-fallback'));
  check('photo fails: no img left', !t.stripRow.querySelector('.gsi-profile-img'));
}

// --- Original-sender path owns the slot: late envelope retries leave it alone ---
{
  const t = setup();
  t.tryAddProfileImage(); // envelope fallback first
  // Simulate the original-sender path: swap in the original sender's fallback
  // and mark the slot as owned by that sender.
  const old = t.stripRow.querySelector('.gsi-profile-link, .gsi-profile-img');
  old.replaceWith(t.createSenderSearchFallback(ORIGINAL));
  t.stripRow.dataset.gsiProfileSender = ORIGINAL;

  t.photo.url = 'https://img/group.png'; // group address photo resolves late
  t.tryAddProfileImage();
  check('groups: still exactly one profile link', links(t.stripRow).length === 1);
  check('groups: late envelope photo does not replace the original sender link',
    !t.stripRow.querySelector('.gsi-profile-img'));
  const link = t.stripRow.querySelector('.gsi-profile-link');
  check('groups: remaining link searches the original sender',
    !!link && link.href.endsWith('from%3A' + encodeURIComponent(ORIGINAL)));
}

// --- Source wiring: original-sender path marks the slot as its own ---
{
  const origStart = src.indexOf('const origProfileResult = extractProfileImageUrl(verifiedOrigSender);');
  const origEnd = src.indexOf("const domainEl = stripRowEl.querySelector('.gsi-strip-domain');", origStart);
  const seg = origStart !== -1 && origEnd !== -1 ? src.slice(origStart, origEnd) : '';
  check('original-sender path sets stripRowEl.dataset.gsiProfileSender = verifiedOrigSender',
    seg.includes('stripRowEl.dataset.gsiProfileSender = verifiedOrigSender;'));
}

// --- Gmail placeholder avatar: default mask, upgraded to a found placeholder ---
{
  const MASK = 'https://ssl.gstatic.com/ui/v1/icons/mail/profile_mask_2x.png';
  const PH = 'https://lh3.googleusercontent.com/a/default-user=s40-p';
  const t = setup();
  t.tryAddProfileImage(); // no placeholder found: Gmail's default mask avatar
  const maskImg = t.stripRow.querySelector('.gsi-profile-fallback > img.gsi-profile-fallback-img');
  check('no placeholder: starts as Gmail profile_mask_2x.png', !!maskImg && maskImg.src === MASK);
  check('no placeholder: no glyph', !t.stripRow.querySelector('.gsi-profile-fallback-icon'));
  const before = t.stripRow.querySelector('.gsi-profile-link');
  t.photo.placeholderUrl = MASK;
  t.tryAddProfileImage();
  check('same mask found later: not rebuilt', t.stripRow.querySelector('.gsi-profile-link') === before);
  t.photo.placeholderUrl = PH;
  const r = t.tryAddProfileImage();
  check('placeholder: still returns false (retries continue)', r === false);
  check('placeholder: exactly one profile link', links(t.stripRow).length === 1);
  const phImg = t.stripRow.querySelector('.gsi-profile-fallback > img.gsi-profile-fallback-img');
  check('placeholder: default upgraded to the sender placeholder img', !!phImg && phImg.src === PH);
  check('placeholder: img is not .gsi-profile-img (retry guards keep going)', !t.stripRow.querySelector('.gsi-profile-img'));
  check('placeholder: img is decorative', !!phImg && phImg.alt === '' && phImg.getAttribute('aria-hidden') === 'true');
  check('placeholder: fallback still before divider', t.stripRow.querySelector('.gsi-profile-fallback').nextSibling === t.divider);
  const sameLink = t.stripRow.querySelector('.gsi-profile-link');
  t.tryAddProfileImage();
  check('placeholder: not rebuilt on later retries', t.stripRow.querySelector('.gsi-profile-link') === sameLink);

  phImg.dispatchEvent(new t.document.defaultView.Event('error'));
  check('placeholder fails: glyph swapped in', !!t.stripRow.querySelector('.gsi-profile-fallback .gsi-profile-fallback-icon')
    && !t.stripRow.querySelector('.gsi-profile-fallback-img'));

  t.photo.url = 'https://img/real.png';
  t.tryAddProfileImage();
  check('placeholder: real photo still replaces it', !!t.stripRow.querySelector('.gsi-profile-img') && links(t.stripRow).length === 1);
}

// --- Original sender with no avatar in Gmail (custom-domain group): default mask ---
{
  const t = setup();
  const fb = t.createSenderSearchFallback(ORIGINAL, null);
  const img = fb.querySelector('img.gsi-profile-fallback-img');
  check('original sender, no placeholder: Gmail profile_mask_2x.png', !!img && img.src === 'https://ssl.gstatic.com/ui/v1/icons/mail/profile_mask_2x.png');
  img.dispatchEvent(new t.document.defaultView.Event('error'));
  check('default mask fails: glyph swapped in', !!fb.querySelector('.gsi-profile-fallback-icon') && !fb.querySelector('img'));
}

// --- Fallback accessibility and glyph presentation ---
{
  const t = setup();
  const fb = t.createSenderSearchFallback(ORIGINAL);
  check('fallback has aria-label naming the sender',
    fb.getAttribute('aria-label') === `Search mail from ${ORIGINAL}`);
  fb.querySelector('img').dispatchEvent(new t.document.defaultView.Event('error'));
  const glyph = fb.querySelector('.gsi-profile-fallback-icon');
  check('glyph is aria-hidden', !!glyph && glyph.getAttribute('aria-hidden') === 'true');
  check('glyph forces text presentation (U+FE0E)', !!glyph && glyph.textContent === '✉︎');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
