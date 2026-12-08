// @ts-check
// The one reading of "a wait that finds itself": the lane watch (#1585), the command guard, the brief check and the
// dispatcher (#1586) read it. A command it cannot parse passes.

/** @typedef {{ value: string, expands: boolean }} Word */
/** @typedef {{ t: 'word', value: string, expands: boolean } | { t: 'op', value: string } | { t: 'redir', value: string }} Token */
/** @typedef {{ pattern: string | null, expands: boolean, full: boolean, exact: boolean, caseless: boolean, ancestors: boolean, inverse: boolean }} Probe */
/** @typedef {{ compound: boolean, probes: Probe[] }} Scan */

/** @param {string} why */
const unparsed = (why) => Object.assign(new Error(why), { unparsed: true });

const SPACE = /[ \t\r]/;
const OPERATOR = /[;&|()\n]/;
const SPECIAL = /[A-Za-z_{@*#?0-9!$-]/;

/** @param {string} text @param {number} start @returns {number} the index of the `)` closing the `(` before start */
function closingParen(text, start) {
  let depth = 1;
  for (let j = start; j < text.length; j++) {
    const c = text[j];
    if (c === '\\') j++;
    else if (c === "'") j = closingOf(text, j + 1, "'");
    else if (c === '"') j = closingOf(text, j + 1, '"');
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return j;
  }
  throw unparsed('an unclosed (');
}

/** @param {string} text @param {number} start @param {string} quote */
function closingOf(text, start, quote) {
  for (let j = start; j < text.length; j++) {
    if (text[j] === '\\' && quote !== "'") j++;
    else if (text[j] === quote) return j;
  }
  throw unparsed(`an unclosed ${quote}`);
}

/** A `$(…)` or a backtick at i, its text kept for a scan of its own. @param {{ text: string, subs: string[] }} s @param {number} i @returns {number} where it ends */
function substitution(s, i) {
  if (s.text[i] === '`') {
    const end = closingOf(s.text, i + 1, '`');
    s.subs.push(s.text.slice(i + 1, end).replace(/\\`/g, '`'));
    return end + 1;
  }
  const end = closingParen(s.text, i + 2);
  s.subs.push(s.text.slice(i + 2, end));
  return end + 1;
}

/** @param {string} text @param {number} i */
const startsSub = (text, i) => text[i] === '`' || (text[i] === '$' && text[i + 1] === '(');

/** @param {any} s @param {number} i @returns {number} */
function doubleQuoted(s, i) {
  let j = i;
  while (j < s.text.length && s.text[j] !== '"') {
    const c = s.text[j];
    if (c === '\\' && '"\\$`\n'.includes(s.text[j + 1] ?? '')) {
      s.add(s.text[j + 1]);
      j += 2;
    } else if (startsSub(s.text, j)) {
      s.expand();
      j = substitution(s, j);
    } else {
      if (c === '$' && SPECIAL.test(s.text[j + 1] ?? '')) s.expand();
      s.add(c);
      j++;
    }
  }
  if (j >= s.text.length) throw unparsed('an unclosed "');
  return j + 1;
}

/** @param {any} s @param {number} i @returns {number} */
function redirection(s, i) {
  if (s.word && /^\d+$/.test(s.word.value)) s.word = null;
  else s.flush();
  const op = /^(?:&>>?|<<-?|<>|[<>]&-?|>>|>\||[<>])/.exec(s.text.slice(i))?.[0] ?? s.text[i];
  s.tokens.push({ t: 'redir', value: op });
  return i + op.length;
}

/** @param {any} s @param {number} i @returns {number} */
function operator(s, i) {
  s.flush();
  const op = /^(?:&&|\|\||\|&|;;|[;&|()\n])/.exec(s.text.slice(i))?.[0] ?? s.text[i];
  s.tokens.push({ t: 'op', value: op });
  return i + op.length;
}

/** @param {any} s @param {number} i @returns {number} */
function unquoted(s, i) {
  const c = s.text[i];
  if (c === '\\') {
    if (s.text[i + 1] !== '\n') s.add(s.text[i + 1] ?? '');
    return i + 2;
  }
  if (startsSub(s.text, i)) {
    s.expand();
    return substitution(s, i);
  }
  if (c === '$' && SPECIAL.test(s.text[i + 1] ?? '')) s.expand();
  s.add(c);
  return i + 1;
}

/** @param {any} s @param {number} i @returns {number} */
function step(s, i) {
  const c = s.text[i];
  if (SPACE.test(c)) {
    s.flush();
    return i + 1;
  }
  if (c === '#' && !s.word) return s.text.indexOf('\n', i) < 0 ? s.text.length : s.text.indexOf('\n', i);
  if (c === "'") {
    const end = closingOf(s.text, i + 1, "'");
    s.add(s.text.slice(i + 1, end));
    return end + 1;
  }
  if (c === '"') {
    s.add('');
    return doubleQuoted(s, i + 1);
  }
  if (c === '<' || c === '>' || (c === '&' && s.text[i + 1] === '>')) return redirection(s, i);
  if (OPERATOR.test(c)) return operator(s, i);
  return unquoted(s, i);
}

/** The shell's words and operators; a quote left open throws. @param {string} text */
function lex(text) {
  /** @type {any} */
  const s = { text, tokens: /** @type {Token[]} */ ([]), subs: /** @type {string[]} */ ([]), word: /** @type {Word | null} */ (null) };
  const word = () => (s.word ??= { value: '', expands: false });
  s.add = (/** @type {string} */ v) => {
    word().value += v;
  };
  s.expand = () => {
    word().expands = true;
  };
  s.flush = () => {
    if (s.word) s.tokens.push({ t: 'word', ...s.word });
    s.word = null;
  };
  let i = 0;
  while (i < text.length) i = step(s, i);
  s.flush();
  return { tokens: s.tokens, subs: s.subs };
}

/** The simple commands' words, each redirection's target dropped. @param {Token[]} tokens @returns {Word[][]} */
function commandsOf(tokens) {
  /** @type {Word[][]} */
  const out = [[]];
  let target = false;
  for (const t of tokens) {
    if (t.t === 'op') out.push([]);
    else if (t.t === 'redir') target = true;
    else if (target) target = false;
    else out[out.length - 1].push({ value: t.value, expands: t.expands });
  }
  return out.filter((c) => c.length);
}

const PREFIX = new Set(['until', 'while', 'if', 'then', 'else', 'elif', 'do', '{', '!', 'time']);
const NO_COMMAND = new Set(['for', 'select', 'case', 'esac', 'in', 'done', 'fi', '}', 'function', '[[', ']]']);
const COMPOUND_WORDS = new Set(['until', 'while', 'for', 'if', 'case', 'select', '{']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'nice', 'timeout', 'stdbuf', 'setsid']);
/** @type {Record<string, string>} each wrapper's short options that take the next word (`sudo -u andy`, `timeout -s KILL`) */
const WRAPPER_VALUE = { sudo: 'ugCDhprtUTR', timeout: 'sk', nice: 'n', env: 'uC', stdbuf: 'ioe', exec: 'a' };
/** their long options that take the next word (`timeout --signal KILL`) */
const WRAPPER_LONG_VALUE = new Set(['--signal', '--kill-after', '--user', '--group', '--unset', '--chdir', '--adjustment', '--prompt', '--close-from', '--host', '--role', '--type', '--other-user', '--command-timeout', '--input', '--output', '--error']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
/** @param {Word} w */
const base = (w) => w.value.slice(w.value.lastIndexOf('/') + 1);

/** Whether a short cluster's value is the next word: its first value letter is its last (`-Eu andy`, never `-k5s`). @param {string} letters @param {string} w */
const valueNext = (letters, w) => [...w.slice(1)].findIndex((c) => letters.includes(c)) === w.length - 2;
/** How many words a wrapper's option or duration takes, 0 when the word is neither. @param {string | null} wrapper @param {string} w */
const wrapperWords = (wrapper, w) => (!wrapper || !/^-|^\d+(?:\.\d+)?[smhd]?$/.test(w) ? 0 : (/^-[^-]/.test(w) && valueNext(WRAPPER_VALUE[wrapper] ?? '', w)) || WRAPPER_LONG_VALUE.has(w) ? 2 : 1);

/** The words from the command's own name on: keywords, assignments and wrappers (with their options) skipped. @param {Word[]} words */
function fromName(words) {
  let k = 0;
  while (k < words.length && PREFIX.has(words[k].value)) k++;
  if (k >= words.length || NO_COMMAND.has(words[k].value)) return [];
  /** @type {string | null} */
  let wrapper = null;
  while (k < words.length) {
    const w = words[k].value;
    const skip = WRAPPERS.has(base(words[k])) || ASSIGNMENT.test(w) ? 1 : wrapperWords(wrapper, w);
    if (!skip) break;
    if (WRAPPERS.has(base(words[k]))) wrapper = base(words[k]);
    k += skip;
  }
  return words.slice(k);
}

/** @type {Record<string, 'full' | 'exact' | 'caseless' | 'ancestors' | 'inverse'>} */
const SHORT = { f: 'full', x: 'exact', i: 'caseless', A: 'ancestors', v: 'inverse' };
/** @type {Record<string, 'full' | 'exact' | 'caseless' | 'ancestors' | 'inverse'>} */
const LONG = { full: 'full', exact: 'exact', 'ignore-case': 'caseless', 'ignore-ancestors': 'ancestors', inverse: 'inverse' };
const SHORT_ARG = new Set(['d', 'g', 'G', 'P', 's', 't', 'u', 'U', 'F', 'r', 'O']);
const LONG_ARG = new Set(['delimiter', 'pgroup', 'group', 'parent', 'session', 'terminal', 'euid', 'uid', 'pidfile', 'signal', 'runstates', 'ns', 'nslist', 'cgroup', 'env', 'older']);
const SIGNAL = /^-(\d+|[A-Z][A-Z0-9+-]*)$/;

/** @param {Probe} p @param {string} cluster @returns {boolean} whether the next word is this option's value */
function shortOptions(p, cluster) {
  for (let j = 0; j < cluster.length; j++) {
    const c = cluster[j];
    if (SHORT[c]) p[SHORT[c]] = true;
    else if (SHORT_ARG.has(c)) return j === cluster.length - 1;
  }
  return false;
}

/** @param {Probe} p @param {string} option @returns {boolean} whether the next word is its value */
function longOption(p, option) {
  const [name, value] = option.split(/=(.*)/s);
  if (LONG[name]) p[LONG[name]] = true;
  return LONG_ARG.has(name) && value === undefined;
}

/** A pgrep's or pkill's options and pattern, procps-ng's. @param {string} name @param {Word[]} args @returns {Probe} */
function probeOf(name, args) {
  /** @type {Probe} */
  const p = { pattern: null, expands: false, full: false, exact: false, caseless: false, ancestors: false, inverse: false };
  let options = true;
  for (let k = 0; k < args.length; k++) {
    const w = args[k].value;
    if (!options || !w.startsWith('-') || w === '-') {
      p.pattern = w;
      p.expands = args[k].expands;
      return p;
    }
    if (w === '--') options = false;
    else if (name === 'pkill' && SIGNAL.test(w) && !(w.length === 2 && (SHORT[w[1]] || SHORT_ARG.has(w[1])))) continue;
    else if (w.startsWith('--') ? longOption(p, w.slice(2)) : shortOptions(p, w.slice(1))) k++;
  }
  return p;
}

/** A shell's `-c` script, or null. @param {Word[]} args */
function scriptOf(args) {
  let c = false;
  for (const w of args) {
    if (/^[-+]/.test(w.value)) c ||= /^-[a-z]*c/.test(w.value);
    else return c ? w.value : null;
  }
  return null;
}

/** @param {Word[]} words @param {number} depth @returns {Scan} */
function commandScan(words, depth) {
  const [name, ...args] = fromName(words);
  if (!name) return { compound: false, probes: [] };
  const n = base(name);
  if (n === 'pgrep' || n === 'pkill') return { compound: false, probes: [probeOf(n, args)] };
  if (n === 'eval') return scan(args.map((w) => w.value).join(' '), depth + 1);
  const script = SHELLS.has(n) ? scriptOf(args) : null;
  return script == null ? { compound: false, probes: [] } : scan(script, depth + 1);
}

/** @param {Scan[]} scans @param {boolean} compound @returns {Scan} */
const merged = (scans, compound) => ({ compound: compound || scans.some((x) => x.compound), probes: scans.flatMap((x) => x.probes) });

/** @param {string} text @param {number} [depth] @returns {Scan} */
function scan(text, depth = 0) {
  if (depth > 8) throw unparsed('nested too deep');
  const { tokens, subs } = lex(text);
  const commands = commandsOf(tokens);
  const compound = subs.length > 0 || tokens.some((/** @type {Token} */ t) => t.t === 'op') || commands.some((c) => COMPOUND_WORDS.has(c[0].value));
  return merged([...commands.map((c) => commandScan(c, depth)), ...subs.map((/** @type {string} */ sub) => scan(sub, depth + 1))], compound);
}

/** @type {Record<string, string>} */
const POSIX_CLASSES = { alpha: 'a-zA-Z', digit: '0-9', alnum: 'a-zA-Z0-9', upper: 'A-Z', lower: 'a-z', space: '\\s', blank: ' \\t', xdigit: '0-9A-Fa-f' };

/** A probe's ERE as JavaScript's, or null when it is none. @param {Probe} p */
function regexOf(p) {
  const source = String(p.pattern).replace(/\[:([a-z]+):\]/g, (m, /** @type {string} */ name) => POSIX_CLASSES[name] ?? m);
  try {
    return new RegExp(p.exact ? `^(?:${source})$` : source, p.caseless ? 'i' : ''); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- the pattern pgrep itself runs, from a command of this machine's own session, never a request's input
  } catch {
    return null;
  }
}

/** Null when it cannot be parsed. @param {string} command */
function scanned(command) {
  try {
    return scan(String(command ?? ''));
  } catch (error) {
    if (/** @type {any} */ (error)?.unparsed) return null;
    throw error;
  }
}

/** @param {Probe} p */
const readable = (p) => p.full && p.pattern != null && !p.expands && !p.inverse;

/**
 * A wait loop or a compound whose `pgrep -f`/`pkill -f` pattern can match the shell that runs it, by any of its
 * alternatives, its own occurrence included; `-A`/`--ignore-ancestors` leaves that shell out. A plain query passes.
 * @param {string} command
 */
export function selfMatchingWait(command) {
  const text = String(command ?? '');
  const found = scanned(text);
  if (!found?.compound) return false;
  return found.probes.some((p) => readable(p) && !p.ancestors && Boolean(regexOf(p)?.test(text)));
}

/** The full-command patterns a command asks pgrep or pkill for, as JavaScript regexes. @param {string} command @returns {RegExp[]} */
export function pgrepPatterns(command) {
  return (scanned(command)?.probes ?? []).filter(readable).flatMap((p) => regexOf(p) ?? []);
}

const SHELL = /^(?:\S*\/)?(?:ba|z|da|k)?sh(?:\s|$)/;

/** A shell running an `until`/`while … do … sleep` loop, the dispatcher's shape. @param {string} args */
export const waitLoop = (args) => SHELL.test(args) && /\b(until|while)\b/.test(args) && /\bdo\b/.test(args) && /\bsleep\b/.test(args);
