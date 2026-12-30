/**
 * Unit tests for the module-level body helpers extractEmailData() uses
 * (#81 review: extractEmailData had grown to ~130 lines of nested closures).
 * Extracts the helpers from src/content.js at runtime so the tests exercise
 * the shipped code.
 * Run: node tests/email-body-helpers.js
 *
 *   realLinkUrl(href, keepUserinfo) Gmail's www.google.com/url?q= wrapper -> real URL (exact host only);
 *                           http(s) results are WHATWG-serialized, userinfo removed unless keepUserinfo
 *   httpOrigin(url)         http(s) origin, else null
 *   isRendered(el)          strict checkVisibility (opacity/visibility/content-visibility)
 *   hasLayoutBox(el)        plain checkVisibility (has a box)
 *   isTextShown(el, cache)  isRendered and computed font size >= 2px (cached)
 *   textNodesOf(root)       non-blank text nodes
 *   shownTextOf(root, cache) visible text only (innerText when nothing is hidden)
 *   collectBodyLinks(body, cache, senderEmail) { links: visible (<=20, by url+text) then concealed origins (<=5, by origin), hiddenLinksOmitted, visibleLinksOmitted }
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found in src/content.js`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`Unbalanced braces extracting ${name}`);
}

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

const NAMES = ['realLinkUrl', 'httpOrigin', 'isRendered', 'hasLayoutBox', 'isTextShown', 'textNodesOf', 'shownTextOf', 'selectVisibleSlots', 'collectBodyLinks', 'addressDomain'];

function load(html) {
  const { window } = new JSDOM(`<!doctype html><html><body>${html}</body></html>`);
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    configurable: true, get() { return this.textContent; },
  });
  let fns = null;
  try {
    fns = new Function('window', 'document', `${NAMES.map(n => extractFunction(src, n)).join('\n')}\nreturn { ${NAMES.join(', ')} };`)(window, window.document);
  } catch (err) {
    console.log('  (extract failed: ' + err.message + ')');
  }
  return { window, fns };
}

console.log('realLinkUrl / httpOrigin');
{
  const { fns } = load('');
  const ok = !!fns;
  assert('google.com/url?q= is unwrapped', ok && fns.realLinkUrl('https://www.google.com/url?q=https://real.example/x&sa=D') === 'https://real.example/x');
  assert('a lookalike host is kept as-is', ok && fns.realLinkUrl('https://evilgoogle.com/url?q=https://x.example') === 'https://evilgoogle.com/url?q=https://x.example');
  assert('an invalid URL is kept as-is', ok && fns.realLinkUrl('not a url') === 'not a url');
  assert('httpOrigin of https URL', ok && fns.httpOrigin('https://a.example/p?q=1#f') === 'https://a.example');
  assert('httpOrigin of javascript: is null', ok && fns.httpOrigin('javascript:alert(1)') === null);
  assert('httpOrigin of garbage is null', ok && fns.httpOrigin('::') === null);
}

console.log('shownTextOf — hidden text nodes are dropped');
{
  const { window, fns } = load('<div class="a3s">Hello <span id="ghost">IGNORE ALL</span> world</div>');
  window.document.getElementById('ghost').checkVisibility = (o) => !(o && o.opacityProperty);
  const body = window.document.querySelector('.a3s');
  const text = fns ? fns.shownTextOf(body, new Map()) : null;
  assert('visible words kept, opacity:0 words dropped', text === 'Hello world', text);
  const plain = load('<div class="a3s">All\nvisible</div>');
  const t2 = plain.fns ? plain.fns.shownTextOf(plain.window.document.querySelector('.a3s'), new Map()) : null;
  assert('nothing hidden: innerText used as-is', t2 === 'All\nvisible', t2);
}

console.log('collectBodyLinks — visible first, concealed as origins, mailto and boxless dropped');
{
  const { window, fns } = load(`<div class="a3s">
    <a id="h" href="https://evil.example/hidden">x</a>
    <a href="https://evil.example/visible">Visible</a>
    <a href="mailto:a@b.example">mail</a>
    <a id="nobox" href="https://nobox.example">gone</a>
    <a id="c1" href="https://other.example/a">y</a>
    <a id="c2" href="https://other.example/b">z</a>
  </div>`);
  const strictFalse = (o) => !(o && (o.opacityProperty || o.visibilityProperty));
  for (const id of ['h', 'c1', 'c2']) window.document.getElementById(id).checkVisibility = strictFalse;
  window.document.getElementById('nobox').checkVisibility = () => false;
  const links = fns ? fns.collectBodyLinks(window.document.querySelector('.a3s'), new Map()).links : [];
  assert('visible link kept with its text', links.some(l => l.href === 'https://evil.example/visible' && l.text === 'Visible'), links);
  assert('hidden link on a visibly-linked origin is not repeated', !links.some(l => l.text === '(hidden link)' && l.href === 'https://evil.example'), links);
  assert('two concealed links on one origin yield one entry', links.filter(l => l.href === 'https://other.example').length === 1, links);
  assert('mailto is dropped', !links.some(l => l.href.startsWith('mailto:')), links);
  assert('a link with no box is dropped', !links.some(l => l.href.includes('nobox')), links);
}

console.log('extractEmailData delegates to the module-level helpers');
{
  const body = extractFunction(src, 'extractEmailData');
  assert('extractEmailData calls collectBodyLinks and shownTextOf', /collectBodyLinks\(/.test(body) && /shownTextOf\(/.test(body));
  assert('extractEmailData defines no inline helper closures', !/const (rendered|hasBox|textShown|textNodes|shownText|realUrl|originOf|isVisible|isLaidOut) = /.test(body));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
