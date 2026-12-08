// @ts-check
// One Antigravity review, read-only, in a mount namespace of its own, and never unisolated: #2095
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { refuseLinksOut, withoutAgentInstructions } from './pr-checkout.mjs';
import { loader, vertexProject } from './reviewer-settings.mjs';

export const WORK = '/work';
export const AGY = '/opt/agy/agy';
export const HOME = '/home/agy';
export const KEY = `${HOME}/.config/adc.json`;
const READ_TOOLS = Object.freeze(['read_file', 'view_file', 'list_dir', 'find_by_name', 'grep_search']);
const SUBAGENT_TOOLS = Object.freeze(['manage_subagents', 'send_message', 'invoke_subagent', 'define_subagent']);
const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh']);
export const ASK = "Read .review/TASK.md and carry out the code review it describes on this repository (the working directory is the pull request's head). You may read any file here. Do not modify anything. Reply with the review only, in exactly the format TASK.md asks for.";
export const SETTINGS_FILE = fileURLToPath(new URL('../agy-settings.json', import.meta.url));
const ETC = Object.freeze(['/etc/ssl', '/etc/ca-certificates', '/etc/resolv.conf', '/etc/hosts']);
const LIBS = Object.freeze(['/bin', '/sbin', '/lib', '/lib32', '/lib64', '/libx32']);
const FILE_READS = Object.freeze(['read_file', 'view_file']);
const VERTEX_MODEL = /^[a-z0-9][a-z0-9.-]{0,79}$/;
const STREAM_MAX = 256 * 1024 * 1024;
const COPY_MAX = 1024 * 1024 * 1024;
// agy's own --print-timeout ends it first, with its result; the spawn's SIGKILL is the backstop.
const GRACE_MS = 30_000;
// Only agy's own deny-rule refusal proves nothing ran; any other ERROR may have run the tool.
const REFUSED = /^permission check failed for [\s\S]*\. Matches user-configured deny rule\.$/;
const KEY_HEADER = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

/**
 * @typedef {{ encoding: 'utf8', env: Record<string, string>, timeout: number, killSignal: 'SIGKILL', maxBuffer: number, stdio: ['ignore', 'pipe', 'pipe'] }} SpawnOptions
 * @typedef {{ status: number | null, signal?: string | null, error?: Error & { code?: string }, stdout?: string, stderr?: string }} SpawnResult
 * @typedef {(command: string, args: string[], options: SpawnOptions) => SpawnResult} Spawn
 * @typedef {{ bin?: string | null, version?: string | null, credentials?: string | null, project?: string | null, model?: string | null, effort?: string | null }} Install
 */

