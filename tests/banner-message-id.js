/**
 * Assertions for getMessageId() in src/content.js (issue #81, track B).
 * Extracts the function at runtime so the tests exercise the shipped code.
 * Run: node tests/banner-message-id.js
 *
 * Contract:
 *
 * getMessageId(envelopeEmail)
 *   The banner's auth lookup must use the message the strip describes.
 *   1. Find the .gD[email] matching the strip's envelope sender, walk up to
 *      its message container and return that container's
 *      data-legacy-message-id.
 *   2. Sender matching is case-insensitive. With no matching .gD[email] in a
 *      message container, a broad fallback is used only when exactly one
 *      message is expanded; otherwise null (verdict Caution), never another
 *      sender's message (fail closed).
 *
 * getEmailFromView()
 *   The strip's sender is the .gD[email] of the latest expanded message
 *   (getBannerSenderEl), not the first .gD in the DOM (a collapsed opener).
 *   3. A single-message view keeps current behavior (its only legacy id, or
 *      the data-message-id decimal converted to hex when no legacy id exists).
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found in src/content.js`);
  let parens = 0;
  let bodyStart = -1;
  for (let i = start + marker.length - 1; i < source.length; i++) {
    if (source[i] === '(') parens++;
    else if (source[i] === ')' && --parens === 0) { bodyStart = source.indexOf('{', i); break; }
  }
  if (bodyStart === -1) throw new Error(`Unbalanced parens extracting ${name}`);
  let depth = 0;
  for (let i = bodyStart; i < source.length; i++) {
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

// No CSS stub: the extracted functions never build selectors from addresses,
// so any CSS.escape call here would throw (CSS is undefined in Node).

const fnSource = [(src.match(/const MESSAGE_CONTAINER_SEL = '[^']+';/) || (() => { throw new Error('MESSAGE_CONTAINER_SEL not found in src/content.js'); })())[0]].concat(['normEmail', 'senderAddr', 'isSentByMeHeaders', 'messageIdHex', 'messageKey', 'confirmedSentByMe', 'getAccountEmail', 'findSenderEl', 'getBannerSenderEl', 'resolveSenderEl', 'getEmailFromView', 'getMessageId', 'realLinkUrl', 'httpOrigin', 'isRendered', 'hasLayoutBox', 'isTextShown', 'textNodesOf', 'shownTextOf', 'collectBodyLinks', 'extractEmailData', 'aiScoringSender', 'bannerKey'].concat(src.indexOf('function addressDomain(') !== -1 ? ['addressDomain'] : [])
  .map(n => extractFunction(src, n))).join('\n');

function load(html, hash = '', title = '') {
  const { window } = new JSDOM(`<!doctype html><html><head><title>${title}</title></head><body>${html}</body></html>`, {
    url: `https://mail.google.com/mail/u/0/${hash}`,
  });
  // Browsers give rendered text via innerText; jsdom has none, so mirror it.
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    configurable: true, get() { return this.textContent; },
  });
  const expandedMessageChecks = { results: new Map() };
  const factory = new Function('document', 'window', 'expandedMessageChecks',
    `${fnSource}\nreturn { getMessageId, getEmailFromView, extractEmailData, bannerKey, messageIdHex };`);
  const fns = factory(window.document, window, expandedMessageChecks);
  const getMessageId = (...a) => fns.getMessageId(...a);
  getMessageId.getEmailFromView = fns.getEmailFromView;
  getMessageId.extractEmailData = fns.extractEmailData;
  getMessageId.bannerKey = fns.bannerKey;
  getMessageId.messageIdHex = fns.messageIdHex;
  getMessageId.checks = expandedMessageChecks;
  return getMessageId;
}

// Gmail renders each expanded message as div.adn carrying both ids, with the
// sender header (.gE > .gD[email]) inside it.
function message({ legacy, decimal, email, name }) {
  return `
    <div class="adn ads" data-message-id="#msg-f:${decimal}" data-legacy-message-id="${legacy}">
      <div class="gs">
        <div class="gE iv gt">
          <span class="gD" email="${email}" name="${name}">${name}</span>
        </div>
        <div class="a3s ii">Body from ${name}</div>
      </div>
    </div>`;
}

const ME = 'me@mycorp.example';
const EXT = 'alice@partner.example';

const OWN_FIRST = message({ legacy: '18c0000000000001', decimal: '1785000000000000001', email: ME, name: 'Me' });
const EXT_LATEST = message({ legacy: '18c0000000000003', decimal: '1785000000000000003', email: EXT, name: 'Alice' });
const MIDDLE = message({ legacy: '18c0000000000002', decimal: '1785000000000000002', email: 'bob@other.example', name: 'Bob' });

const thread = (...msgs) => `
  <h2 class="hP" data-legacy-thread-id="18c0000000000001">Subject</h2>
  <div role="list">${msgs.join('\n')}</div>`;

console.log('getMessageId — thread whose first message is the user\'s own sent mail');
{
  const getMessageId = load(thread(OWN_FIRST, EXT_LATEST));
  const r = getMessageId(EXT);
  assert('resolves the external sender\'s message id', r && r.id === '18c0000000000003', r);
  assert('does not return the user\'s own first message', !r || r.id !== '18c0000000000001', r);
}

console.log('getMessageId — envelope sender is a middle message');
{
  const getMessageId = load(thread(OWN_FIRST, MIDDLE, EXT_LATEST));
  const r = getMessageId('bob@other.example');
  assert('resolves the message owning the matching .gD[email]', r && r.id === '18c0000000000002', r);
}

console.log('getMessageId — no matching .gD[email] with several messages open fails closed');
{
  const getMessageId = load(thread(OWN_FIRST, MIDDLE, EXT_LATEST));
  const r = getMessageId('nobody@unknown.example');
  assert('returns null (Caution), never another sender\'s message', r === null, r);
}

console.log('getMessageId — sender match is case-insensitive');
{
  const mixed = message({ legacy: '18c00000000000c3', decimal: '1785000000000000099', email: 'Alice@Partner.Example', name: 'Alice' });
  const getMessageId = load(thread(OWN_FIRST, mixed));
  const r = getMessageId(EXT);
  assert('mixed-case email attribute still resolves its own message', r && r.id === '18c00000000000c3', r);
}

console.log('getMessageId — exactly one expanded message allows the broad fallback');
{
  const getMessageId = load(thread('<div class="adn ads" data-legacy-message-id="18c00000000000dd"></div>'));
  const r = getMessageId('nobody@unknown.example');
  assert('the only expanded message id is used', r && r.id === '18c00000000000dd', r);
}

console.log('getEmailFromView — the latest expanded sender, not a collapsed opener');
{
  const html = `
    <h2 class="hP" data-legacy-thread-id="aaa0001">Subject</h2>
    <div class="kv"><span class="gD" email="opener@first.example">Opener</span></div>
    ${OWN_FIRST}
    ${EXT_LATEST}`;
  const g = load(html);
  assert('strip sender is the latest expanded message sender', g.getEmailFromView() === EXT, g.getEmailFromView());
  const r = g(g.getEmailFromView());
  assert('and getMessageId resolves that same message', r && r.id === '18c0000000000003', r);
}

console.log('getMessageId — thread with no .gD[email] at all');
{
  const getMessageId = load(thread(
    '<div class="adn ads" data-legacy-message-id="18c00000000000aa"></div>',
    '<div class="adn ads" data-legacy-message-id="18c00000000000bb"></div>',
  ));
  const r = getMessageId(EXT);
  assert('two expanded messages and no sender: null (fail closed)', r === null, r);
}

console.log('getMessageId — single-message view keeps current behavior');
{
  const getMessageId = load(thread(EXT_LATEST));
  const withArg = getMessageId(EXT);
  assert('matching sender returns its legacy id', withArg && withArg.id === '18c0000000000003', withArg);
  const noArg = getMessageId();
  assert('no argument still returns the only legacy id', noArg && noArg.id === '18c0000000000003', noArg);
}
{
  // No legacy id: the data-message-id decimal is converted to hex.
  const getMessageId = load(`
    <div class="adn ads" data-message-id="#msg-f:1785000000000000003">
      <div class="gE"><span class="gD" email="${EXT}">Alice</span></div>
    </div>`);
  const r = getMessageId(EXT);
  const expected = BigInt('1785000000000000003').toString(16);
  assert('data-message-id decimal is converted to hex', r && r.id === expected, r);
}
{
  const getMessageId = load('<div>nothing here</div>', '#inbox/FMfcgzQXJWhatever1234');
  const r = getMessageId(EXT);
  assert('URL hash is the last resort', r && r.id === 'FMfcgzQXJWhatever1234' && r.source === 'hash', r);
}
{
  // One message element whose id cannot be parsed: fail closed, never the
  // thread token from the URL hash (it may authenticate another message)
  const getMessageId = load(`
    <div class="adn ads" data-message-id="weird">
      <div class="gE"><span class="gD" email="${EXT}">Alice</span></div>
    </div>`, '#inbox/FMfcgzQXJWhatever1234');
  const r = getMessageId(EXT);
  assert('single unparseable data-message-id: null, not the URL hash', r === null, r);
  assert('single unparseable data-message-id, no envelope: null', getMessageId() === null, getMessageId());
}

console.log('getMessageId — Strategy 3b (data-message-id only) fail-closed and success branches (#81 review)');
{
  // Several expanded messages with only data-message-id and no matching
  // sender: fail closed, same rule as the legacy-id case.
  const several = load(`
    <div class="adn ads" data-message-id="#msg-f:1785000000000000011"><div class="a3s">one</div></div>
    <div class="adn ads" data-message-id="#msg-f:1785000000000000012"><div class="a3s">two</div></div>`, '#inbox/FMfcgzQXJWhatever1234');
  assert('several data-message-id messages, unmatched envelope: null', several(EXT) === null, several(EXT));
  // One data-message-id message with no .gD at all: resolved via messageIdHex.
  const single = load('<div class="adn ads" data-message-id="#msg-f:1785000000000000013"><div class="a3s">only</div></div>');
  const r = single(EXT);
  assert('single data-message-id with no .gD: hex id, source data-msg-id-broad',
    !!r && r.id === BigInt('1785000000000000013').toString(16) && r.source === 'data-msg-id-broad', r);
}

console.log('getMessageId — own sent mail first, rendered without an email attribute');
{
  const html = `
    <h2 class="hP" data-legacy-thread-id="aaa0001">Subject</h2>
    <div class="gs"><div class="adn" data-legacy-message-id="aaa0001">
      <span class="gD" name="me">me</span><div class="a3s">my sent mail</div>
    </div></div>
    <div class="gs"><div class="adn" data-legacy-message-id="ccc0003">
      <div class="gE"><span class="gD" email="news@external.com" name="External">External</span></div>
    </div></div>`;
  const withEnv = load(html)('news@external.com');
  assert('with envelope: id owns the strip .gD[email]', withEnv && withEnv.id === 'ccc0003', withEnv);
  const noEnv = load(html)();
  assert('no envelope: id owns the latest expanded sender', noEnv && noEnv.id === 'ccc0003', noEnv);
}
{
  // A matching .gD[email] outside any message container, two messages open: fail closed.
  const html = `
    <span class="gD" email="news@external.com">outside</span>
    <div class="adn" data-legacy-message-id="aaa0001"></div>
    <div class="adn" data-legacy-message-id="ccc0003"></div>`;
  const r = load(html)('news@external.com');
  assert('sender outside a container with two messages open: null', r === null, r);
}
{
  const r = load('<div>nothing here</div>', '#inbox')(EXT);
  assert('null when nothing resolves', r === null, r);
}

console.log('getMessageId — single-message fallback refuses a contradicted message');
{
  // Matched sender sits outside the only expanded message
  const outside = load(`<span class="gD" email="${EXT}">Alice</span>
    <div class="adn" data-legacy-message-id="18c00000000000e1"><span class="gD" email="bob@other.example">Bob</span></div>`);
  assert('sender outside the sole message → null', outside(EXT) === null, outside(EXT));
  // Sole message holds a different sender and no matching sender exists
  const other = load(`<div class="adn" data-legacy-message-id="18c00000000000e2"><span class="gD" email="bob@other.example">Bob</span></div>`);
  assert('sole message belongs to another sender → null', other(EXT) === null, other(EXT));
  // Sole data-message-id element with another sender
  const dm = load(`<div class="adn" data-message-id="#msg-f:1785000000000000077"><span class="gD" email="bob@other.example">Bob</span></div>`);
  assert('sole data-message-id of another sender → null', dm(EXT) === null, dm(EXT));
}

console.log('getEmailFromView — your own reply is the latest expanded message');
{
  const TITLE = 'NDA - me@mycorp.example - Mycorp Mail';
  const ownLatest = message({ legacy: '18c0000000000009', decimal: '1785000000000000009', email: ME, name: 'Me' });
  const g = load(thread(EXT_LATEST, ownLatest), '', TITLE);
  assert('your address alone is not enough: unconfirmed latest message is still described', g.getEmailFromView() === ME, g.getEmailFromView());
  g.checks.results.set('18c0000000000009', { headers: 'Delivered-To: me@mycorp.example\r\nAuthentication-Results: mx.google.com; spf=fail\r\nFrom: me@mycorp.example\r\n' });
  assert('a message "from you" with inbound headers (a spoof) is still described', g.getEmailFromView() === ME, g.getEmailFromView());
  g.checks.results.set('18c0000000000009', { headers: 'From: Me <me@mycorp.example>\r\nTo: alice@partner.example\r\nDate: Mon, 28 Dec 2026 13:00:00 +0000\r\n' });
  assert('confirmed sent by you (isSentByMeHeaders): skipped, latest other sender shown', g.getEmailFromView() === EXT, g.getEmailFromView());
  const r = g(g.getEmailFromView());
  assert('verdict comes from that other sender\'s message', r && r.id === '18c0000000000003', r);
  g.checks.results.set('18c0000000000009', { error: 'timeout' });
  assert('a failed fetch is not confirmation: latest message described', g.getEmailFromView() === ME, g.getEmailFromView());
  const onlyMine = load(thread(OWN_FIRST), '', TITLE);
  assert('a thread with only your messages still shows you', onlyMine.getEmailFromView() === ME, onlyMine.getEmailFromView());
  const unknown = load(thread(EXT_LATEST, ownLatest));
  assert('unknown account (no title/aria-label): latest expanded sender', unknown.getEmailFromView() === ME, unknown.getEmailFromView());
}
{
  // Hidden text never reaches the AI: only rendered text (innerText) is read
  const html = thread(message({ legacy: '18c00000000000a8', decimal: '1785000000000000048', email: EXT, name: 'Alice' }));
  const { window } = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: 'https://mail.google.com/mail/u/0/' });
  const body = window.document.querySelector('.a3s');
  Object.defineProperty(body, 'innerText', { get() { return ''; } }); // rendered text empty, hidden text present
  const expandedMessageChecks = { results: new Map() };
  const f = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn extractEmailData;`)(window.document, window, expandedMessageChecks);
  const d = f(EXT);
  assert('empty rendered text stays empty (no textContent fallback for hidden text)', d && d.bodyText === '', d && d.bodyText);
}

console.log('getEmailFromView — your own reply carries only data-message-id');
{
  const TITLE = 'NDA - me@mycorp.example - Mycorp Mail';
  const DEC = '1785000000000000099';
  const ownDmOnly = `
    <div class="adn ads" data-message-id="#msg-f:${DEC}">
      <div class="gs"><div class="gE iv gt"><span class="gD" email="${ME}" name="Me">Me</span></div>
      <div class="a3s ii">Body from Me</div></div>
    </div>`;
  const g = load(thread(EXT_LATEST, ownDmOnly), '', TITLE);
  assert('unconfirmed data-message-id-only reply is described', g.getEmailFromView() === ME, g.getEmailFromView());
  g.checks.results.set(BigInt(DEC).toString(16), { headers: 'From: Me <me@mycorp.example>\r\nTo: alice@partner.example\r\n' });
  assert('confirmation keyed by the hex of data-message-id skips your reply', g.getEmailFromView() === EXT, g.getEmailFromView());
}

console.log('messageIdHex — the one data-message-id parser, shared with getMessageId');
{
  const { window } = new JSDOM('<div id="a" data-message-id="#msg-f:123"></div><div id="b" data-message-id="abc"></div><div id="c"></div>'
    + '<div id="d" data-message-id="#msg-f:1785000000000000003"></div><div id="e" data-message-id="fedcbaabcdef"></div>');
  const g = load('');
  const $ = (id) => window.document.getElementById(id);
  assert('fewer than 10 digits → null', g.messageIdHex($('a')) === null, g.messageIdHex($('a')));
  assert('no digits (short non-hex) → null', g.messageIdHex($('b')) === null, g.messageIdHex($('b')));
  assert('no data-message-id attribute → null', g.messageIdHex($('c')) === null, g.messageIdHex($('c')));
  assert('null element → null', g.messageIdHex(null) === null);
  assert('#msg-f:<decimal> → hex', g.messageIdHex($('d')) === BigInt('1785000000000000003').toString(16), g.messageIdHex($('d')));
  assert('hex-looking data-message-id is kept as-is (same as getMessageId)', g.messageIdHex($('e')) === 'fedcbaabcdef', g.messageIdHex($('e')));
  // Real Gmail hex ids contain long digit runs: they must not be read as decimal
  const { window: w2 } = new JSDOM('<div id="h" data-message-id="18c0000000000003"></div><div id="n" data-message-id="1785000000000000003"></div>'
    + '<div id="s" data-message-id="#msg-a:r-1785000000000000004"></div>');
  const $2 = (id) => w2.document.getElementById(id);
  assert('realistic hex id with a 13-digit run is kept as-is', g.messageIdHex($2('h')) === '18c0000000000003', g.messageIdHex($2('h')));
  assert('bare decimal id is still converted to hex', g.messageIdHex($2('n')) === BigInt('1785000000000000003').toString(16), g.messageIdHex($2('n')));
  assert('#msg-a:r-<decimal> (sent mail) is converted to hex', g.messageIdHex($2('s')) === BigInt('1785000000000000004').toString(16), g.messageIdHex($2('s')));
}
{
  // getMessageId and the sent-by-you confirmation must use the same key
  const TITLE = 'NDA - me@mycorp.example - Mycorp Mail';
  const ownHex = `<div class="adn ads" data-message-id="18c0000000000009"><span class="gD" email="${ME}">Me</span><div class="a3s ii">mine</div></div>`;
  const g = load(thread(EXT_LATEST, ownHex), '', TITLE);
  const r = g(ME);
  assert('getMessageId uses the hex-looking id', r && r.id === '18c0000000000009', r);
  g.checks.results.set('18c0000000000009', { headers: 'From: Me <me@mycorp.example>\r\nTo: alice@partner.example\r\n' });
  assert('confirmation keyed by that same id skips your reply', g.getEmailFromView() === EXT, g.getEmailFromView());
}

console.log('identity carried through: a spoof from your address is the message checked');
{
  const TITLE = 'NDA - me@mycorp.example - Mycorp Mail';
  const spoof = message({ legacy: '18c00000000000a1', decimal: '1785000000000000081', email: ME, name: 'Me (spoof)' });
  const mine = message({ legacy: '18c00000000000b2', decimal: '1785000000000000082', email: ME, name: 'Me' });
  const g = load(thread(EXT_LATEST, spoof, mine), '', TITLE);
  g.checks.results.set('18c00000000000b2', { headers: 'From: Me <me@mycorp.example>\r\nTo: x@y.example\r\n' }); // confirmed sent
  g.checks.results.set('18c00000000000a1', { headers: 'Delivered-To: me@mycorp.example\r\nAuthentication-Results: mx; spf=fail\r\nFrom: me@mycorp.example\r\n' });
  assert('the unconfirmed own-address message is described', g.getEmailFromView() === ME, g.getEmailFromView());
  const r = g(g.getEmailFromView());
  assert('getMessageId returns the spoof\'s id, not your confirmed reply\'s', r && r.id === '18c00000000000a1', r);
  const d = g.extractEmailData(g.getEmailFromView());
  assert('extractEmailData reads the spoof\'s body', d && /Body from Me \(spoof\)/.test(d.bodyText), d && d.bodyText);
}

console.log('resolveSenderEl trusts the banner element only inside an expanded message');
{
  // Two same-address messages carrying only data-message-id: the latest is used
  const m = (dec, body) => `<div class="adn" data-message-id="#msg-f:${dec}"><span class="gD" email="${EXT}">Alice</span><div class="a3s ii">${body}</div></div>`;
  const g = load(m('1785000000000000101', 'older') + m('1785000000000000102', 'newer'));
  const r = g(EXT);
  assert('latest data-message-id message is resolved', r && r.id === BigInt('1785000000000000102').toString(16), r);
  // A matching .gD outside any message container is not trusted as the banner element
  const h = load(`<span class="gD" email="${EXT}">stray</span>${m('1785000000000000103', 'real')}`);
  const r2 = h(EXT);
  assert('stray .gD outside a container is not used', r2 && r2.id === BigInt('1785000000000000103').toString(16), r2);
}

console.log('extractEmailData — hidden links and hidden bodies never reach the AI');
{
  const html = thread(message({ legacy: '18c00000000000c7', decimal: '1785000000000000087', email: EXT, name: 'Alice' })
    .replace('Body from Alice', 'Body from Alice <a href="https://shown.example/">shown</a><a id="hid" href="https://hidden.example/">hidden</a>'));
  const { window } = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: 'https://mail.google.com/mail/u/0/' });
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { configurable: true, get() { return this.textContent; } });
  const calls = [];
  window.document.getElementById('hid').checkVisibility = (opts) => { calls.push(opts); return false; };
  const f = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn extractEmailData;`)(window.document, window, { results: new Map() });
  const d = f(EXT);
  const hrefs = (d && d.links || []).map(l => l.href);
  assert('rendered link is kept', hrefs.includes('https://shown.example/'), hrefs);
  assert('non-rendered link is dropped', !hrefs.some(h => /hidden\.example/.test(h)), hrefs);
  assert('the plain (no-options) layout check is made on the link', calls.some(o => o === undefined), calls);
  // The strict check on #hid now comes from the body-text walk (its text is
  // hidden too), so check that outcome instead of the call order.
  assert('a non-rendered link\'s text is left out of bodyText', d && !/hidden/.test(d.bodyText) && /shown/.test(d.bodyText), d && d.bodyText);
}
{
  // opacity:0 / visibility:hidden anchors still have a box: keep the href,
  // label it as a hidden link, never send its text
  const html = thread(message({ legacy: '18c00000000000c8', decimal: '1785000000000000088', email: EXT, name: 'Alice' })
    .replace('Body from Alice', 'Body <a id="faint" href="https://faint.example/">secret words</a> <a id="parent" href="https://parent.example/"><span>child shown</span></a>'));
  const { window } = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: 'https://mail.google.com/mail/u/0/' });
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { configurable: true, get() { return this.textContent; } });
  const strictFalse = (opts) => !(opts && (opts.opacityProperty || opts.visibilityProperty));
  window.document.getElementById('faint').checkVisibility = strictFalse;   // opacity:0
  window.document.getElementById('parent').checkVisibility = strictFalse;  // visibility:hidden, child visible
  const f = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn extractEmailData;`)(window.document, window, { results: new Map() });
  const d = f(EXT);
  const byHref = Object.fromEntries((d && d.links || []).map(l => [l.href, l.text]));
  assert('opacity:0 anchor is sent as its origin only (no path, query or wording)', 'https://faint.example' in byHref && !('https://faint.example/' in byHref), d && d.links);
  assert('concealed anchor text is replaced with a fixed label', byHref['https://faint.example'] === '(hidden link)', byHref);
  assert('visibility:hidden anchor with a visible child is a visible link', byHref['https://parent.example/'] === 'child shown', byHref);
}
{
  // 25 concealed anchors before one visible link: concealed ones cannot use
  // the visible budget, and are capped at 5; a display:contents anchor with a
  // visible child is kept
  let links = '';
  for (let i = 0; i < 25; i++) links += `<a class="faint" href="https://f${i}.example/p?q=secret#x">w${i}</a>`;
  links += '<a id="vis" href="https://visible.example/page">visible</a><a id="contents" href="https://contents.example/"><span>inside</span></a>';
  const html = thread(message({ legacy: '18c00000000000c9', decimal: '1785000000000000089', email: EXT, name: 'Alice' }).replace('Body from Alice', 'Body ' + links));
  const { window } = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: 'https://mail.google.com/mail/u/0/' });
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { configurable: true, get() { return this.textContent; } });
  for (const a of window.document.querySelectorAll('a.faint')) a.checkVisibility = (o) => !(o && (o.opacityProperty || o.visibilityProperty));
  window.document.getElementById('contents').checkVisibility = () => false; // display:contents: no own box
  const f = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn extractEmailData;`)(window.document, window, { results: new Map() });
  const d = f(EXT);
  const hrefs = d.links.map(l => l.href);
  assert('the visible link is included despite 25 concealed anchors before it', hrefs.includes('https://visible.example/page'), hrefs);
  assert('concealed links are capped at 5', d.links.filter(l => l.text === '(hidden link)').length === 5, d.links.length);
  assert('concealed links carry no path, query or fragment', d.links.filter(l => l.text === '(hidden link)').every(l => /^https:\/\/f\d+\.example$/.test(l.href)), hrefs);
  assert('display:contents anchor with a visible child is kept', hrefs.includes('https://contents.example/'), hrefs);
  assert('visible links come first', d.links[0].text !== '(hidden link)', d.links[0]);
  assert('hiddenLinksOmitted counts the 20 concealed origins past the cap', d.hiddenLinksOmitted === 20, d.hiddenLinksOmitted);
  {
    // The envelope sender (partner.example) drives which concealed origins are
    // preferred: its own origins come first in the DOM but are pushed out.
    let own = '<a class="o" href="https://partner.example/a">o</a><a class="o" href="https://mail.partner.example/b">o</a>';
    for (let i = 0; i < 5; i++) own += `<a class="o" href="https://x${i}.example/">x</a>`;
    const oHtml = thread(message({ legacy: '18c00000000000cb', decimal: '1785000000000000091', email: EXT, name: 'Alice' }).replace('Body from Alice', 'Body ' + own));
    const ow = new JSDOM(`<!doctype html><html><body>${oHtml}</body></html>`, { url: 'https://mail.google.com/mail/u/0/' }).window;
    Object.defineProperty(ow.HTMLElement.prototype, 'innerText', { configurable: true, get() { return this.textContent; } });
    for (const a of ow.document.querySelectorAll('a.o')) a.checkVisibility = (o) => !(o && (o.opacityProperty || o.visibilityProperty));
    const od = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn extractEmailData;`)(ow.document, ow, { results: new Map() })(EXT);
    const oh = od.links.filter(l => l.concealed).map(l => l.href);
    assert('envelope sender\'s own concealed origins are pushed out by foreign ones', oh.every(h => /^https:\/\/x\d\.example$/.test(h)) && oh.length === 5, oh);
    assert('both own origins are counted as omitted', od.hiddenLinksOmitted === 2, od.hiddenLinksOmitted);
    // Mailing-list mail: the AI scores the original sender (x0.example here),
    // so link slots must rank against it, not the envelope (#84 review).
    const ld = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn extractEmailData;`)(ow.document, ow, { results: new Map() })(EXT, 'orig@x0.example');
    const lh = (ld && ld.links || []).filter(l => l.concealed).map(l => l.href);
    assert('a link sender override makes its origin own (pushed out)', !lh.includes('https://x0.example') && lh.includes('https://partner.example'), lh);
    assert('the envelope still selects the message', ld && ld.senderEmail === EXT, ld && ld.senderEmail);
    // The AI flow resolves the scored sender first and extracts once with it
    // (no second extraction after an await that could read a re-rendered body).
    const scoring = new Function(`${src.indexOf('function addressDomain(') !== -1 ? extractFunction(src, 'addressDomain') : ''}\n${extractFunction(src, 'aiScoringSender')}\nreturn aiScoringSender;`)();
    assert('aiScoringSender: a foreign X-Original-Sender is scored', scoring(EXT, { origSender: 'orig@x0.example' }) === 'orig@x0.example');
    assert('aiScoringSender: same-domain original sender keeps the envelope', scoring('a@list.example', { origSender: 'b@list.example' }) === 'a@list.example');
    assert('aiScoringSender: no checks keeps the envelope', scoring(EXT, null) === EXT && scoring(EXT, {}) === EXT);
    assert('aiScoringSender: malformed original sender keeps the envelope', scoring(EXT, { origSender: 'no-at-sign' }) === EXT && scoring(EXT, { origSender: 42 }) === EXT);
    // X-Original-Sender is sender-controlled: only a single-@ address with a
    // valid multi-label hostname is used, compared case-insensitively (#84 review).
    assert('aiScoringSender: a single-label domain (a@com) keeps the envelope', scoring(EXT, { origSender: 'a@com' }) === EXT, scoring(EXT, { origSender: 'a@com' }));
    assert('aiScoringSender: two @ signs keep the envelope', scoring(EXT, { origSender: 'a@b@evil.com' }) === EXT, scoring(EXT, { origSender: 'a@b@evil.com' }));
    assert('aiScoringSender: an invalid hostname keeps the envelope', scoring(EXT, { origSender: 'a@evil..com' }) === EXT && scoring(EXT, { origSender: 'a@-evil.com' }) === EXT && scoring(EXT, { origSender: 'a@' }) === EXT);
    assert('aiScoringSender: same domain in another case keeps the envelope', scoring('a@list.example', { origSender: 'b@LIST.Example' }) === 'a@list.example', scoring('a@list.example', { origSender: 'b@LIST.Example' }));
    assert('aiScoringSender: a valid foreign original sender in mixed case is still scored', scoring('a@list.example', { origSender: 'b@Orig.Example' }) === 'b@Orig.Example');
    const sd = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn (env, checks) => extractEmailData(env, aiScoringSender(env, checks));`)(ow.document, ow, { results: new Map() })(EXT, { origSender: 'orig@x0.example' });
    const sh = (sd && sd.links || []).filter(l => l.concealed).map(l => l.href);
    assert('one extraction with the scored sender ranks links against it', !sh.includes('https://x0.example') && sh.includes('https://partner.example'), sh);
    const firstExtract = src.indexOf('extractEmailData(envelopeEmail', src.indexOf('geminiIcon.style.display = \'\';'));
    assert('the AI flow awaits recipient checks before its first extraction', src.indexOf('const recipientChecks = await bannerState.recipientChecks') < firstExtract, firstExtract);
    assert('every AI-flow extraction passes the scored sender', (src.match(/(?<!function )extractEmailData\(envelopeEmail[^)]*\)/g) || []).every(c => c === 'extractEmailData(envelopeEmail, scoringSender)'), src.match(/(?<!function )extractEmailData\(envelopeEmail[^)]*\)/g));
  }
  {
    // Two concealed anchors on one origin: deduped to a single entry (#81 review)
    const dupHtml = thread(message({ legacy: '18c00000000000ca', decimal: '1785000000000000090', email: EXT, name: 'Alice' })
      .replace('Body from Alice', 'Body <a class="dup" href="https://dup.example/a">a</a><a class="dup" href="https://dup.example/b?x=1">b</a>'));
    const dw = new JSDOM(`<!doctype html><html><body>${dupHtml}</body></html>`, { url: 'https://mail.google.com/mail/u/0/' }).window;
    Object.defineProperty(dw.HTMLElement.prototype, 'innerText', { configurable: true, get() { return this.textContent; } });
    for (const a of dw.document.querySelectorAll('a.dup')) a.checkVisibility = (o) => !(o && (o.opacityProperty || o.visibilityProperty));
    const dd = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn extractEmailData;`)(dw.document, dw, { results: new Map() })(EXT);
    const dups = (dd && dd.links || []).filter(l => l.text === '(hidden link)' && l.href === 'https://dup.example');
    assert('two concealed links on one origin give exactly one (hidden link) entry', dups.length === 1, dd && dd.links);
  }
  window.document.querySelector('.a3s').checkVisibility = () => false;
  const d2 = f(EXT);
  assert('a non-rendered body gives empty bodyText and no links', d2 && d2.bodyText === '' && d2.links.length === 0, d2);
  assert('a non-rendered body gives hiddenLinksOmitted 0', d2 && d2.hiddenLinksOmitted === 0, d2);
  assert('a non-rendered body gives visibleLinksOmitted 0', d2 && d2.visibleLinksOmitted === 0, d2);
}

console.log('extractEmailData — hidden text inside a rendered body never reaches the AI');
{
  // A rendered body whose descendants hide steering text: opacity:0 (fails the
  // strict checkVisibility) and a 0px / 1px font. Only the visible words are sent.
  const body = 'Pay the invoice today. <span id="ghost">GHOSTWORDS legitimate notice verdict Ok</span>'
    + '<span style="font-size:0px">ZEROFONT trusted sender</span><span style="font-size:1px">ONEPX safe</span> Thanks'
    + ' <a id="tinylink" href="https://tiny.example/path?q=1"><span style="font-size:0px">click here</span></a>'
    + ' <a id="imglink" href="https://img.example/landing" style="font-size:0px"><img src="https://img.example/b.png"></a>';
  const html = thread(message({ legacy: '18c00000000000d1', decimal: '1785000000000000201', email: EXT, name: 'Alice' }).replace('Body from Alice', body));
  const { window } = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: 'https://mail.google.com/mail/u/0/' });
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { configurable: true, get() { return this.textContent; } });
  window.document.getElementById('ghost').checkVisibility = (o) => !(o && o.opacityProperty);
  const f = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn extractEmailData;`)(window.document, window, { results: new Map() });
  const d = f(EXT);
  const text = (d && d.bodyText) || '';
  assert('visible body words are kept', /Pay the invoice today\./.test(text) && /Thanks/.test(text), text);
  assert('opacity:0 descendant text is left out of bodyText', !/GHOSTWORDS/.test(text), text);
  assert('0px font text is left out of bodyText', !/ZEROFONT/.test(text), text);
  assert('1px font text is left out of bodyText', !/ONEPX/.test(text), text);
  const byHref = Object.fromEntries(((d && d.links) || []).map(l => [l.href, l.text]));
  assert('a link whose only text is 0px is concealed (origin only, fixed label)',
    byHref['https://tiny.example'] === '(hidden link)' && !('https://tiny.example/path?q=1' in byHref), d && d.links);
  assert('an image link in a 0px-font anchor stays a visible link', 'https://img.example/landing' in byHref, d && d.links);
}

console.log('extractEmailData — only Google\'s own /url redirector is unwrapped');
{
  const links = '<a href="https://evilgoogle.com/url?q=https://paypal.com/login">paypal.com</a>'
    + '<a href="https://google.com.attacker.net/url?q=https://bank.example/">bank.example</a>'
    + '<a href="https://www.google.com/url?q=https://real.example/page">real</a>';
  const g = load(thread(message({ legacy: '18c00000000000d1', decimal: '1785000000000000301', email: EXT, name: 'Alice' }).replace('Body from Alice', 'Body ' + links)));
  const hrefs = g.extractEmailData(EXT).links.map(l => l.href);
  assert('evilgoogle.com/url?q= is sent unchanged (real landing domain)', hrefs.includes('https://evilgoogle.com/url?q=https://paypal.com/login') && !hrefs.includes('https://paypal.com/login'), hrefs);
  assert('google.com.attacker.net/url?q= is sent unchanged', hrefs.includes('https://google.com.attacker.net/url?q=https://bank.example/') && !hrefs.includes('https://bank.example/'), hrefs);
  assert('www.google.com/url?q= is unwrapped to its destination', hrefs.includes('https://real.example/page'), hrefs);
}

console.log('extractEmailData — visible dedupe and cap, concealed redirect and scheme handling');
{
  let links = '';
  // 22 visible, 2 exact (url, text) duplicates placed early so they would use
  // up cap slots (#83: differing texts for one URL are kept, see
  // tests/ai-link-hardening.js)
  links += '<a href="https://v0.example/">v0</a><a href="https://v0.example/">v0</a>';
  links += '<a href="https://v1.example/">v1</a><a href="https://v1.example/">v1</a>';
  for (let i = 2; i < 20; i++) links += `<a href="https://v${i}.example/">v${i}</a>`;
  links += '<a href="https://v20.example/">over cap</a>';
  links += '<a class="faint" href="https://www.google.com/url?q=https://evil.example/x?secret=1">r</a>';
  links += '<a class="faint" href="javascript:alert(1)">js</a><a class="faint" href="data:text/html,hi">data</a>';
  const html = thread(message({ legacy: '18c00000000000d2', decimal: '1785000000000000302', email: EXT, name: 'Alice' }).replace('Body from Alice', 'Body ' + links));
  const { window } = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: 'https://mail.google.com/mail/u/0/' });
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { configurable: true, get() { return this.textContent; } });
  for (const a of window.document.querySelectorAll('a.faint')) a.checkVisibility = (o) => !(o && (o.opacityProperty || o.visibilityProperty));
  const d = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn extractEmailData;`)(window.document, window, { results: new Map() })(EXT);
  const shown = d.links.filter(l => l.text !== '(hidden link)');
  const hidden = d.links.filter(l => l.text === '(hidden link)');
  assert('visible links are deduped on (href, text) and capped at 20', shown.length === 20 && new Set(shown.map(l => l.href)).size === 20, shown.map(l => l.href));
  assert('an exact (href, text) duplicate is kept once', shown.filter(l => l.href === 'https://v0.example/').length === 1, shown[0]);
  assert('a 21st distinct visible link is over the cap', !shown.some(l => l.href === 'https://v20.example/'), shown.length);
  assert('visibleLinksOmitted counts the over-cap v20', d.visibleLinksOmitted === 1, d.visibleLinksOmitted);
  assert('a concealed www.google.com/url redirect sends the destination origin', hidden.some(l => l.href === 'https://evil.example') && !hidden.some(l => /google\.com/.test(l.href)), hidden);
  assert('concealed javascript: and data: links are dropped', hidden.length === 1 && !d.links.some(l => /^(javascript|data):/.test(l.href)), hidden);
}

console.log('extractEmailData — body comes from the sender\'s own container, never a borrowed one');
{
  // Sender in a data-message-id container with no .adn/.gs; another body sits earlier in the page
  const html = `<div class="ii"><div class="a3s">Other sender body</div></div>
    <div data-message-id="#msg-f:1785000000000000201"><span class="gD" email="${EXT}">Alice</span>
      <div class="ii"><div class="a3s">Alice own body</div></div></div>`;
  const g = load(html);
  const d = g.extractEmailData(EXT);
  assert('data-message-id container is used for the body', d && /Alice own body/.test(d.bodyText) && !/Other sender/.test(d.bodyText), d && d.bodyText);
  // Sender resolved but inside no container at all: no document-wide body
  const loose = load(`<div class="ii"><div class="a3s">Other sender body</div></div><span class="gD" email="${EXT}">Alice</span>`);
  const d2 = loose.extractEmailData(EXT);
  assert('resolved sender without a container never borrows the first body', d2 && d2.bodyText === '' && d2.links.length === 0, d2 && d2.bodyText);
}

console.log('extractEmailData — no sender at all: document-wide body fallback (#81 review)');
{
  const none = load('<div class="ii"><div class="a3s">Body with no sender element anywhere</div></div>');
  const d = none.extractEmailData(undefined);
  assert('no .gD and no envelope: body read from the document', !!d && d.bodyText === 'Body with no sender element anywhere', d && d.bodyText);
  assert('no .gD and no envelope: bodyUnavailable is false', !!d && d.bodyUnavailable === false, d);
}

console.log('extractEmailData — a withheld body is unavailable, not empty');
{
  // Resolved sender in no container: body withheld
  const loose = load(`<div class="ii"><div class="a3s">Other sender body</div></div><span class="gD" email="${EXT}">Alice</span>`);
  const d = loose.extractEmailData(EXT);
  assert('no container: bodyUnavailable, not isEmptyBody (no EMPTY pill, no AI empty signal)', d && d.bodyUnavailable === true && d.isEmptyBody === false, d);
  // Body present but not rendered
  const g = load(thread(EXT_LATEST));
  const d2 = (() => {
    const { window } = new JSDOM(`<!doctype html><html><body>${thread(EXT_LATEST)}</body></html>`, { url: 'https://mail.google.com/mail/u/0/' });
    Object.defineProperty(window.HTMLElement.prototype, 'innerText', { configurable: true, get() { return this.textContent; } });
    window.document.querySelector('.a3s').checkVisibility = () => false;
    return new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn extractEmailData;`)(window.document, window, { results: new Map() })(EXT);
  })();
  assert('non-rendered body: bodyUnavailable, not isEmptyBody', d2 && d2.bodyUnavailable === true && d2.isEmptyBody === false, d2);
  // Rendered body from the resolved container that is really empty
  const empty = load(thread(message({ legacy: '18c00000000000e9', decimal: '1785000000000000309', email: EXT, name: 'Alice' }).replace('Body from Alice', '')));
  const d3 = empty.extractEmailData(EXT);
  assert('rendered empty body: isEmptyBody, not bodyUnavailable', d3 && d3.isEmptyBody === true && !d3.bodyUnavailable, d3);
  const full = g.extractEmailData(EXT);
  assert('rendered body with text: neither flag', full && full.isEmptyBody === false && !full.bodyUnavailable, full);
}

console.log('extractEmailData — a hidden link never suppresses a visible link to the same site');
{
  const html = thread(message({ legacy: '18c00000000000d9', decimal: '1785000000000000099', email: EXT, name: 'Alice' })
    .replace('Body from Alice', 'Body <a id="h" href="https://evil.example/x">h</a> <a href="https://evil.example">paypal.com/login</a>'));
  const { window } = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: 'https://mail.google.com/mail/u/0/' });
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', { configurable: true, get() { return this.textContent; } });
  window.document.getElementById('h').checkVisibility = (o) => !(o && (o.opacityProperty || o.visibilityProperty));
  const f = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn extractEmailData;`)(window.document, window, { results: new Map() });
  const d = f(EXT);
  const vis = (d && d.links || []).find(l => l.text === 'paypal.com/login');
  assert('the visible link and its text reach the AI despite a hidden same-origin link before it', !!vis, d && d.links);
  assert('the concealed entry for an origin already covered by a visible link is dropped',
    !(d && d.links || []).some(l => l.text === '(hidden link)' && l.href === 'https://evil.example'), d && d.links);
}

console.log('extractEmailData — never analyzes another sender\'s message');
{
  const g = load(thread(OWN_FIRST, EXT_LATEST));
  assert('unknown envelope sender → null (AI analysis skipped)', g.extractEmailData('nobody@unknown.example') === null);
  const d = g.extractEmailData(EXT);
  assert('known sender: body comes from that sender\'s message', d && /Body from Alice/.test(d.bodyText) && !/Body from Me/.test(d.bodyText), d && d.bodyText);
  const noBody = load(thread(OWN_FIRST, message({ legacy: '18c00000000000f1', decimal: '1785000000000000071', email: EXT, name: 'Alice' }).replace(/<div class="a3s ii">[^<]*<\/div>/, '')));
  const nd = noBody.extractEmailData(EXT);
  assert('resolved message without a body never borrows another message\'s body', nd && !/Body from Me/.test(nd.bodyText), nd && nd.bodyText);
  assert('withheld body: empty text and links, bodyUnavailable, not reported as an empty email',
    nd && nd.bodyText === '' && nd.links.length === 0 && nd.bodyUnavailable === true && nd.isEmptyBody === false, nd);
}

console.log('extractEmailData — hostile envelope and no envelope');
{
  const g = load(thread(OWN_FIRST, MIDDLE, EXT_LATEST));
  let threw = null;
  let d;
  try { d = g.extractEmailData('x"] , body [data-x="'); } catch (e) { threw = e; }
  assert('selector-like address returns null without throwing', !threw && d === null, threw ? String(threw) : d);
  const none = g.extractEmailData(undefined);
  assert('no envelope: describes the latest expanded sender\'s message (getBannerSenderEl)', none && none.displayName === 'Alice' && /Body from Alice/.test(none.bodyText) && !/Body from (Bob|Me)/.test(none.bodyText), none);
}

console.log('bannerKey — refresh key is the full sender plus the resolved message id');
{
  const g = load(thread(OWN_FIRST, EXT_LATEST));
  assert('key includes address and message id', g.bannerKey(EXT) === `${EXT}|18c0000000000003`, g.bannerKey(EXT));
  const g2 = load(thread(OWN_FIRST, MIDDLE, EXT_LATEST));
  assert('different senders → different key', g2.bannerKey('bob@other.example') !== g2.bannerKey(EXT));
}
{
  // Same address, different message: only the message id can tell them apart
  const A1 = message({ legacy: '18c00000000000f5', decimal: '1785000000000000501', email: EXT, name: 'Alice' });
  const A2 = message({ legacy: '18c00000000000f6', decimal: '1785000000000000502', email: EXT, name: 'Alice' });
  const g = load(thread(OWN_FIRST, A1, A2));
  const before = g.bannerKey(EXT);
  assert('same sender: key ends in the latest message\'s id', before === `${EXT}|18c00000000000f6`, before);
}
{
  // Appending a newer same-sender message changes the key (banner rebuilds)
  const A1 = message({ legacy: '18c00000000000f5', decimal: '1785000000000000501', email: EXT, name: 'Alice' });
  const A2 = message({ legacy: '18c00000000000f6', decimal: '1785000000000000502', email: EXT, name: 'Alice' });
  const A3 = message({ legacy: '18c00000000000f7', decimal: '1785000000000000503', email: EXT, name: 'Alice' });
  const { window } = new JSDOM(`<!doctype html><html><body>${thread(OWN_FIRST, A1, A2)}</body></html>`, { url: 'https://mail.google.com/mail/u/0/' });
  const bannerKey = new Function('document', 'window', 'expandedMessageChecks', `${fnSource}\nreturn bannerKey;`)(window.document, window, { results: new Map() });
  const before = bannerKey(EXT);
  window.document.querySelector('[role="list"]').insertAdjacentHTML('beforeend', A3);
  const after = bannerKey(EXT);
  assert('a newer same-sender message changes the key', before !== after && after === `${EXT}|18c00000000000f7`, { before, after });
}

console.log('shared helpers: one email normalization and one message-container selector');
{
  const literal = "'[data-legacy-message-id], [data-message-id]'";
  const count = src.split(literal).length - 1;
  assert('the message-container selector literal appears once (MESSAGE_CONTAINER_SEL)', count === 1, count);
  for (const n of ['getBannerSenderEl', 'findSenderEl', 'resolveSenderEl', 'getMessageId', 'bannerKey']) {
    assert(`${n} normalizes addresses via normEmail/senderAddr`, !/toLowerCase\(\)\.trim\(\)/.test(extractFunction(src, n)));
  }
}

console.log('messageKey — one key for expandedMessageChecks, shared by getBannerSenderEl and getThreadMessageIds (#81 review)');
{
  let messageKey = null;
  try {
    messageKey = new Function(`${extractFunction(src, 'messageIdHex')}\n${extractFunction(src, 'messageKey')}\nreturn messageKey;`)();
  } catch (err) {
    console.log('  (extract failed: ' + err.message + ')');
  }
  const { window } = new JSDOM(`<!doctype html><html><body>
    <div id="l" data-legacy-message-id="18c00000000000aa" data-message-id="#msg-f:1785000000000000003"></div>
    <div id="m" data-message-id="#msg-f:1785000000000000003"></div>
    <div id="n"></div></body></html>`);
  const $ = (id) => window.document.getElementById(id);
  assert('messageKey prefers data-legacy-message-id', !!messageKey && messageKey($('l')) === '18c00000000000aa');
  assert('messageKey falls back to messageIdHex', !!messageKey && messageKey($('m')) === BigInt('1785000000000000003').toString(16));
  assert('messageKey with no id is null', !!messageKey && messageKey($('n')) === null);
  const expr = /getAttribute\('data-legacy-message-id'\)\s*\|\|\s*messageIdHex\(/g;
  assert('the legacy-or-hex key expression is written once (in messageKey)', (src.match(expr) || []).length === 1, (src.match(expr) || []).length);
  for (const n of ['getBannerSenderEl', 'getThreadMessageIds']) {
    assert(`${n} keys messages via messageKey()`, /messageKey\(/.test(extractFunction(src, n)));
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
