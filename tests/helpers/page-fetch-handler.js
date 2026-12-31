/**
 * Shared page-fetch.js harness: runs the gsi-fetch-headers handler on an HTML
 * "Show original" page and returns the gsi-headers-result it posts, so tests
 * get the HTML-path authData exactly as page-fetch.js builds it.
 * Not a test file itself: tests/*.js runs, tests/helpers/ does not.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pfSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'page-fetch.js'), 'utf8');

/** Run page-fetch.js's gsi-fetch-headers handler on an HTML "Show original" page. */
async function runPageFetchHandler(html) {
  const listeners = [];
  const posted = [];
  const win = {
    location: { origin: 'https://mail.google.com', pathname: '/mail/u/0/' },
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    postMessage: (msg) => posted.push(msg),
  };
  win.window = win;
  const ctx = vm.createContext({
    window: win, document: { querySelector: () => null }, console, URL, setTimeout, clearTimeout,
    fetch: async () => ({ ok: true, text: async () => html }),
  });
  vm.runInContext(pfSrc, ctx);
  for (const listener of listeners) {
    await listener({ source: win, data: { type: 'gsi-fetch-headers', messageId: 'test', requestId: 1 } });
  }
  return posted.find(m => m.type === 'gsi-headers-result' && m.requestId === 1);
}

function htmlPage(headerBlock, body = 'Body text.') {
  return [
    '<html><head><title>Show original</title></head><body>',
    '<pre class="raw_message_text" id="raw_message_text">',
    headerBlock,
    '',
    body,
    '</pre>',
    '</body></html>',
  ].join('\n');
}

/** Escape text for the raw-message <pre> of htmlPage() (&, <, > and "). */
function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

module.exports = { runPageFetchHandler, htmlPage, escapeHtml };
