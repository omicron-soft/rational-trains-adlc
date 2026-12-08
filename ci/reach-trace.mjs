// The test reach trace (#1511): imported into a system lane's `node --test`, it records, per lane test file, the system's
// files its processes load, read or test, the folders they list, and every spawn whose reads it cannot follow (opaque).
// Off unless RT_TEST_REACH names the folder the records go to; off, it patches nothing.
import childProcess from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import workers from 'node:worker_threads';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
const REACH_DIR = 'RT_TEST_REACH';
const REACH_OWNER = 'RT_TEST_REACH_OWNER';
const REACH_ALIAS = 'RT_TEST_REACH_ALIAS';
const REACH_QUIET = 'RT_TEST_REACH_QUIET';
const IMPORT = `--import=${pathToFileURL(SELF).href}`;
/** git's subcommands that read no file of a tree, and those that list one: ls-files, ls-tree and grep from their folder. */
const GIT_META = new Set(['rev-parse', 'config', 'symbolic-ref', 'var', 'version', 'help', 'check-ref-format', 'rev-list', 'merge-base', 'for-each-ref', 'show-ref', 'branch', 'tag', 'remote', 'init', 'get-tar-commit-id']);
const GIT_LIST = new Set(['ls-files', 'ls-tree', 'grep', 'diff', 'status', 'show', 'archive', 'log', 'blame', 'cat-file', 'diff-tree', 'diff-index', 'diff-files', 'shortlog', 'describe']);
const GIT_HERE = new Set(['ls-files', 'ls-tree', 'grep']);
/** git's options that take the next word as their value: before the subcommand, then after it. */
const GIT_VALUED = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'];
const GIT_WORDS = ['-b', '-B', '-o', '-u', '--branch', '--origin', '--depth', '--reference', '--template', '-c', '--config', '--reason', '--separate-git-dir', '--filter', '-j', '--jobs'];
/** Tools that read no file of their working folder or their environment's paths unless an argument names it. */
const CWD_BLIND = new Set(['crontab', 'systemctl', 'tmux', 'ps', 'kill', 'pkill', 'pgrep', 'sleep', 'true', 'false', 'date', 'id', 'uname', 'hostname', 'whoami', 'nproc', 'getconf']);
/** What a child's environment may name of the checkout without handing a tool a system path to read. */
const ENV_KNOWN = new Set(['PATH', 'PWD', 'OLDPWD', 'NODE_OPTIONS', 'RT_TEST_CHECKOUT', 'INIT_CWD']);
const STUBS = 'ci/test/fixtures/bin/';
const TMP = os.tmpdir();

const raw = { appendFileSync: fs.appendFileSync, mkdirSync: fs.mkdirSync, statSync: fs.statSync, openSync: fs.openSync, readSync: fs.readSync, closeSync: fs.closeSync, realpathSync: fs.realpathSync };
/** @type {{ on: boolean, started: boolean, quiet: number, aliases: { dir: string, real: string, urls: string[] }[], file: string, owner: string, dir: string }} */
const state = (globalThis[Symbol.for('rt.test-reach')] ??= { on: false, started: false, quiet: 0, aliases: [], file: '', owner: '', dir: '' });
const seen = new Set();

/** `dir` holds a copy of the system: what is read there is recorded as the system's own (copySystem, a clone of it). */
export function alias(dir, { urls = [] } = {}) {
  if (state.on) state.aliases.push({ dir: path.resolve(dir), real: real(path.resolve(dir)), urls });
  return dir;
}

/** Runs `fn` recording nothing, its children too: a fixture's copy of the system into an alias. @template T @param {() => T} fn */
export function quiet(fn) {
  state.quiet += 1;
  try {
    return fn();
  } finally {
    state.quiet -= 1;
  }
}

const real = (p) => {
  try {
    return raw.realpathSync(p);
  } catch {
    return p;
  }
};
const ROOTS = [...new Set([ROOT, real(ROOT)])];
const aliasDirs = () => state.aliases.flatMap((a) => [a.dir, a.real]);
const bases = () => [...ROOTS, ...aliasDirs()];
const under = (base, abs) => {
  const r = path.relative(base, abs);
  return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r)) ? r : null;
};
const inRoot = (abs) => ROOTS.some((b) => under(b, abs) != null);
const inAlias = (abs) => aliasDirs().some((b) => under(b, abs) != null);
const within = (abs) => bases().some((b) => under(b, abs) != null);
/** An ancestor of the system or a copy: a tool run over it can read them. */
const holds = (abs) => bases().some((b) => under(abs, b) != null);

