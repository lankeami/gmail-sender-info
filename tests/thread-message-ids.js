/**
 * Assertions for getThreadMessageIds() and fetchThreadMessageHeaders() in
 * src/content.js (issue #79, spec
 * docs/superpowers/specs/2026-12-29-thread-participants-design.md).
 * Extracts both functions at runtime so the tests exercise the shipped code.
 * Run: node tests/thread-message-ids.js
 *
 * Contract:
 *
 * getThreadMessageIds(root = document)
 *   Collects message IDs usable with view=om:
 *     - every expanded [data-legacy-message-id] (the latest message is the
 *       last one in DOM order)
 *     - the thread's first message: h2.hP[data-legacy-thread-id]
 *   Returns { ids }. `ids` is newest first, deduped, at most 20.
 *   Never clicks or expands anything.
 *
 * fetchThreadMessageHeaders(ids, fetcher = fetchEmailHeaders, concurrency = 3)
 *   Calls fetcher(id) once per unique id with at most `concurrency` in flight.
 *   Resolves to [{ id, result }] in the input order. A fetcher that throws
 *   gives { error } for that id and never rejects the whole batch.
 *   (fetchEmailHeaders already dedupes in-flight requests and times out at 10s.)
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
    else if (source[i] === '}' && --depth === 0) {
      const head = source.lastIndexOf('\n', start);
      const isAsync = /async\s+$/.test(source.slice(head, start));
      return (isAsync ? 'async ' : '') + source.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced braces extracting ${name}`);
}

let passed = 0;
let failed = 0;
function assert(name, cond, detail) {
  if (cond) { console.log(`  PASS: ${name}`); passed++; }
  else { console.log(`  FAIL: ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); failed++; }
}

const factory = new Function('fetchEmailHeaders', `
  ${(src.match(/const THREAD_MESSAGE_CAP = \d+;/) || (() => { throw new Error('THREAD_MESSAGE_CAP not found in src/content.js'); })())[0]}
  ${(src.match(/const MESSAGE_CONTAINER_SEL = '[^']+';/) || (() => { throw new Error('MESSAGE_CONTAINER_SEL not found in src/content.js'); })())[0]}
  ${extractFunction(src, 'messageIdHex')}
  ${extractFunction(src, 'messageKey')}
  ${extractFunction(src, 'getThreadMessageIds')}
  ${extractFunction(src, 'fetchThreadMessageHeaders')}
  return { getThreadMessageIds, fetchThreadMessageHeaders };
`);
const { getThreadMessageIds, fetchThreadMessageHeaders } = factory(async () => ({ headers: '' }));

function dom(html) {
  return new JSDOM(`<!doctype html><html><body>${html}</body></html>`).window.document;
}

(async () => {
  console.log('getThreadMessageIds');

  {
    const doc = dom(`
      <h2 class="hP" data-legacy-thread-id="aaa0001" data-thread-perm-id="thread-f:1">Subj</h2>
      <div class="kv"><span class="gD" email="x@a.com"></span></div>
      <div data-legacy-message-id="bbb0002"></div>`);
    const r = getThreadMessageIds(doc);
    assert('latest DOM message first, then first message', JSON.stringify(r.ids) === JSON.stringify(['bbb0002', 'aaa0001']), r);
    assert('returns only ids (no olderCount)', JSON.stringify(Object.keys(r)) === '["ids"]', r);
  }

  {
    const doc = dom(`
      <h2 class="hP" data-legacy-thread-id="m1"></h2>
      <div data-legacy-message-id="m1"></div>
      <div data-legacy-message-id="m5"></div>
      <div data-legacy-message-id="m5"></div>
      <div data-legacy-message-id="m9"></div>`);
    const r = getThreadMessageIds(doc);
    assert('expanded ids newest first, deduped (thread id == first message id)',
      JSON.stringify(r.ids) === JSON.stringify(['m9', 'm5', 'm1']), r);
  }

  {
    const doc = dom('<div data-legacy-message-id="only1"></div>');
    const r = getThreadMessageIds(doc);
    assert('no h2.hP: just the DOM ids', JSON.stringify(r.ids) === JSON.stringify(['only1']), r);
  }

  {
    const doc = dom('<h2 class="hP" data-legacy-thread-id="t1"></h2><div data-legacy-message-id=""></div>');
    const r = getThreadMessageIds(doc);
    assert('empty attribute ignored; thread id alone', JSON.stringify(r.ids) === JSON.stringify(['t1']), r);
  }

  {
    const doc = dom('<p>nothing</p>');
    const r = getThreadMessageIds(doc);
    assert('no ids at all', Array.isArray(r.ids) && r.ids.length === 0, r);
  }

  {
    let html = '<h2 class="hP" data-legacy-thread-id="first"></h2>';
    for (let i = 1; i <= 25; i++) html += `<div data-legacy-message-id="m${i}"></div>`;
    const r = getThreadMessageIds(dom(html));
    assert('capped at 20', r.ids.length === 20, r.ids.length);
    assert('keeps the latest 19 (m25..m7) plus the first message', r.ids[0] === 'm25' && r.ids[18] === 'm7' && r.ids[19] === 'first', r.ids);
    assert('capped result has no olderCount field', !('olderCount' in r), r.olderCount);
  }

  {
    // Review round 1: the first message must survive the cap even when 20+
    // messages are expanded, so the opener's auth is always fetched.
    let html = '<h2 class="hP" data-legacy-thread-id="first"></h2>';
    for (let i = 1; i <= 20; i++) html += `<div data-legacy-message-id="m${i}"></div>`;
    const r = getThreadMessageIds(dom(html));
    assert('exactly 20 expanded: first message still included', r.ids.length === 20 && r.ids.includes('first'), r.ids);
  }

  {
    // Thread id equals the oldest expanded message id: counted once, kept.
    let html = '<h2 class="hP" data-legacy-thread-id="m1"></h2>';
    for (let i = 1; i <= 25; i++) html += `<div data-legacy-message-id="m${i}"></div>`;
    const r = getThreadMessageIds(dom(html));
    assert('first message (== oldest expanded id) kept once under the cap',
      r.ids.length === 20 && r.ids[19] === 'm1' && r.ids.filter(x => x === 'm1').length === 1, r.ids);
  }

  {
    let html = '';
    for (let i = 1; i <= 25; i++) html += `<div data-legacy-message-id="m${i}"></div>`;
    const r = getThreadMessageIds(dom(html));
    assert('no thread id: full 20 slots go to the latest messages', r.ids.length === 20 && r.ids[19] === 'm6', r.ids);
  }

  {
    const doc = dom('<div data-legacy-message-id="z1"></div>');
    const before = doc.body.innerHTML;
    const clicks = [];
    doc.addEventListener('click', (e) => clicks.push(e.target));
    getThreadMessageIds(doc);
    assert('never clicks or mutates the DOM', clicks.length === 0 && doc.body.innerHTML === before);
  }

  {
    // An expanded message with only data-message-id ("#msg-f:<decimal>") is
    // emitted as its hex id, the key getBannerSenderEl looks up
    // (messageIdHex), so a sent-by-you confirmation can reach it.
    const DEC = '1785000000000000099';
    const doc = dom(`
      <h2 class="hP" data-legacy-thread-id="aaa0001">Subj</h2>
      <div data-legacy-message-id="bbb0002"></div>
      <div data-message-id="#msg-f:${DEC}"></div>`);
    const { ids } = getThreadMessageIds(doc);
    assert('data-message-id-only message is emitted as hex', ids.includes(BigInt(DEC).toString(16)), ids);
    assert('it is newest (last in DOM order)', ids[0] === BigInt(DEC).toString(16), ids);
    const both = dom(`<div data-legacy-message-id="18c0000000000003" data-message-id="#msg-f:${BigInt('0x18c0000000000003').toString()}"></div>`);
    assert('an element with both ids is emitted once', getThreadMessageIds(both).ids.length === 1, getThreadMessageIds(both).ids);
  }

  console.log('fetchThreadMessageHeaders');

  {
    let inFlight = 0;
    let maxInFlight = 0;
    const calls = [];
    const fetcher = (id) => {
      calls.push(id);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) => setTimeout(() => { inFlight--; resolve({ headers: `H-${id}` }); }, 5));
    };
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const out = await fetchThreadMessageHeaders(ids, fetcher);
    assert('default concurrency is 3', maxInFlight === 3, maxInFlight);
    assert('one fetch per id', calls.length === 7, calls);
    assert('results in input order', JSON.stringify(out.map(o => o.id)) === JSON.stringify(ids), out);
    assert('result carries fetcher output', out[3].result.headers === 'H-d', out[3]);
  }

  {
    const calls = [];
    const fetcher = async (id) => { calls.push(id); return { headers: id }; };
    const out = await fetchThreadMessageHeaders(['a', 'b', 'a', 'c', 'b'], fetcher);
    assert('duplicate ids fetched once', JSON.stringify(calls) === JSON.stringify(['a', 'b', 'c']), calls);
    assert('duplicates removed from output', out.length === 3, out);
  }

  {
    const fetcher = async (id) => {
      if (id === 'bad') throw new Error('boom');
      if (id === 'slow') return { error: 'timeout' };
      return { headers: id };
    };
    const out = await fetchThreadMessageHeaders(['ok', 'bad', 'slow'], fetcher);
    assert('throwing fetcher gives { error } for that id', out[1].result && out[1].result.error === 'boom', out[1]);
    assert('timeout result passes through', out[2].result.error === 'timeout', out[2]);
    assert('other ids unaffected', out[0].result.headers === 'ok', out[0]);
  }

  {
    let maxInFlight = 0;
    let inFlight = 0;
    const fetcher = (id) => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((r) => setTimeout(() => { inFlight--; r({ headers: id }); }, 2));
    };
    await fetchThreadMessageHeaders(['a', 'b', 'c', 'd'], fetcher, 1);
    assert('custom concurrency honored', maxInFlight === 1, maxInFlight);
    const empty = await fetchThreadMessageHeaders([], fetcher);
    assert('empty list resolves to []', Array.isArray(empty) && empty.length === 0);
  }

  {
    const idx = src.indexOf('function fetchEmailHeaders(');
    const body = extractFunction(src, 'fetchEmailHeaders');
    assert('fetchEmailHeaders keeps a 10s timeout', idx !== -1 && /10000/.test(body));
    assert('fetchEmailHeaders keeps in-flight dedupe', /pendingHeaderFetches\.has\(messageId\)/.test(body));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
