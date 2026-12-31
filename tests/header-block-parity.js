/**
 * The raw-path header block (content.js rawHeaderBlockOf()) and the HTML-path
 * header block (page-fetch.js extractRawHeaderBlock()) must end at the same
 * place: the first truly empty line. A whitespace-only line is folding
 * whitespace, not the end of the headers; if the two paths disagreed, a
 * sender could hide a later header (e.g. Reply-To) on one of them.
 * Run: node tests/header-block-parity.js
 */

const fs = require('fs');
const path = require('path');

const contentSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
const pageSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'page-fetch.js'), 'utf8');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) throw new Error(`${name} not found`);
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

const rawHeaderBlockOf = new Function(`${extractFunction(contentSrc, 'rawHeaderBlockOf')}\nreturn rawHeaderBlockOf;`)();
const extractRawHeaderBlock = new Function(`${extractFunction(pageSrc, 'extractRawHeaderBlock')}\nreturn extractRawHeaderBlock;`)();

// page-fetch.js strips leading whitespace and returns null for an empty block.
const htmlPath = (text) => extractRawHeaderBlock(`<html><body><pre class="raw_message_text" id="raw_message_text">${text}</pre></body></html>`) || '';
const rawPath = (text) => rawHeaderBlockOf(text).replace(/^\s+/, '');

const cases = [];
for (const eol of ['\r\n', '\n']) {
  const tag = eol === '\n' ? 'LF' : 'CRLF';
  for (const ws of [' ', '\t', ' \t ']) {
    cases.push([`whitespace-only ${JSON.stringify(ws)} line, ${tag}`,
      ['From: a@env.example', ws, 'Reply-To: x@evil.com', '', 'body'].join(eol), 'Reply-To: x@evil.com']);
  }
  cases.push([`truly empty line, ${tag}`, ['From: a@env.example', 'To: b@x.example', '', 'Reply-To: x@evil.com'].join(eol), null]);
  cases.push([`folded header continuation, ${tag}`, ['Subject: one', ' two', 'Reply-To: x@evil.com', '', 'body'].join(eol), 'Reply-To: x@evil.com']);
  cases.push([`no body, ${tag}`, ['From: a@env.example', 'Reply-To: x@evil.com'].join(eol), 'Reply-To: x@evil.com']);
}
cases.push(['mixed: CRLF whitespace-only line, LF empty line', 'A: 1\r\n \r\nB: 2\n\nC: 3', 'B: 2']);
cases.push(['mixed: LF whitespace-only line, CRLF empty line', 'A: 1\n\t\nB: 2\r\n\r\nC: 3', 'B: 2']);

console.log('Raw path and HTML path end the header block at the same place');
for (const [name, text, mustKeep] of cases) {
  const raw = rawPath(text);
  const html = htmlPath(text);
  assert(`${name}: both paths agree`, raw === html, { raw, html });
  if (mustKeep) assert(`${name}: block keeps "${mustKeep}"`, raw.includes(mustKeep), raw);
  else assert(`${name}: body after the empty line is excluded`, !raw.includes('Reply-To') && !html.includes('Reply-To'), { raw, html });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
