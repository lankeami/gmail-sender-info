/**
 * Assertions for the print-view parse under Gmail's Trusted Types enforcement (issue #81, track A).
 *
 * Gmail enforces Trusted Types in the page main world, and src/page-fetch.js
 * runs there (manifest `world: MAIN`). A plain string passed to
 * `DOMParser.prototype.parseFromString` throws
 * `TypeError: This document requires TrustedHTML assignment`, so
 * parsePrintViewParticipants() must route the print-view HTML through a
 * Trusted Types policy before the inert DOMParser parse.
 *
 * Contract under test (src/page-fetch.js):
 *   - a `gsi-print-view` policy (identity createHTML) is created lazily, once,
 *     and reused for every later parse
 *   - with `window.trustedTypes` absent, the plain string is passed (no policy)
 *   - when `createPolicy` throws, fetchThreadParticipants rejects and the HTML
 *     is never handed to DOMParser as a plain string (fail closed, chip hidden)
 *   - (audit, step 3) page-fetch.js has no other MAIN-world HTML sink: no
 *     innerHTML, outerHTML, insertAdjacentHTML or document.write, and every
 *     DOMParser parse takes its input from toPrintViewHTML(). The audit scans
 *     comment-stripped source and is self-checked against planted sinks.
 *
 * The sandbox's DOMParser stub enforces Trusted Types like Gmail does: it
 * throws on plain strings and accepts only values made by the
 * `window.trustedTypes.createPolicy` stub, which it unwraps and hands to
 * jsdom's real DOMParser.
 *
 * Run: node tests/print-view-trusted-types.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const pfSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'page-fetch.js'), 'utf8');

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

const TT_ERROR = 'This document requires TrustedHTML assignment';

/**
 * Load page-fetch.js in a sandbox.
 * @param {object} opts
 * @param {'enforced'|'absent'|'throws'} opts.trustedTypes
 *   enforced: trustedTypes.createPolicy works and DOMParser rejects plain strings
 *   absent:   window.trustedTypes is undefined and DOMParser accepts plain strings
 *   throws:   createPolicy throws and DOMParser rejects plain strings
 * @param {string} [opts.html] body returned by the stubbed fetch
 */
function load({ trustedTypes, html = '' }) {
  const { window: domWin } = new JSDOM('<!doctype html><html><body></body></html>');
  const RealDOMParser = domWin.DOMParser;

  const policyCalls = [];      // [name, rules] per createPolicy call
  const parseInputs = [];      // { kind: 'trusted'|'string'|'other', value }
  const trustedValues = new WeakSet();
  const enforce = trustedTypes !== 'absent';

  class TrustedHTML {
    constructor(value) { this._value = value; trustedValues.add(this); }
    toString() { return this._value; }
  }

  class StubDOMParser {
    parseFromString(input, type) {
      if (typeof input === 'string') {
        parseInputs.push({ kind: 'string', value: input });
        if (enforce) throw new TypeError(TT_ERROR);
        return new RealDOMParser().parseFromString(input, type);
      }
      if (input && typeof input === 'object' && trustedValues.has(input)) {
        parseInputs.push({ kind: 'trusted', value: input._value });
        return new RealDOMParser().parseFromString(input._value, type);
      }
      parseInputs.push({ kind: 'other', value: String(input) });
      if (enforce) throw new TypeError(TT_ERROR);
      return new RealDOMParser().parseFromString(String(input), type);
    }
  }

  let trustedTypesObj;
  if (trustedTypes === 'enforced') {
    trustedTypesObj = {
      createPolicy(name, rules) {
        policyCalls.push([name, rules]);
        return {
          name,
          createHTML: (s, ...args) => new TrustedHTML(rules.createHTML(s, ...args)),
        };
      },
    };
  } else if (trustedTypes === 'throws') {
    trustedTypesObj = {
      createPolicy(name, rules) {
        policyCalls.push([name, rules]);
        throw new TypeError(`Policy "${name}" disallowed.`);
      },
    };
  }

  const fetchCalls = [];
  // The sandbox global IS window, so `window.X` and bare `X` resolve the same.
  const sandbox = {
    location: { origin: 'https://mail.google.com', pathname: '/mail/u/0/' },
    addEventListener: () => {},
    postMessage: () => {},
    GLOBALS: [null, 'abc123def0'],
    document: domWin.document,
    DOMParser: StubDOMParser,
    console, URL, setTimeout, clearTimeout,
    fetch: async (url) => { fetchCalls.push(url); return { ok: true, status: 200, text: async () => html }; },
  };
  if (trustedTypesObj) sandbox.trustedTypes = trustedTypesObj;
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(pfSrc, ctx);
  return {
    parse: typeof ctx.parsePrintViewParticipants === 'function' ? ctx.parsePrintViewParticipants : null,
    fetchParticipants: typeof ctx.fetchThreadParticipants === 'function' ? ctx.fetchThreadParticipants : null,
    policyCalls, parseInputs, fetchCalls,
    // typeof a name as seen by another script in the same (page) global scope
    pageTypeof: (name) => vm.runInContext(`typeof ${name}`, ctx),
  };
}

