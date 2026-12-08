#!/usr/bin/env node
// @ts-check
// node schedule-line.mjs --list < schedule: <deployment, - for the first> TAB <system folder> per line read, one !! line on
// stderr per tagged line unread; exit 3 with no tagged line at all.
// The one reader and writer of the dispatcher's schedule line (#2127). It imports nothing of the repository's: it is installed
// beside tw.sh and each watchdog copy.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TAG = '# #706 train dispatcher';
const NAMED = /# #706 train dispatcher, deployment ([a-z][a-z0-9-]{0,39})(?:\s|$)/;
const FIELDS = /^\s*(?:\S+\s+){5}/;
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const REDIRECT = /^(\d?)(>>|>|<)(&\d+|&-)?(.*)$/s;
// An unclosed quote runs to the end of the line.
const WORD = /(?:'[^']*'?|"(?:[^"\\]|\\[\s\S])*"?|\\[\s\S]?|[^\s'"\\])+/g;
const PART = /'([^']*)'|"((?:[^"\\]|\\[\s\S])*)"|\\([\s\S]?)|([^'"\\]+)|(['"])/g;
const SCRIPT = '/train/dispatch.sh';
const UNREAD = '!! ';

/** @param {string} line @returns {string | null} */
export const lineDeployment = (line) => NAMED.exec(line)?.[1] ?? null;

/** dispatch-cron.mjs's quote(), the shell's: bare when plain. @param {string} s */
const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

const UNREAD_MARK = Symbol('unread');
/** @param {string} why @returns {never} */
const fail = (why) => {
  throw Object.assign(new Error(why), { [UNREAD_MARK]: true });
};

/** The shell's words from `at`, quotes kept whole, up to a word that opens a comment. @param {string} text @param {number} [at] */
function wordsOf(text, at = 0) {
  const words = [];
  WORD.lastIndex = at;
  for (let m = WORD.exec(text); m && !m[0].startsWith('#'); m = WORD.exec(text)) words.push({ raw: m[0], start: m.index, end: m.index + m[0].length });
  return words;
}

/**
 * A word's value as cron, then the shell, read it: `\%` is `%` in any quote, a bare `%` cron's new line; throws what it cannot read.
 * @param {string} raw @param {string} what @returns {{ value: string, expands: boolean }}
 */
function decode(raw, what) {
  const text = raw.replace(/\\%/g, '\0');
  if (text.includes('%')) fail(`${what} holds a bare %, which cron reads as a new line`);
  let value = '';
  let expands = false;
  for (const [, single, double, escaped, bare, open] of text.matchAll(PART)) {
    if (open) fail(`${what} holds an unclosed quote`);
    if (/(?:^|[^\\])[$`]/.test(double ?? bare ?? '')) expands = true;
    value += single ?? double?.replace(/\\(["\\$`])/g, '$1') ?? escaped ?? bare;
  }
  return { value: value.replace(/\0/g, '%'), expands };
}

/**
 * @typedef {{ name: string, raw: string, value: string | null }} Assignment  value null: an expansion, known only to the shell
 * @typedef {{ deployment: string | null, schedule: string, env: string, assignments: Assignment[], script: string, system: string, log: string | null, redirections: string[] }} Read
 */

/** @param {{ raw: string }} w @returns {Assignment} */
function assignmentOf({ raw }) {
  const name = raw.slice(0, raw.indexOf('='));
  const { value, expands } = decode(raw.slice(name.length + 1), `${name}'s value`);
  return { name, raw, value: expands ? null : value };
}

/** Each as `<fd><op> <file>` or `<fd><op>&<fd>`; the log, stdout's file. @param {{ raw: string }[]} words */
function redirectionsOf(words) {
  const redirections = [];
  let log = null;
  for (let i = 0; i < words.length; i += 1) {
    const [, fd, op, dup, rest] = REDIRECT.exec(words[i].raw) ?? fail('a word after --tick that is no redirection');
    const from = fd || (op === '<' ? '0' : '1');
    if (dup && rest) fail('a redirection it does not read');
    const target = dup ? '' : decode(rest || (words[++i]?.raw ?? ''), 'a redirection').value || fail('a redirection to no file');
    redirections.push(dup ? `${from}${op}${dup}` : `${from}${op} ${target}`);
    if (target && from === '1' && op !== '<') log = target;
  }
  return { redirections, log };
}

/** The leading NAME=value words after the five time fields, their text byte for byte; throws what it cannot read. @param {string} line */
function envOf(line) {
  const fields = FIELDS.exec(line) ?? fail('no five time fields');
  const words = wordsOf(line, fields[0].length);
  const n = words.findIndex((w) => !ASSIGN.test(w.raw));
  if (n < 0) fail('no script after the five time fields and its NAME=value assignments');
  return { fields, words, n, env: n ? line.slice(words[0].start, words[n - 1].end) : '', assignments: words.slice(0, n).map(assignmentOf) };
}

