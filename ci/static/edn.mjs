// The EDN that crapper and mutator write (#743): maps, vectors, strings, numbers, nil, true, false and keywords, a
// keyword read as its name; anything else throws, so a shape no adapter reads is never taken for an empty one.

const DELIMITER = /[\s,{}[\]()"\\;]/;
const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const ESCAPES = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' };

/** One EDN value from `text`, whole. @param {string} text @returns {unknown} */
export function parseEdn(text) {
  const src = String(text);
  let at = 0;
  const fail = (what) => {
    throw new Error(`not the EDN this reads: ${what} at ${at}`);
  };
  const skip = () => {
    while (at < src.length && /[\s,]/.test(src[at])) at += 1;
  };
  const token = () => {
    const start = at;
    while (at < src.length && !DELIMITER.test(src[at])) at += 1;
    return src.slice(start, at);
  };
  const string = () => {
    let out = '';
    for (at += 1; at < src.length; at += 1) {
      const ch = src[at];
      if (ch === '"') {
        at += 1;
        return out;
      }
      if (ch === '\\') {
        at += 1;
        if (src[at] === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(at + 1, at + 5))) {
          out += String.fromCharCode(parseInt(src.slice(at + 1, at + 5), 16));
          at += 4;
        } else if (Object.hasOwn(ESCAPES, src[at] ?? '')) out += ESCAPES[src[at]];
        else fail('an unknown string escape');
      } else out += ch;
    }
    return fail('an unterminated string');
  };
  const collection = (close, add) => {
    at += 1;
    for (;;) {
      skip();
      if (at >= src.length) fail(`no closing ${close}`);
      if (src[at] === close) {
        at += 1;
        return;
      }
      add();
    }
  };
  const value = () => {
    skip();
    if (at >= src.length) fail('no value');
    const ch = src[at];
    if (ch === '"') return string();
    if (ch === '[') {
      const list = [];
      collection(']', () => list.push(value()));
      return list;
    }
    if (ch === '{') {
      const map = Object.create(null);
      collection('}', () => {
        const key = value();
        if (typeof key !== 'string') fail('a map key that is not a keyword or a string');
        if (Object.hasOwn(map, key)) fail(`the key ${JSON.stringify(key)} twice`);
        map[key] = value();
      });
      return map;
    }
    if (ch === ':') {
      at += 1;
      const name = token();
      return name || fail('an empty keyword');
    }
    const word = token();
    if (word === 'nil') return null;
    if (word === 'true' || word === 'false') return word === 'true';
    if (NUMBER.test(word)) return Number(word);
    return fail(word ? `the symbol ${JSON.stringify(word.slice(0, 40))}` : `the character ${JSON.stringify(ch)}`);
  };
  const out = value();
  skip();
  if (at < src.length) fail('more after the value');
  return out;
}