const absolute = (p) => {
  if (typeof p === 'string') return path.resolve(p);
  if (p instanceof URL) return p.protocol === 'file:' ? fileURLToPath(p) : null;
  if (Buffer.isBuffer(p)) return path.resolve(p.toString());
  return null;
};

/** undefined where no base holds `abs`; null for the tracer itself and in node_modules or .git. */
function fromBase(abs) {
  if (abs === SELF) return null;
  for (const b of bases()) {
    const r = under(b, abs);
    if (r == null) continue;
    const rel = r === '' ? '.' : r.split(path.sep).join('/');
    return /(?:^|\/)(?:node_modules|\.git)(?:\/|$)/.test(rel) ? null : rel;
  }
  return undefined;
}

/** A missing tail is kept on its deepest existing folder's real path: a file not there yet, through a symlinked folder (#1670). */
function realTail(abs) {
  try {
    return raw.realpathSync(abs);
  } catch {
    const dir = path.dirname(abs);
    return dir === abs ? abs : path.join(realTail(dir), path.basename(abs));
  }
}

/** The path from the system's root, posix, through a symlink into it too (#1670); null outside the root and every alias, in node_modules or .git, and for the tracer itself. */
export function where(p) {
  const abs = absolute(p);
  if (abs == null) return null;
  const rel = fromBase(abs);
  return (rel === undefined ? fromBase(realTail(abs)) : rel) ?? null;
}

function put(record) {
  raw.appendFileSync(state.file, `${JSON.stringify(record)}\n`);
}

/** @param {'f' | 'd'} kind a file read or tested, or a folder listed @param {unknown} p */
function note(kind, p, { tested = false } = {}) {
  if (!state.on || state.quiet) return;
  const rel = where(p);
  if (rel == null || (tested && rel === '.')) return;
  if (seen.has(kind + rel)) return;
  seen.add(kind + rel);
  put({ [kind]: rel });
}

/**
 * A spawn the trace cannot follow, by its first words, a temporary folder's path left out. Its test is unbounded from here,
 * so this process records nothing more and its children start untraced: the rehearsals' thousands of stand-ins cost nothing.
 */