/** @param {string} line @returns {Omit<Read, 'deployment'>} */
function partsOf(line) {
  const { fields, words, n, env, assignments } = envOf(line);
  const script = decode(words[n].raw, 'its script').value;
  if (!script.endsWith(SCRIPT)) fail(`the word after its NAME=value assignments is no …${SCRIPT}`);
  if (words[n + 1]?.raw !== '--tick') fail('--tick does not follow its script');
  return { schedule: fields[0].trim().split(/\s+/).join(' '), env, assignments, script, system: script.slice(0, -SCRIPT.length), ...redirectionsOf(words.slice(n + 2)) };
}

/**
 * #2127: what --install keeps of a line no reader can run: its leading NAME=value, or nothing where it has none; null where
 * they cannot be told apart, which --install refuses to replace. @param {string} line
 * @returns {{ env: string, assignments: Assignment[] } | null}
 */
export function keptEnv(line) {
  try {
    const { env, assignments } = envOf(line);
    return { env, assignments };
  } catch {
    return /^[A-Za-z_]\w*=/.test(line.trimStart().split(/\s+/)[5] ?? '') ? null : { env: '', assignments: [] };
  }
}

/**
 * A `#706` line: null for none, or one commented out; `{ unread }` for one no reader can run. After the five time fields, each
 * leading NAME=value is `env`, kept byte for byte; then the script, its `--tick`, and its redirections.
 * @param {string} line @returns {Read | { deployment: string | null, unread: string } | null}
 */
export function readScheduleLine(line) {
  if (!line.includes(TAG) || /^\s*#/.test(line)) return null;
  const deployment = lineDeployment(line);
  if (line.startsWith(UNREAD)) return { deployment, unread: line.slice(UNREAD.length, line.indexOf(TAG)).trim() };
  try {
    return { deployment, ...partsOf(line) };
  } catch (error) {
    if (error instanceof Error && UNREAD_MARK in error) return { deployment, unread: error.message };
    throw error;
  }
}

/** The line with each assignment's value as `…`: every message that names a line prints this. @param {string} line */
export function masked(line) {
  let out = '';
  let at = 0;
  for (const w of wordsOf(line).filter((x) => ASSIGN.test(x.raw))) {
    out += `${line.slice(at, w.start)}${w.raw.slice(0, w.raw.indexOf('=') + 1)}…`;
    at = w.end;
  }
  return out + line.slice(at);
}

/** One NAME=value written new: quoted for the shell, then its % escaped for cron, once. @param {string} name @param {string} value */
export const assignment = (name, value) => `${name}=${quote(value).replace(/%/g, '\\%')}`;

/** @param {string | null} deployment */
const tagOf = (deployment) => (deployment == null ? TAG : `${TAG}, deployment ${deployment}`);

/**
 * The line --install writes: the new words escaped for cron once, the kept `env` put between the time fields and the script as
 * it was, never escaped again.
 * @param {{ schedule: string, env?: string, script: string, log: string, deployment: string | null }} o
 */
export function scheduleLine({ schedule, env = '', script, log, deployment }) {
  const command = `${quote(script)} --tick >> ${quote(log)} 2>&1  ${tagOf(deployment)}`.replace(/%/g, '\\%');
  return `${schedule} ${env ? `${env} ` : ''}${command}`;
}

/** macOS: an agent no reader can read, as a line every reader of the schedule takes for unread. @param {string} why @param {string | null} deployment */
export const unreadLine = (why, deployment) => `${UNREAD}${why}  ${tagOf(deployment)}`;

/** @param {string} line @param {string} why */
const unreadRow = (line, why) => `${UNREAD}${line.startsWith(UNREAD) ? why : `${masked(line.trim())}: ${why}`}; its script must follow the five time fields and any NAME=value: run dispatch.sh --install from its checkout`;

/** @param {string} text @returns {{ rows: string[], unread: string[] }} */
export function listOf(text) {
  const rows = [];
  const unread = [];
  for (const line of String(text).split('\n')) {
    const r = readScheduleLine(line);
    if (r && 'unread' in r) unread.push(unreadRow(line, r.unread));
    else if (r && 'system' in r) rows.push(`${r.deployment ?? '-'}\t${r.system}`);
  }
  return { rows, unread };
}

if (process.argv[2] === '--list' && process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { rows, unread } = listOf(fs.readFileSync(0, 'utf8'));
  for (const u of unread) process.stderr.write(`${u}\n`);
  for (const r of rows) process.stdout.write(`${r}\n`);
  process.exitCode = rows.length || unread.length ? 0 : 3;
}
