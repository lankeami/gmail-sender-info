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

module.exports = { extractFunction };