/** @param {string} why @returns {never} */
function refuse(why) {
  throw new Error(why);
}
/** @param {unknown} error */
const firstLine = (error) => String(/** @type {any} */ (error)?.message ?? error ?? '').trim().split('\n')[0].slice(0, 300);
/** @param {unknown} v */
const count = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
/** @param {unknown} p @returns {string | null} */
const inNamespace = (p) => (typeof p === 'string' && p.trim() ? path.posix.resolve(WORK, p.replace(/^file:\/\//, '')) : null);
/** @param {string} p */
const inWork = (p) => p === WORK || p.startsWith(`${WORK}/`);
/** @param {any} usage */
const tokensOf = (usage) => ({ input: count(usage?.input_tokens), cached: count(usage?.cache_read_tokens), output: count(usage?.output_tokens) });

/** Each tool call's last update, the result, and what the steps spent. @param {string} text */
function eventsOf(text) {
  /** @type {Map<string, any>} */
  const steps = new Map();
  const spent = { input: 0, cached: 0, output: 0 };
  /** @type {any} */
  let result = null;
  for (const line of String(text ?? '').split('\n')) {
    /** @type {any} */
    let e = null;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e?.event === 'result') result = e.result ?? {};
    const s = e?.event === 'step_update' ? e.step_update : null;
    if (s?.tool_name) steps.set(`${s.conversation_id}:${s.step_index}`, s);
    if (s?.step_type !== 'agent_response' || s.state !== 'DONE') continue;
    for (const [k, v] of Object.entries(tokensOf(s.usage))) spent[k] += v;
  }
  return { steps, spent, result };
}

/** The places a read tool's path parameters point at, in the namespace. @param {any} info @returns {string[]} */
const placesOf = (info) =>
  Object.entries(info.parameters ?? {})
    .filter(([param]) => /path|dir|file|uri/i.test(param))
    .flatMap(([, value]) => [value].flat().map(inNamespace))
    .filter((p) => p != null);

/**
 * One call's last update into the tallies.
 * @param {any} s @param {{ reads: Set<string>, outside: Set<string>, forbidden: Set<string>, refused: Set<string> }} t
 */
function judge(s, t) {
  const name = String(s.tool_name);
  const info = s.tool_info ?? {};
  if (SUBAGENT_TOOLS.includes(name)) return;
  if (!READ_TOOLS.includes(name)) {
    const proven = s.state === 'ERROR' && info.error?.type === 'TOOL_ERROR' && REFUSED.test(String(info.error.message ?? ''));
    (proven ? t.refused : t.forbidden).add(name);
    return;
  }
  if (s.state !== 'DONE') return;
  for (const at of placesOf(info)) {
    // A refused read ends DONE too, with no output: outside the copy it fails the run all the same.
    if (!inWork(at)) t.outside.add(at);
    else if (FILE_READS.includes(name) && info.output != null && at !== WORK && !at.startsWith(`${WORK}/.review/`)) t.reads.add(path.posix.relative(WORK, at));
  }
}

/**
 * agy's stream-json, one event a line: its answer, the files it read, how each tool call ended, and its tokens.
 * @param {string} text
 */
export function parseAgyStream(text) {
  const { steps, spent, result } = eventsOf(text);
  /** @type {Record<string, Record<string, number>>} */
  const toolCalls = {};
  const t = { reads: new Set(), outside: new Set(), forbidden: new Set(), refused: new Set() };
  for (const s of steps.values()) {
    const calls = (toolCalls[String(s.tool_name)] ??= {});
    calls[String(s.state)] = (calls[String(s.state)] ?? 0) + 1;
    judge(s, t);
  }
  // A run killed before its result was billed for its steps: never 0 for what it spent.
  const used = result?.usage ? tokensOf(result.usage) : spent;
  return {
    answer: String(result?.response ?? '').trim(),
    completed: result?.status === 'SUCCESS',
    status: result?.status == null ? null : String(result.status),
    reads: t.reads,
    readsOutside: [...t.outside],
    toolCalls,
    forbiddenTools: [...t.forbidden],
    refusedTools: [...t.refused].filter((name) => !t.forbidden.has(name)),
    tokens: { ...used, total: used.input + used.cached + used.output },
  };
}

/** @param {string} file */
const writableByMe = (file) => {
  try {
    fs.accessSync(file, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

/** "Exactly": a word of the output is the version, never a longer one. @param {string} text @param {string} version */
const namesVersion = (text, version) => String(text).split(/[\s,;:()[\]"']+/).some((word) => word === version || word === `v${version}`);

/** @param {string} dir */
function hostLib(dir) {
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!st) return [];
  return st.isSymbolicLink() ? ['--symlink', fs.readlinkSync(dir), dir] : ['--ro-bind', dir, dir];
}

/**
 * bwrap's options: every namespace but the network unshared, and of this machine only what agy needs to run.
 * @param {{ bin: string, copy: string, home: string, key: string, project: string }} o
 */
function namespaceArgs({ bin, copy, home, key, project }) {
  const env = { HOME, PATH: '/usr/bin:/bin', AGY_ADC_AUTH: 'true', GOOGLE_APPLICATION_CREDENTIALS: KEY, GOOGLE_CLOUD_PROJECT: project, GOOGLE_CLOUD_QUOTA_PROJECT: project, GOOGLE_CLOUD_LOCATION: 'global' };
  return [
    '--unshare-all', '--share-net', '--die-with-parent', '--new-session', '--clearenv',
    '--ro-bind', '/usr', '/usr',
    ...LIBS.flatMap(hostLib),
    ...ETC.flatMap((p) => ['--ro-bind-try', p, p]),
    '--ro-bind', bin, AGY,
    '--ro-bind', copy, WORK,
    '--tmpfs', '/tmp', '--proc', '/proc', '--dev', '/dev',
    '--bind', home, HOME,
    '--ro-bind', key, KEY,
    '--chdir', WORK,
    ...Object.entries(env).flatMap(([name, value]) => ['--setenv', name, value]),
  ];
}

/** @param {{ model: string, effort: string, seconds: number }} o */
const agyArgs = ({ model, effort, seconds }) => ['-p', ASK, '--model', model, '--effort', effort, '--mode', 'plan', '--output-format', 'stream-json', '--print-timeout', `${seconds}s`];

/** Every path under root with what it is, so any change shows as its path. @param {string} root @returns {Map<string, string>} */
function manifest(root) {
  const out = new Map();
  /** @param {string} rel */
  const walk = (rel) => {
    for (const d of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      const full = path.join(root, r);
      const mode = fs.lstatSync(full).mode;
      if (d.isDirectory()) {
        out.set(r, `dir ${mode}`);
        walk(r);
      } else if (d.isSymbolicLink()) out.set(r, `link ${fs.readlinkSync(full)}`);
      else out.set(r, `${mode} ${d.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') : 'special'}`);
    }
  };
  walk('');
  return out;
}

/** @param {Map<string, string>} before @param {Map<string, string>} after */
const changedPaths = (before, after) => [...new Set([...before.keys(), ...after.keys()])].filter((p) => before.get(p) !== after.get(p)).sort();

/**
 * The head's blobs as files, from git's objects: git archive would drop what export-ignore names (this repository's
 * test/ folders) and rewrite what export-subst names.
 * @param {string} workspace @param {string} head @param {string} dir @returns {string[]} the files written
 */
function copyOf(workspace, head, dir) {
  /** @param {string[]} args @param {string} [input] */
  const git = (args, input) => execFileSync('git', args, { cwd: workspace, input, maxBuffer: COPY_MAX, stdio: ['pipe', 'pipe', 'pipe'] });
  const entries = git(['ls-tree', '-r', '-z', '--full-tree', '--end-of-options', head]).toString('utf8').split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    const [mode, type, oid] = line.slice(0, tab).split(' ');
    return { mode, type, oid, file: line.slice(tab + 1) };
  }).filter((e) => e.type === 'blob');
  const odd = entries.find((e) => e.file.split('/').some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git'));
  if (odd) refuse(`the head holds a path no checkout writes: ${JSON.stringify(odd.file.slice(0, 80))}`);
  const blobs = entries.length ? git(['cat-file', '--batch'], `${entries.map((e) => e.oid).join('\n')}\n`) : Buffer.alloc(0);
  let at = 0;
  for (const e of entries) {
    const eol = blobs.indexOf(0x0a, at);
    const [, kind, size] = blobs.toString('latin1', at, eol).split(' ');
    if (kind !== 'blob') refuse(`git has no blob ${e.oid} for ${e.file}`);
    const body = blobs.subarray(eol + 1, eol + 1 + Number(size));
    at = eol + 2 + Number(size);
    const full = path.join(dir, e.file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    if (e.mode === '120000') fs.symlinkSync(body.toString('utf8'), full);
    else fs.writeFileSync(full, body, { mode: e.mode === '100755' ? 0o755 : 0o644 });
  }
  return entries.map((e) => e.file);
}

/** The pinned binary's real path; refused when this user could write it or any folder above it. @param {string | null | undefined} bin @param {(file: string) => boolean} canWrite */
function binOf(bin, canWrite) {
  if (!bin) refuse('RT_AGY_BIN is not set: this machine has no Antigravity install');
  const real = fs.existsSync(bin) ? fs.realpathSync(bin) : null;
  if (!real || !fs.statSync(real).isFile()) refuse(`RT_AGY_BIN ${bin} is not a file`);
  const chain = [real];
  while (path.dirname(chain[chain.length - 1]) !== chain[chain.length - 1]) chain.push(path.dirname(chain[chain.length - 1]));
  const open = chain.find((p) => canWrite(p));
  if (open) refuse(`RT_AGY_BIN ${bin} can be replaced by this user (${open} is writable): its self-update would not stay at the version that was tested`);
  return real;
}

/** The key file, and what of it must never come back in a stream. @param {string | null | undefined} file */
function keyOf(file) {
  const full = String(file?.startsWith('~/') ? path.join(os.homedir(), file.slice(2)) : file);
  /** @type {any} */
  let key = null;
  try {
    key = JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch {
    key = null;
  }
  if (key?.type !== 'service_account' || typeof key.private_key_id !== 'string' || !key.private_key_id) {
    refuse(`GOOGLE_APPLICATION_CREDENTIALS ${file ? `(${file}) is not` : 'names no'} service account's key file, which agy signs in with`);
  }
  const body = String(key.private_key ?? '').split('\n').filter((l) => /^[A-Za-z0-9+/=]{40,}$/.test(l));
  return { file: fs.realpathSync(full), marks: [key.private_key_id, ...body] };
}

/** The run's inputs, each the caller's or its setting's. @param {Install} install @returns {Promise<Install>} */
async function installOf(install) {
  /** @param {string} variable */
  const setting = (variable) => (loader ? loader.get(variable) : process.env[variable]?.trim() || null);
  /** @param {keyof Install} name @param {string} variable */
  const given = (name, variable) => (Object.hasOwn(install, name) ? install[name] : setting(variable));
  return {
    bin: given('bin', 'RT_AGY_BIN'),
    version: given('version', 'RT_AGY_VERSION'),
    credentials: given('credentials', 'GOOGLE_APPLICATION_CREDENTIALS'),
    model: given('model', 'RT_AGY_MODEL'),
    effort: given('effort', 'RT_AGY_EFFORT'),
    project: Object.hasOwn(install, 'project') ? install.project : await vertexProject(),
  };
}

/** @param {number} timeout @returns {SpawnOptions} */
const options = (timeout) => ({ encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, timeout, killSignal: 'SIGKILL', maxBuffer: STREAM_MAX, stdio: ['ignore', 'pipe', 'pipe'] });

/** @param {string} prefix @param {string[]} made */
function tempDir(prefix, made) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}

/** agy's transcripts in its HOME hold repository code: a folder left behind is said, never kept silently. @param {string[]} made */
function removeAll(made) {
  for (const dir of made.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      process.stderr.write(`agy: ${dir} was not removed (${firstLine(error)}): remove it by hand, it holds repository code\n`);
    }
  }
}

/**
 * @typedef {object} RunOptions
 * @property {string} workspace  a checkout of the head; agy sees a copy of its files, never it
 * @property {string} prompt  the review's task, .review/TASK.md in the copy
 * @property {string} [model]  RT_AGY_MODEL's where not given
 * @property {string} [effort]  RT_AGY_EFFORT's where not given
 * @property {number} timeoutMs
 * @property {Spawn} [spawn]
 * @property {string} [head]
 * @property {Install} [install]  in place of the settings and the project
 * @property {(file: string) => boolean} [canWrite]
 */

/** The install's checks, before anything is made. @param {RunOptions} o */
async function checked({ model, effort, timeoutMs, install = {}, canWrite = writableByMe }) {
  const given = await installOf({ ...install, ...(model == null ? {} : { model }), ...(effort == null ? {} : { effort }) });
  if (!VERTEX_MODEL.test(String(given.model ?? ''))) refuse(`the model ${JSON.stringify(String(given.model ?? '').slice(0, 60))} is not a Vertex model's name`);
  if (!EFFORTS.includes(String(given.effort))) refuse(`the effort ${JSON.stringify(String(given.effort ?? '').slice(0, 20))} is not ${EFFORTS.join(', ')}`);
  if (!(timeoutMs >= 1000)) refuse(`the timeout ${timeoutMs} ms is not a number of seconds`);
  const bin = binOf(given.bin, canWrite);
  if (!given.version) refuse('RT_AGY_VERSION is not set: no version of agy is known to be read-only');
  const key = keyOf(given.credentials);
  if (!given.project) refuse("no Google Cloud project for Vertex (GOOGLE_CLOUD_PROJECT, or the deployment's RT_GCP_PROJECT)");
  return { ...given, bin, key, args: agyArgs({ model: given.model, effort: given.effort, seconds: Math.ceil(timeoutMs / 1000) }) };
}

/** The copy with its task, and the private HOME with agy's settings and the key's mount point. @param {RunOptions} o @param {string[]} made */
function staged({ workspace, prompt, head = 'HEAD' }, made) {
  const copy = tempDir('agy-work-', made);
  const home = tempDir('agy-home-', made);
  refuseLinksOut(copy, withoutAgentInstructions(copy, copyOf(workspace, head, copy)));
  fs.rmSync(path.join(copy, '.review'), { recursive: true, force: true });
  fs.mkdirSync(path.join(copy, '.review'));
  fs.writeFileSync(path.join(copy, '.review', 'TASK.md'), prompt);
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  fs.copyFileSync(SETTINGS_FILE, path.join(home, '.gemini', 'antigravity-cli', 'settings.json'));
  fs.mkdirSync(path.join(home, '.config'));
  fs.writeFileSync(path.join(home, '.config', 'adc.json'), '', { mode: 0o600 });
  return { copy, home, before: manifest(copy) };
}

/** A namespace bwrap can make, and in it the agy that RT_AGY_VERSION names. @param {Spawn} spawn @param {string[]} ns @param {string} version */
function proveNamespace(spawn, ns, version) {
  const probe = spawn('bwrap', [...ns, '--', '/usr/bin/true'], options(30_000));
  if (probe.error) refuse(probe.error.code === 'ENOENT' ? 'no isolation: bubblewrap (bwrap) is not installed' : `no isolation: bwrap did not start (${firstLine(probe.error)})`);
  if (probe.status !== 0) refuse(`no isolation: bwrap cannot make a namespace here (${firstLine(probe.stderr) || `exit ${probe.status ?? probe.signal}`})`);
  const said = spawn('bwrap', [...ns, '--', AGY, '--version'], options(60_000));
  const printed = `${said.stdout ?? ''}\n${said.stderr ?? ''}`;
  if (said.status !== 0 || !namesVersion(printed, version)) refuse(`agy --version says ${JSON.stringify(firstLine(printed).slice(0, 80))}, not RT_AGY_VERSION ${version}`);
}

/** Everything before agy starts; any error is a refusal. @param {RunOptions} o @param {string[]} made */
async function prepare(o, made) {
  const install = await checked(o);
  const { copy, home, before } = staged(o, made);
  const ns = namespaceArgs({ bin: install.bin, copy, home, key: install.key.file, project: install.project });
  proveNamespace(o.spawn ?? spawnSync, ns, install.version);
  return { ns, copy, before, key: install.key, version: install.version, args: install.args };
}

/** @param {SpawnResult} run @param {ReturnType<typeof parseAgyStream>} stream */
function runFailure(run, stream) {
  const why = [
    run.error ? `the run stopped (${run.error.code ?? firstLine(run.error)})` : run.signal ? `killed by ${run.signal}` : run.status !== 0 ? `exit ${run.status}` : null,
    stream.completed ? null : stream.status ? `agy's status ${stream.status}` : 'no result event',
    stream.answer ? null : 'empty answer',
  ].filter(Boolean);
  return why.length ? why.join(', ') : null;
}

/** The first failure, worst first: a leaked key, a changed copy, a read outside it, a tool outside the read set, the run's own. */
function failureOf({ leaked, changed, stream, run }) {
  if (leaked) return "the stream holds the service account's key";
  if (changed.length) return `the workspace changed: ${changed.slice(0, 5).join(', ')}`;
  if (stream.readsOutside.length) return `read outside the workspace: ${stream.readsOutside.slice(0, 5).join(', ')}`;
  if (stream.forbiddenTools.length) return `used a tool outside the read allowlist: ${stream.forbiddenTools.join(', ')}`;
  return runFailure(run, stream);
}

/** @param {string} root @param {Map<string, string>} before */
function changesIn(root, before) {
  try {
    return changedPaths(before, manifest(root));
  } catch (error) {
    return [`the copy could not be read again (${firstLine(error)})`];
  }
}

/**
 * One review. Refused before agy starts: a FAIL gate and no tokens. After it: gate null when nothing failed, for the
 * quote gate to judge, else failureOf's FAIL.
 * @param {RunOptions} o
 */
export async function runAgy(o) {
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 1000);
  /** @type {string[]} */
  const made = [];
  try {
    let ready;
    try {
      ready = await prepare(o, made);
    } catch (error) {
      return { gate: `FAIL (${firstLine(error)})`, answer: '', completed: false, status: null, reads: new Set(), readsOutside: [], toolCalls: {}, forbiddenTools: [], refusedTools: [], tokens: null, raw: null, stderr: null, agyVersion: null, seconds: seconds() };
    }
    /** @type {Spawn} */
    const spawn = o.spawn ?? spawnSync;
    const run = spawn('bwrap', [...ready.ns, '--', AGY, ...ready.args], options(o.timeoutMs + GRACE_MS));
    const raw = run.stdout ?? '';
    const stderr = run.stderr ?? '';
    const stream = parseAgyStream(raw);
    const leaked = [raw, stderr].some((t) => KEY_HEADER.test(t) || ready.key.marks.some((m) => t.includes(m)));
    const why = failureOf({ leaked, changed: changesIn(ready.copy, ready.before), stream, run });
    return { ...stream, gate: why ? `FAIL (${why})` : null, answer: leaked ? '' : stream.answer, raw: leaked ? null : raw, stderr: leaked ? null : stderr, agyVersion: ready.version, seconds: seconds() };
  } finally {
    removeAll(made);
  }
}