function opaque(command) {
  if (!state.on || state.quiet) return;
  put({ o: command.split('\n')[0].replaceAll(TMP, '<tmp>').replace(/<tmp>[^\s"']*/g, '<tmp>').slice(0, 120) });
  state.on = false;
}

function wrap(object, name, before) {
  const original = object[name]; // nosemgrep: javascript.lang.security.audit.unsafe-dynamic-method -- a name from patchFs's fixed lists, never input
  if (typeof original !== 'function') return;
  replace(object, name, (...args) => {
    before(args);
    return original(...args);
  });
}

/** `object[name]` replaced by `by`, which keeps the original's properties but those `own` describes. */
function replace(object, name, by, own = {}) {
  Object.defineProperties(by, { ...Object.getOwnPropertyDescriptors(object[name]), ...own });
  object[name] = by;
}

/** Node's own promisified exec and execFile, through `run` (#1670). */
export const promised =
  (run) =>
  (...args) => {
    let settle;
    const promise = new Promise((resolve, reject) => {
      settle = (error, stdout, stderr) => (error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr }));
    });
    return Object.assign(promise, { child: run(...args, settle) });
  };

/** The folder a glob lists: its cwd and the pattern's part before the first wildcard. */
export function globDir(pattern, options) {
  const first = [pattern].flat()[0];
  if (typeof first !== 'string') return null;
  const parts = first.split('/');
  const wild = parts.findIndex((s) => /[*?[\]{}!]/.test(s));
  const fixed = parts.slice(0, wild === -1 ? parts.length - 1 : wild);
  return path.resolve(String(options?.cwd ?? process.cwd()), fixed.join('/') || '.');
}

function patchFs() {
  for (const target of [fs, fsp]) {
    for (const name of ['readFileSync', 'readFile', 'createReadStream', 'openSync', 'open', 'copyFileSync', 'copyFile', 'readlinkSync', 'readlink']) wrap(target, name, (a) => note('f', a[0]));
    for (const name of ['existsSync', 'exists', 'statSync', 'stat', 'lstatSync', 'lstat', 'accessSync', 'access', 'realpathSync', 'realpath']) wrap(target, name, (a) => note('f', a[0], { tested: true }));
    for (const name of ['readdirSync', 'readdir', 'opendirSync', 'opendir']) wrap(target, name, (a) => note('d', a[0]));
    for (const name of ['cpSync', 'cp']) wrap(target, name, (a) => note(a[2] && typeof a[2] === 'object' && a[2].recursive ? 'd' : 'f', a[0]));
    for (const name of ['globSync', 'glob']) wrap(target, name, (a) => note('d', globDir(a[0], a[1])));
  }
}

const programCache = new Map();
/** The file a command runs, found on the child's PATH as the kernel would. */
function which(file, env, cwd) {
  const name = String(file);
  if (name.includes('/')) return path.resolve(cwd, name);
  for (const d of String(env.PATH ?? '').split(path.delimiter)) {
    const p = path.join(d || '.', name);
    if (raw.statSync(p, { throwIfNoEntry: false })?.isFile()) return path.resolve(cwd, p);
  }
  return name;
}
function isNode(program) {
  if (program === process.execPath || /^node(?:js)?(?:\.exe)?$/.test(path.basename(program))) return true;
  // #1511: reading the machine's own binaries' first bytes before each spawn hung one node in fourteen at its exit (Node 24, WSL2).
  if (!path.isAbsolute(program) || /^\/(?:usr\/(?:local\/)?)?s?bin\//.test(program)) return false;
  if (!programCache.has(program)) {
    let head = '';
    try {
      const fd = raw.openSync(program, 'r');
      const buffer = Buffer.alloc(128);
      head = buffer.toString('utf8', 0, raw.readSync(fd, buffer, 0, 128, 0));
      raw.closeSync(fd);
    } catch {
      // not a file this process can read: a tool by its name alone
    }
    programCache.set(program, /^#!.*\bnode\b/.test(head));
  }
  return programCache.get(program);
}

/** Whether an argument names a path in the system or a copy of it (a word of it, an option's value, a URL an alias serves). */
function names(arg, cwd) {
  const s = String(arg);
  if (state.aliases.some((a) => a.urls.some((u) => s.includes(u)))) return true;
  return s.split(/[\s=:,'"]+/).some((w) => (w.startsWith('/') || w.startsWith('.') || w.includes('/')) && (within(path.resolve(cwd, w)) || holds(path.resolve(cwd, w))));
}

const positionals = (args, valued) => {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--') return [...out, ...args.slice(i + 1)];
    if (args[i].startsWith('-')) i += valued.includes(args[i]) ? 1 : 0;
    else out.push(args[i]);
  }
  return out;
};
const pathOf = (word, cwd) => (/^(?:\/|\.|file:\/\/)/.test(word) ? path.resolve(cwd, word.replace(/^file:\/\//, '')) : null);

/** @typedef {['f' | 'd' | 'o', unknown]} Verdict a file read, a folder listed, or the spawn opaque and its first words */

/** Verdicts recorded in their order: an opaque one ends the trace, so none after it is. @param {Verdict[]} verdicts */
function record(verdicts) {
  for (const [kind, what] of verdicts) {
    if (kind === 'o') opaque(String(what));
    else note(kind, what);
  }
}

function gitOption(call, a, b) {
  const eq = /^--(?:git-dir|work-tree)=(.*)$/.exec(a);
  if (a === '-C') call.dir = path.resolve(call.dir, b);
  else if (a === '-c') call.values.push(b);
  else if (eq || a === '--git-dir' || a === '--work-tree') call.at.push(path.resolve(call.dir, eq ? eq[1] : b));
}

export function gitCall(args, cwd, env) {
  const call = { dir: cwd, at: [env.GIT_DIR, env.GIT_WORK_TREE].filter(Boolean).map((p) => path.resolve(cwd, p)), values: [], sub: '', rest: [] };
  let i = 0;
  for (; i < args.length && args[i].startsWith('-'); i += GIT_VALUED.includes(args[i]) ? 2 : 1) gitOption(call, args[i], args[i + 1] ?? '');
  [call.sub = '', ...call.rest] = args.slice(i);
  return call;
}

const cloneTo = (words, dir) => (words[1] ? path.resolve(dir, words[1]) : words[0] ? path.resolve(dir, path.basename(words[0].replace(/\/+$/, '')).replace(/\.git$/, '')) : null);

/** Where a git command puts what it makes: a clone's or a worktree's folder, a push's repository, else its own folder. */
export function gitMakes(sub, words, dir) {
  if (sub === 'clone') return cloneTo(words, dir);
  if (sub === 'worktree') return words[0] === 'add' && words[1] ? path.resolve(dir, words[1]) : null;
  if (sub === 'push') return words[0] ? pathOf(words[0], dir) : null;
  return dir;
}

const gitReaches = ({ dir, at, values, rest }) => at.concat(dir).some((p) => within(p) || holds(p)) || [...rest, ...values].some((a) => names(a, dir));
/** A listing of its own folder alone: no pathspec out of it. */
const gitHere = ({ sub, dir, rest }) => GIT_HERE.has(sub) && within(dir) && !rest.some((w) => w.includes('..') || w.startsWith(':') || path.isAbsolute(w));

/** git over the system or a copy: its metadata records nothing, a listing its folder, any other command opaque unless all it makes lands in an alias. @returns {Verdict[]} */
export function git(args, cwd, env) {
  const call = gitCall(args, cwd, env);
  if (!gitReaches(call) || GIT_META.has(call.sub)) return [];
  if (GIT_LIST.has(call.sub)) return [['d', gitHere(call) ? call.dir : ROOT]];
  const words = positionals(call.rest, GIT_WORDS);
  const made = gitMakes(call.sub, words, call.dir);
  const checkout = [call.dir, ...call.at, ...words.map((w) => pathOf(w, call.dir)).filter(Boolean)].some(inRoot);
  return made && inAlias(made) && !checkout ? [] : [['o', `git ${call.sub}`]];
}

const stubbed = (run, env) => where(run)?.startsWith(STUBS) && !String(env.RT_TEST_REAL_TOOLS ?? '').split(',').some((t) => t === path.basename(run) || t === 'all');
const reads = (run, args, cwd, env) => within(run) || args.some((a) => names(a, cwd)) || (!CWD_BLIND.has(path.basename(run)) && (within(cwd) || holds(cwd) || handed(env, cwd)));

/** One command a child runs, before it starts: what it reads of the system, if anything is known of it. @returns {Verdict[]} */
export function program(file, args, cwd, env) {
  const run = which(file, env, cwd);
  const base = path.basename(run);
  if (isNode(run)) return [];
  if (stubbed(run, env)) return [['f', run], ['f', path.join(ROOT, 'ci/test/fixtures/stub.sh')]];
  if (base === 'git') return git(args.map(String), cwd, env);
  const k = base === 'env' ? args.findIndex((a) => !/^[A-Za-z_]\w*=|^-/.test(String(a))) : -1;
  if (k !== -1) return program(String(args[k]), args.slice(k + 1).map(String), cwd, env);
  return reads(run, args, cwd, env) ? [['o', [base, ...args.slice(0, 3)].join(' ')]] : [];
}

/** Whether a child's environment hands it a path in the system or a copy, which a program or a shell's expansion can read. */
const handed = (env, cwd) => Object.entries(env).some(([k, v]) => !ENV_KNOWN.has(k) && !k.startsWith('npm_') && typeof v === 'string' && names(v, cwd));

/** A shell's command line: each simple command of it as a program, any substitution or group opaque where it can reach the system. @returns {Verdict[]} */
export function shell(line, cwd, env) {
  if (/\$\(|`|[(){}]/.test(line)) return within(cwd) || holds(cwd) || names(line, cwd) || handed(env, cwd) ? [['o', `sh -c ${line}`]] : [];
  return line.split(/&&|\|\||[;|\n]/).flatMap((part) => {
    const words = (part.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(["'])(.*)\1$/, '$2'));
    while (words.length && /^[A-Za-z_]\w*=/.test(words[0])) words.shift();
    return words.length ? program(words[0], words.slice(1), cwd, env) : [];
  });
}

/** The child's environment: the trace's own names, and the trace imported into any node it runs. */
function childEnv(given) {
  const env = { ...(given ?? process.env) };
  env.NODE_OPTIONS = [env.NODE_OPTIONS, IMPORT].filter(Boolean).join(' ');
  Object.assign(env, { [REACH_DIR]: state.dir, [REACH_OWNER]: state.owner, [REACH_ALIAS]: JSON.stringify(state.aliases) });
  if (state.quiet) env[REACH_QUIET] = '1';
  return env;
}

/** The arguments with the options at `at` replaced by `change`'s, inserted where the call gave none. */
export function withOptions(args, at, change) {
  const out = [...args];
  const given = out[at] && typeof out[at] === 'object' && !Array.isArray(out[at]) ? out[at] : null;
  if (given || (out[at] == null && out.length > at)) out[at] = change(given ?? {});
  else out.splice(at, 0, change({}));
  return out;
}

/** Why a child starts untraced, opaque: a trace of its own (a test of the trace), or a coverage apart from this process's, which the tracer would show in (#1919). */
function untraced(options, env) {
  if (options.env && Object.hasOwn(options.env, REACH_DIR)) return 'a trace of its own';
  return env.NODE_V8_COVERAGE && env.NODE_V8_COVERAGE !== process.env.NODE_V8_COVERAGE ? 'a child measuring its coverage, which the trace would join' : null;
}

/** @returns {Verdict[]} */
export function judged(name, args, { argv, options, cwd, env }) {
  if (name === 'exec' || name === 'execSync') return shell(String(args[0]), cwd, env);
  if (name === 'fork') return [['f', args[0]]];
  if (options.shell) return shell([args[0], ...argv].join(' '), cwd, env);
  return program(String(args[0]), argv, cwd, env);
}

/** One child_process call: what its child reads judged before it starts, and the trace handed to it. */
function child(name, original, args) {
  if (!state.on) return original(...args);
  const command = name === 'exec' || name === 'execSync';
  const listed = !command && (Array.isArray(args[1]) || (args[1] == null && args.length > 2));
  const at = listed ? 2 : 1;
  const options = args[at] && typeof args[at] === 'object' && !Array.isArray(args[at]) ? args[at] : {};
  const env = options.env ?? process.env;
  const cwd = (options.cwd && absolute(options.cwd)) || process.cwd();
  const argv = listed ? (args[1] ?? []).map(String) : [];
  const apart = untraced(options, env);
  if (apart) {
    opaque(`${apart}: ${String(args[0])}`);
    return original(...args);
  }
  if (!state.quiet) record(judged(name, args, { argv, options, cwd, env }));
  return original(...withOptions(args, at, (o) => ({ ...o, env: childEnv(o.env) })));
}

function patchChildren() {
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork', 'exec', 'execSync']) {
    const original = childProcess[name];
    const by = (...args) => child(name, original, args);
    replace(childProcess, name, by, name === 'exec' || name === 'execFile' ? { [promisify.custom]: { value: promised(by) } } : {});
  }
  workers.Worker = new Proxy(workers.Worker, {
    construct(target, args, newTarget) {
      opaque('a worker thread, which no import reaches');
      return Reflect.construct(target, args, newTarget);
    },
  });
}

function hide(env) {
  for (const name of [REACH_DIR, REACH_OWNER, REACH_ALIAS, REACH_QUIET]) delete env[name];
  const options = String(env.NODE_OPTIONS ?? '')
    .split(/\s+/)
    .filter((o) => {
      const m = /^--import=(.+)$/.exec(o);
      return o && !(m && (m[1].startsWith('file:') ? fileURLToPath(m[1]) : path.resolve(m[1])) === SELF);
    });
  if (options.length) env.NODE_OPTIONS = options.join(' ');
  else delete env.NODE_OPTIONS;
}

function start() {
  const env = process.env;
  state.aliases = env[REACH_ALIAS] ? JSON.parse(env[REACH_ALIAS]) : [];
  const file = env.NODE_TEST_CONTEXT && workers.isMainThread && process.argv[1];
  const owner = env[REACH_OWNER] || (file ? (where(file) ?? path.relative(ROOT, path.resolve(file)).split(path.sep).join('/')) : '');
  if (!owner) return;
  state.on = true;
  state.owner = owner;
  state.dir = String(env[REACH_DIR]);
  state.quiet = env[REACH_QUIET] ? 1 : 0;
  const root = !env[REACH_OWNER];
  hide(env);
  raw.mkdirSync(state.dir, { recursive: true });
  state.file = path.join(state.dir, `${owner.replace(/[^\w.-]+/g, '_')}.${process.pid}.ndjson`);
  put({ owner, pid: process.pid, root });
  process.on('exit', (code) => put({ exit: code }));
  patchFs();
  patchChildren();
  if (typeof module.registerHooks !== 'function') return opaque('a Node without module.registerHooks: no import is seen');
  module.registerHooks({
    resolve(specifier, context, next) {
      const r = next(specifier, context);
      if (r.url?.startsWith('file:')) note('f', new URL(r.url));
      return r;
    },
    load(url, context, next) {
      if (url.startsWith('file:')) note('f', new URL(url));
      return next(url, context);
    },
  });
  module.syncBuiltinESMExports();
}

if (process.env[REACH_DIR] && !state.started) {
  state.started = true;
  start();
}