function messageTable(fromName, fromEmail, to, cc) {
  return [
    '<table class="message"><tr>',
    `<td><font size=-1><b>${fromName}</b> &lt;${fromEmail}&gt;</font></td>`,
    '<td align=right><font size=-1>Mon, Dec 28, 2026 at 10:15 AM</font></td></tr>',
    `<tr><td colspan=2><font size=-1 class="recipient"><div>To: ${to}</div>${cc ? `<div>Cc: ${cc}</div>` : ''}</font></td></tr>`,
    '<tr><td colspan=2><table><tr><td><div>From: Mallory &lt;mallory@evil.example&gt;</div></td></tr></table></td></tr>',
    '</table>',
  ].join('\n');
}

const PAGE = '<html><body><div class="bodycontainer">' + [
  messageTable('Alice Smith', 'Alice@Acme.com', 'Bob Jones &lt;bob@globex.com&gt;', 'carol@initech.com'),
  messageTable('Bob Jones', 'bob@globex.com', 'Alice Smith &lt;alice@acme.com&gt;'),
].join('\n<hr>\n') + '</div></body></html>';

const THREAD_ID = 'thread-f:1852000000000000001';

function summarize(messages) {
  return Array.from(messages || []).map(m => ({
    from: m.from && m.from.email,
    to: (m.to || []).map(r => r.email),
    cc: (m.cc || []).map(r => r.email),
  }));
}

const EXPECTED = JSON.stringify([
  { from: 'alice@acme.com', to: ['bob@globex.com'], cc: ['carol@initech.com'] },
  { from: 'bob@globex.com', to: ['alice@acme.com'], cc: [] },
]);

/**
 * Remove block and line comments so doc text that names a sink is not flagged.
 * Line comments are matched only at line start or after whitespace, so `//`
 * inside URL strings (https://...) is kept.
 * @param {string} src
 * @returns {string}
 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(line => line.replace(/(^|\s)\/\/.*$/, '$1'))
    .join('\n');
}

const SINK_RE = /innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser/g;

/**
 * List every HTML sink in `src` that is not routed through the gsi-print-view
 * policy. A `DOMParser` hit is allowed only as
 * `new DOMParser().parseFromString(toPrintViewHTML(...)`. Any innerHTML,
 * outerHTML, insertAdjacentHTML or document.write is a violation.
 * @param {string} src
 * @returns {{violations: string[], parses: number}}
 */
