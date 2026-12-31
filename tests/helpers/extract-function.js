/**
 * Shared source extractor for tests: returns the text of `function <name>(`
 * through its matching closing brace. Brace counting only (no string, regex
 * or comment awareness), which holds for the functions the tests extract.
 * Not a test file itself: tests/*.js runs, tests/helpers/ does not.
 */
function extractFunction(source, name, file = 'source') {
  const start = source.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`${name} not found in ${file}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`Unbalanced braces extracting ${name}`);
}

/**
 * Transitive extraction: the named functions plus every `function X(` in
 * `source` they call (directly or indirectly) and every module-level
 * upper-case constant they reference (two-space indent, as inside
 * content.js's IIFE: `  const NAME = ...;` or `  const NAME = new Set([...]);`).
 * Returns { fnNames, consts, code }: `code` holds the constants then the
 * functions, ready for `new Function(code + 'return { ... };')`.
 */
function extractTransitive(source, roots, file = 'source') {
  const fnNames = [];
  const constNames = [];
  const queue = [...roots];
  while (queue.length) {
    const name = queue.shift();
    if (fnNames.includes(name)) continue;
    fnNames.push(name);
    const body = extractFunction(source, name, file);
    for (const m of body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
      if (!fnNames.includes(m[1]) && source.includes(`function ${m[1]}(`)) queue.push(m[1]);
    }
    for (const m of body.matchAll(/\b([A-Z][A-Z0-9_]{2,})\b/g)) {
      if (!constNames.includes(m[1]) && new RegExp(`^  const ${m[1]} =`, 'm').test(source)) constNames.push(m[1]);
    }
  }
  const consts = constNames.map((c) => {
    const m = source.match(new RegExp(`^  const ${c} = (?:new Set\\(\\[[\\s\\S]*?\\]\\)|[^;]+);`, 'm'));
    if (!m) throw new Error(`const ${c} not found in ${file}`);
    return m[0].trim();
  });
  const code = `${consts.join('\n')}\n${fnNames.map(n => extractFunction(source, n, file)).join('\n')}\n`;
  return { fnNames, consts, code };
}

module.exports = { extractFunction, extractTransitive };
