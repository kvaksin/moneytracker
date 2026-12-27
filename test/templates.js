/** Finds every template literal in JavaScript source: [{ at, tag, parts }]. Used to check translations. */
export function templates(src) {
  const found = [];
  let i = 0;
  const code = (untilBrace) => {
    let depth = 0, last = '';
    while (i < src.length) {
      const c = src[i];
      if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 2; continue; }
      if (c === '/' && !/[\w)\]]/.test(last)) { // a regular expression, not a division
        let set = false;
        for (i++; set || src[i] !== '/'; i++) { if (src[i] === '\\') i++; else if (src[i] === '[') set = true; else if (src[i] === ']') set = false; }
        i++; last = ')'; continue;
      }
      if (c === "'" || c === '"') { for (i++; src[i] !== c; i++) if (src[i] === '\\') i++; i++; last = ')'; continue; }
      if (c === '`') { template(); last = ')'; continue; }
      if (c === '{') depth++;
      if (c === '}') { if (untilBrace && depth === 0) { i++; return; } depth--; }
      if (/\S/.test(c)) last = c;
      i++;
    }
  };
  const template = () => {
    const t = { at: i, tag: src.slice(i - 2, i) === 'tr', parts: [''] };
    found.push(t);
    for (i++; src[i] !== '`';) {
      if (src[i] === '\\') { t.parts[t.parts.length - 1] += src[i + 1]; i += 2; }
      else if (src[i] === '$' && src[i + 1] === '{') { i += 2; code(true); t.parts.push(''); }
      else t.parts[t.parts.length - 1] += src[i++];
    }
    i++;
  };
  code(false);
  return found;
}