function auditSinks(src) {
  const code = stripComments(src);
  const violations = [];
  let parses = 0;
  let m;
  SINK_RE.lastIndex = 0;
  while ((m = SINK_RE.exec(code))) {
    const lineNo = code.slice(0, m.index).split('\n').length;
    const line = code.split('\n')[lineNo - 1].trim();
    if (m[0] === 'DOMParser' &&
        /new\s+DOMParser\(\)\s*\.parseFromString\(\s*toPrintViewHTML\(/.test(code.slice(m.index - 4, m.index + 120))) {
      parses++;
      continue;
    }
    violations.push(`${m[0]} at line ${lineNo}: ${line}`);
  }
  return { violations, parses };
}

function runSinkAudit() {
  console.log('\n-- audit: no other MAIN-world HTML sink in src/page-fetch.js --');
  const { violations, parses } = auditSinks(pfSrc);
  assert('every HTML sink in page-fetch.js is policy-routed', violations.length === 0, violations);
  assert('the print-view DOMParser parse is the one policy-routed sink', parses === 1, parses);

  const policyCreates = (stripComments(pfSrc).match(/createPolicy\(/g) || []).length;
  assert('createPolicy appears exactly once (single gsi-print-view policy)', policyCreates === 1, policyCreates);

  // Self-check: the audit must flag each kind of unrouted sink.
  const planted = {
    innerHTML: 'el.innerHTML = html;',
    outerHTML: 'el.outerHTML = html;',
    insertAdjacentHTML: "el.insertAdjacentHTML('beforeend', html);",
    'document.write': 'document.write(html);',
    'plain DOMParser': "new DOMParser().parseFromString(html, 'text/html');",
  };
  for (const [kind, line] of Object.entries(planted)) {
    const r = auditSinks(pfSrc + '\nfunction planted() { ' + line + ' }\n');
    assert(`audit flags a planted ${kind} sink`, r.violations.length === 1, r.violations);
  }
  const commented = auditSinks(pfSrc + '\n// el.innerHTML = html;\n/* document.write(html) */\n');
  assert('audit ignores sinks named only in comments', commented.violations.length === 0, commented.violations);
}

(async () => {
  console.log('\n=== print-view parse under Trusted Types ===');

  runSinkAudit();

  // (a) + (b): enforced Trusted Types, policy created once and reused
  {
    console.log('\n-- enforced: parse succeeds through one reused gsi-print-view policy --');
    const env = load({ trustedTypes: 'enforced', html: PAGE });
    assert('parsePrintViewParticipants is defined', env.parse !== null);
    assert('fetchThreadParticipants is defined', env.fetchParticipants !== null);
    assert('no policy is created at load time (lazy)', env.policyCalls.length === 0, env.policyCalls.length);

    if (env.parse) {
      let first; let err1;
      try { first = env.parse(PAGE); } catch (e) { err1 = e && e.message; }
      assert('(a) parse does not throw under enforced Trusted Types', err1 === undefined, err1);
      assert('(a) participants parse correctly', JSON.stringify(summarize(first)) === EXPECTED, summarize(first));

      let err2;
      try { env.parse(PAGE); env.parse(PAGE); } catch (e) { err2 = e && e.message; }
      assert('(a) repeated parses do not throw', err2 === undefined, err2);
    }
    if (env.fetchParticipants) {
      let viaFetch; let fetchErr;
      try { viaFetch = await env.fetchParticipants(THREAD_ID); } catch (e) { fetchErr = e && e.message; }
      assert('(a) fetchThreadParticipants resolves under enforced Trusted Types', fetchErr === undefined, fetchErr);
      assert('(a) fetched participants parse correctly', JSON.stringify(summarize(viaFetch)) === EXPECTED, summarize(viaFetch));
    }

    assert('(b) createPolicy called exactly once across repeated parses', env.policyCalls.length === 1, env.policyCalls.length);
    assert('(b) policy is named gsi-print-view',
      env.policyCalls.length > 0 && env.policyCalls.every(([name]) => name === 'gsi-print-view'),
      env.policyCalls.map(([name]) => name));
    const rules = env.policyCalls[0] && env.policyCalls[0][1];
    assert('(b) policy createHTML is the identity function',
      !!rules && typeof rules.createHTML === 'function' && rules.createHTML('<b>x</b>') === '<b>x</b>');
    assert('every DOMParser input was a TrustedHTML value',
      env.parseInputs.length > 0 && env.parseInputs.every(i => i.kind === 'trusted'),
      env.parseInputs.map(i => i.kind));
    assert('the TrustedHTML value carried the unmodified HTML',
      env.parseInputs.length > 0 && env.parseInputs.every(i => i.kind === 'trusted' && i.value === PAGE));
  }

  // (e): the identity policy and its wrapper are not reachable from Gmail's
  // page scripts (page-fetch.js is a classic MAIN-world script, so a
  // top-level binding is visible to every script on mail.google.com).
  {
    console.log('\n-- scope: the gsi-print-view policy is not a page global --');
    const env = load({ trustedTypes: 'enforced', html: PAGE });
    if (env.parse) env.parse(PAGE);
    assert('(e) toPrintViewHTML is not reachable from page scripts', env.pageTypeof('toPrintViewHTML') === 'undefined', env.pageTypeof('toPrintViewHTML'));
    assert('(e) printViewPolicy is not reachable from page scripts', env.pageTypeof('printViewPolicy') === 'undefined', env.pageTypeof('printViewPolicy'));
    assert('(e) parsePrintViewParticipants (returns plain records) is still callable', env.pageTypeof('parsePrintViewParticipants') === 'function');
  }

  // (c): no Trusted Types API, plain string fallback
  {
    console.log('\n-- absent: window.trustedTypes undefined, plain string is passed --');
    const env = load({ trustedTypes: 'absent', html: PAGE });
    if (env.parse) {
      let out; let err;
      try { out = env.parse(PAGE); } catch (e) { err = e && e.message; }
      assert('(c) parse does not throw without window.trustedTypes', err === undefined, err);
      assert('(c) participants parse correctly', JSON.stringify(summarize(out)) === EXPECTED, summarize(out));
      assert('(c) DOMParser received the plain string',
        env.parseInputs.length === 1 && env.parseInputs[0].kind === 'string' && env.parseInputs[0].value === PAGE,
        env.parseInputs.map(i => i.kind));
    } else {
      assert('(c) parsePrintViewParticipants is defined', false);
    }
    if (env.fetchParticipants) {
      let viaFetch; let fetchErr;
      try { viaFetch = await env.fetchParticipants(THREAD_ID); } catch (e) { fetchErr = e && e.message; }
      assert('(c) fetchThreadParticipants resolves without window.trustedTypes', fetchErr === undefined, fetchErr);
      assert('(c) fetched participants parse correctly', JSON.stringify(summarize(viaFetch)) === EXPECTED, summarize(viaFetch));
    }
  }

  // (d): createPolicy throws, fail closed
  {
    console.log('\n-- throws: createPolicy throws, fetch rejects without a plain-string retry --');
    const env = load({ trustedTypes: 'throws', html: PAGE });
    if (env.fetchParticipants) {
      let resolved; let rejected = false; let errMsg;
      try { resolved = await env.fetchParticipants(THREAD_ID); } catch (e) { rejected = true; errMsg = e && e.message; }
      assert('(d) fetchThreadParticipants rejects when createPolicy throws', rejected, resolved && summarize(resolved));
      assert('(d) createPolicy was attempted with gsi-print-view',
        env.policyCalls.length >= 1 && env.policyCalls.every(([name]) => name === 'gsi-print-view'),
        env.policyCalls.map(([name]) => name));
      assert('(d) rejection is not the DOMParser Trusted Types error (no plain-string attempt)',
        rejected && errMsg !== TT_ERROR, errMsg);
      assert('(d) DOMParser never received a plain string',
        env.parseInputs.every(i => i.kind !== 'string'), env.parseInputs.map(i => i.kind));
      assert('(d) DOMParser was never called at all',
        env.parseInputs.length === 0, env.parseInputs.map(i => i.kind));

      let rejectedAgain = false;
      try { await env.fetchParticipants(THREAD_ID); } catch (_) { rejectedAgain = true; }
      assert('(d) a second fetch also rejects (no fallback on retry)', rejectedAgain);
      assert('(d) still no plain string after the second fetch',
        env.parseInputs.every(i => i.kind !== 'string'), env.parseInputs.map(i => i.kind));
    } else {
      assert('(d) fetchThreadParticipants is defined', false);
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
