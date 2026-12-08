#!/usr/bin/env node
// @ts-check
// node rational-trains/move/rehearse.mjs --tests | --history | --paths-only [--post <issue>] [--json <file>] [--ref origin/main]
//   [--source <checkout>] [--scratch <folder>] [--filter-repo <exe>] [--gitleaks <exe>] [--keep]
// --tests: the day's export (the system at the root, one commit) and both lanes; --history: filter-repo + gitleaks on a
// scratch clone. Read-only. Exit 0 green; 1 red; 2 refused or could not run.
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { config } from '../lib/config.mjs';
import { OLD_PRODUCT_LABEL } from '../lib/product.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { breaks, breaksByTarget, commitMap, filed, KINDS, leakRows, leaksOf, rewrittenIgnores, sortLeaks } from './checks.mjs';
import { pathToFileURL } from 'node:url';
import { boundaryPaths, keptBy, NAMED_BY_1428, pastNames, pastNamesInUse, pathsFile, posix, rootLayout } from './paths.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

const execFileAsync = promisify(execFile);

/** Exit 2, nothing written. */
export class RehearsalError extends Error {}

/** git's variables, which would point a command at another repository than the one it names. */
const GIT_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE'];
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !GIT_VARS.includes(k)));

const MAX = 512 * 1024 * 1024;

function run(cmd, args, { cwd, input, env = cleanEnv() } = /** @type {{ cwd?: string, input?: string, env?: NodeJS.ProcessEnv }} */ ({})) {
  const r = spawnSync(cmd, args, { cwd, input, encoding: 'utf8', maxBuffer: MAX, env });
  if (r.error) throw new RehearsalError(`${path.basename(cmd)}: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} ${args[0] ?? ''}: ${String(r.stderr || r.stdout).trim().split('\n').slice(-1)[0]}`);
  return r.stdout;
}
const git = (dir, ...args) => run('git', ['-C', dir, ...args]);

/** Both real paths. */
const inside = (inner, outer) => inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : `${outer}${path.sep}`);

/** The source checkout: its top, its shared git folder and every worktree. @param {string} from a folder inside it */
export function sourceOf(from) {
  let top;
  try {
    top = fs.realpathSync(git(from, 'rev-parse', '--show-toplevel').trim());
  } catch {
    throw new RehearsalError(`${from} is not inside a git checkout: say which one with --source`);
  }
  const common = fs.realpathSync(path.resolve(top, git(top, 'rev-parse', '--git-common-dir').trim()));
  const worktrees = git(top, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length))
    .filter((p) => fs.existsSync(p))
    .map((p) => fs.realpathSync(p));
  return { top, common, worktrees: [...new Set([top, ...worktrees])] };
}

/**
 * The scratch folder's real path; refused inside the source's git folder, any of its worktrees or any other checkout.
 * @param {string} scratch
 * @param {{ common: string, worktrees: string[] }} source
 */
export function scratchGuard(scratch, source) {
  if (!fs.existsSync(scratch) || !fs.statSync(scratch).isDirectory()) throw new RehearsalError(`the scratch folder ${scratch} does not exist: make it first, outside every checkout`);
  const real = fs.realpathSync(scratch);
  for (const tree of [source.common, ...source.worktrees]) {
    if (inside(real, tree)) throw new RehearsalError(`refused: the scratch folder ${real} is inside ${tree}, a checkout of the repository the rehearsal reads. It writes only outside every worktree: pass --scratch <a folder elsewhere>`);
  }
  const r = spawnSync('git', ['-C', real, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8', env: cleanEnv() });
  if (r.status === 0) throw new RehearsalError(`refused: the scratch folder ${real} is inside another git repository (${r.stdout.trim()}): pass --scratch <a folder in no repository>`);
  return real;
}

/** The clone is its own repository, never the source: checked before filter-repo touches it. */
function assertOwnRepository(clone, source) {
  const common = fs.realpathSync(path.resolve(clone, git(clone, 'rev-parse', '--git-common-dir').trim()));
  if (common !== fs.realpathSync(path.join(clone, '.git')) || common === source.common) throw new RehearsalError(`refused: ${clone} is not a repository of its own (${common})`);
}

function toolVersion(cmd, args, what) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: cleanEnv() });
  if (r.error || r.status !== 0) throw new RehearsalError(`${what} cannot be started (${cmd}): install it, or name it with ${what === 'git filter-repo' ? '--filter-repo' : '--gitleaks'} <path> (docs/designs/the-move.md)`);
  return String(r.stdout).trim().split('\n')[0];
}

/** The boundary's paths, the files they keep at the commit, and their past names. */
export function planOf(top, sha) {
  const paths = boundaryPaths();
  const tree = git(top, 'ls-tree', '-r', '-z', '--name-only', sha).split('\0').filter(Boolean);
  const kept = tree.filter((f) => keptBy(f, paths.map((p) => p.path)));
  const past = pastNames(git(top, 'log', '--name-status', '-M', '--format=commit %H', sha), kept);
  return { paths, tree, kept, past, inUse: pastNamesInUse(past, new Set(tree), paths.map((p) => p.path)) };
}

/** The commit a branch or remote branch names; a bare commit is refused. */
function commitOf(top, ref) {
  let full;
  let sha;
  try {
    full = git(top, 'rev-parse', '--symbolic-full-name', ref).trim();
    sha = git(top, 'rev-parse', '--verify', `${ref}^{commit}`).trim();
  } catch {
    throw new RehearsalError(`${ref} is not a ref of ${top}: fetch first, or name one with --ref`);
  }
  if (!full) throw new RehearsalError(`${ref} is a commit, not a ref: name a branch or a remote branch with --ref`);
  return sha;
}

/** `git log --follow` commit count per file. */
async function followCounts(dir, ref, files, at = 6) {
  const out = new Map();
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next++];
      const { stdout } = await execFileAsync('git', ['-C', dir, 'log', '--follow', '--format=%H', ref, '--', file], { maxBuffer: MAX, env: cleanEnv() });
      out.set(file, stdout.split('\n').filter(Boolean).length);
    }
  };
  await Promise.all(Array.from({ length: at }, worker));
  return out;
}

/** The new repository's own gitleaks settings: its first scan, and so the plain scan, reads them. */
export const OWN_GITLEAKS = `${systemPrefix()}.gitleaks.toml`;

/** Read from the moved tree, so the breaks are matched with the ref's own arguments. */
const DRY_ALLOWLIST = `${systemPrefix()}ci/test/dry-check-allowlist.mjs`;

async function dryAllowlist(clone, log) {
  const file = path.join(clone, DRY_ALLOWLIST);
  if (!fs.existsSync(file)) {
    log(`   no ${DRY_ALLOWLIST} at the ref: no break is matched with an argument`);
    return [];
  }
  const { ALLOWED } = await import(pathToFileURL(file).href);
  return Array.isArray(ALLOWED) ? ALLOWED : [];
}

/** null for a binary file or one too big to be a page or a script. */
function readText(file) {
  const buf = fs.readFileSync(file);
  if (buf.length > 2 * 1024 * 1024 || buf.subarray(0, 8000).includes(0)) return null;
  return buf.toString('utf8');
}

/**
 * @param {{ source: string, ref: string, scratch: string, filterRepo: string, gitleaks: string, pathsOnly?: boolean, keep?: boolean, log?: (line: string) => void }} o
 */
export async function rehearse(o) {
  const log = o.log ?? ((line) => process.stderr.write(`${line}\n`));
  const source = sourceOf(o.source);
  const base = scratchGuard(o.scratch, source);
  const sha = commitOf(source.top, o.ref);
  const plan = planOf(source.top, sha);
  const result = { ref: o.ref, sha, plan, at: new Date().toISOString() };
  if (o.pathsOnly) return result;

  const tools = { filterRepo: toolVersion(o.filterRepo, ['--version'], 'git filter-repo'), gitleaks: toolVersion(o.gitleaks, ['version'], 'gitleaks') };
  const dir = fs.mkdtempSync(path.join(base, 'rt-move-'));
  try {
    const clone = path.join(dir, 'repo');
    log(`== scratch clone in ${dir}`);
    // A clone, never `git archive`: .gitattributes keeps the test/ folders out of an export, and the move keeps its tests.
    run('git', ['init', '-q', '-b', 'main', clone]);
    // By SHA, never the ref again: a ref moved meanwhile would give the clone another snapshot than the plan's.
    git(clone, 'fetch', '-q', '--no-tags', '--update-head-ok', source.common, `+${sha}:refs/heads/main`);
    const fetched = git(clone, 'rev-parse', '--verify', 'refs/heads/main^{commit}').trim();
    if (fetched !== sha) throw new RehearsalError(`the scratch clone's main is ${fetched}, not ${sha}, the commit ${o.ref} named when the plan was read`);
    assertOwnRepository(clone, source);
    fs.writeFileSync(path.join(dir, 'paths.txt'), pathsFile(plan.paths.map((p) => p.path), plan.past.map((p) => p.old)));
    log(`== filter-repo over ${plan.paths.length} paths and ${plan.past.length} past names`);
    // --force: not a fresh clone to filter-repo; assertOwnRepository checked it above.
    run(o.filterRepo, ['--paths-from-file', path.join(dir, 'paths.txt'), '--force', '--quiet'], { cwd: clone });
    if (!fs.existsSync(path.join(clone, '.git', 'filter-repo', 'commit-map'))) throw new Error('filter-repo left no commit map: it did not run on the clone');
    git(clone, 'checkout', '-q', '-f', 'main');

    const files = git(clone, 'ls-files', '-z').split('\0').filter(Boolean);
    const size = Object.fromEntries(
      git(clone, 'count-objects', '-v')
        .trim()
        .split('\n')
        .map((l) => l.split(': ')),
    );
    const result2 = {
      tools,
      commits: { source: Number(git(source.top, 'rev-list', '--count', sha).trim()), moved: Number(git(clone, 'rev-list', '--count', 'main').trim()) },
      files: { source: plan.tree.length, moved: files.length, extra: files.filter((f) => !plan.kept.includes(f)), missing: plan.kept.filter((f) => !files.includes(f)) },
      sizeKiB: Number(size['size-pack'] ?? 0) + Number(size.size ?? 0),
    };

    log(`== git log --follow over ${new Set(plan.past.map((p) => p.now)).size} moved files, both sides`);
    const moved = [...new Set(plan.past.map((p) => p.now))].sort();
    const [before, after] = await Promise.all([followCounts(source.top, sha, moved), followCounts(clone, 'main', moved)]);
    const follow = { checked: moved.length, short: moved.filter((f) => after.get(f) !== before.get(f)).map((f) => ({ file: f, source: before.get(f), moved: after.get(f) })) };

    log('== gitleaks over the extracted history, twice');
    const map = commitMap(fs.readFileSync(path.join(clone, '.git', 'filter-repo', 'commit-map'), 'utf8'));
    // The source's fallback is gitleaks' rules alone, never the new repository's allowlists.
    fs.writeFileSync(path.join(dir, 'default.toml'), '[extend]\nuseDefault = true\n');
    const own = path.join(clone, OWN_GITLEAKS);
    if (fs.existsSync(own)) fs.copyFileSync(own, path.join(dir, 'plain.toml'));
    else fs.copyFileSync(path.join(dir, 'default.toml'), path.join(dir, 'plain.toml'));
    let sourceConfig = path.join(dir, 'default.toml');
    try {
      fs.writeFileSync(path.join(dir, 'source.toml'), git(source.top, 'show', `${sha}:.gitleaks.toml`));
      sourceConfig = path.join(dir, 'source.toml');
    } catch {
      log("   the source has no .gitleaks.toml at that commit: its scan reads gitleaks' own rules");
    }
    let ignoreText = '';
    try {
      ignoreText = git(source.top, 'show', `${sha}:.gitleaksignore`);
    } catch {
      // no history baseline: every finding is new
    }
    const scan = (config, name) => {
      const report = path.join(dir, `${name}.json`);
      run(o.gitleaks, ['git', clone, '--config', config, '--report-path', report, '--ignore-gitleaks-allow', '--redact', '--no-banner', '--no-color', '--log-level', 'error', '--report-format', 'json', '--exit-code', '0']);
      return leaksOf(fs.readFileSync(report, 'utf8'));
    };
    const leaks = { ...sortLeaks(scan(path.join(dir, 'plain.toml'), 'plain'), scan(sourceConfig, 'configured'), rewrittenIgnores(ignoreText, map)), own: fs.existsSync(own) };

    log('== what would break');
    const allowed = await dryAllowlist(clone, log);
    const broken = filed(breaks({ kept: files, tree: plan.tree, read: (f) => readText(path.join(clone, f)) }), allowed);
    return { ...result, ...result2, follow, leaks, breaks: broken };
  } finally {
    if (o.keep) log(`== kept: ${dir}`);
    else fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function verdictOf(r) {
  if (!r.leaks) return { green: true, reasons: [] };
  const reasons = [];
  if (r.leaks.new.length) reasons.push(`${r.leaks.new.length} new gitleaks finding(s) in the extracted history`);
  if (r.follow.short.length) reasons.push(`${r.follow.short.length} moved file(s) whose \`git log --follow\` does not reach its whole past`);
  if (r.files.missing.length) reasons.push(`${r.files.missing.length} file(s) the plan keeps are not in the result`);
  const imports = r.breaks.filter((b) => b.kind === 'import' && !b.followUp).length;
  if (imports) reasons.push(`${imports} import(s) of a path left behind that no issue removes`);
  return { green: reasons.length === 0, reasons };
}

/** The new repository's own product file: its app is its root, the system's lanes run there, and it releases one side: rt#2208 */
export const OWN_PRODUCT_CONF = [
  'RT_APP_DIR=.',
  'RT_QA_DIR=none',
  'RT_FLAG_REGISTRY=none',
  'RT_SYSTEM_LANES=run',
  'RT_VERSION_LINE=none',
  'RT_VERSION_FILE=VERSION',
  'RT_VERSION_MANIFEST=.claude-plugin/plugin.json',
  'RT_NOTES_CHANGELOG=CHANGELOG.md',
  'RT_NOTES_CLIENT=none',
  'RT_NOTES_GENERATE=none',
  'RT_RELEASE_TEXT_CHECK=none',
  'RT_PRODUCTION_URL=none',
  'RT_PREVIEW_PROJECT=none',
  `RT_PRODUCT_LABEL=${OLD_PRODUCT_LABEL}`,
  'RT_SYSTEM_NAME=Rational Trains',
  '',
].join('\n');

/** run-tests.sh's two system lanes, from the new repository's root. */
const LANES = Object.freeze([
  { name: 'reviewer', dir: 'cloud-reviewer/test' },
  { name: 'ci', dir: 'ci/test' },
]);

const FILE_SECONDS = 300;

/** Written again at the root before the commit: its paths name the system's place in the repository. */
const SETTINGS_PAGE = 'lib/settings-page.mjs';

/** Two cores at most for a file and every process it starts: node's runner sizes its own concurrency from the affinity. */
export const CORES = 2;

/** The CPU ids of `taskset -cp`'s affinity list (`0-3,6`), in order; none when it cannot be read. @param {string} text */
export function allowedCores(text) {
  const list = /affinity list:\s*([\d,-]+)/.exec(text)?.[1] ?? '';
  return list
    .split(',')
    .filter(Boolean)
    .flatMap((part) => {
      const [a, b = a] = part.split('-').map(Number);
      return Array.from({ length: b - a + 1 }, (_, i) => a + i);
    });
}

/**
 * A test file's command, bounded: pinned to CORES cores where taskset exists, niced, and its whole process group killed
 * at FILE_SECONDS (a test may start a lane of its own, #2156).
 * @param {string} file
 */
export function fileCommand(file) {
  const r = spawnSync('taskset', ['-cp', String(process.pid)], { encoding: 'utf8' });
  const cores = r.status === 0 ? allowedCores(String(r.stdout)).slice(-CORES) : [];
  const pin = cores.length ? ['taskset', '-c', cores.join(',')] : [];
  return [...pin, 'nice', '-n', '10', 'timeout', '-k', '10', String(FILE_SECONDS), process.execPath, '--test', '--test-concurrency=1', '--test-reporter=tap', '--import', './lib/test-names.mjs', file];
}

/** Blob contents by object id, as bytes. */
function blobs(top, ids) {
  const r = spawnSync('git', ['-C', top, 'cat-file', '--batch'], { input: `${ids.join('\n')}\n`, maxBuffer: MAX, env: cleanEnv() });
  if (r.status !== 0) throw new Error(`git cat-file: ${String(r.stderr).trim()}`);
  const out = new Map();
  for (let at = 0; at < r.stdout.length; ) {
    const nl = r.stdout.indexOf(10, at);
    const [id, , size] = r.stdout.subarray(at, nl).toString().split(' ');
    out.set(id, r.stdout.subarray(nl + 1, nl + 1 + Number(size)));
    at = nl + 2 + Number(size);
  }
  return out;
}

/** The kept files at `sha` written into `repo` at their places at the root, with the new repository's product file. */
function exportTree(top, sha, kept, repo) {
  const place = new Map(rootLayout(kept).map((p) => [p.from, p.to]));
  const entries = git(top, 'ls-tree', '-r', '-z', '--full-tree', sha)
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const [meta, file] = line.split('\t');
      const [mode, type, id] = meta.split(' ');
      return { mode, type, id, file };
    })
    .filter((e) => e.type === 'blob' && place.has(e.file));
  const content = blobs(top, [...new Set(entries.map((e) => e.id))]);
  for (const e of entries) {
    const to = path.join(repo, /** @type {string} */ (place.get(e.file)));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (e.mode === '120000') fs.symlinkSync(content.get(e.id).toString(), to);
    else fs.writeFileSync(to, content.get(e.id), { mode: e.mode === '100755' ? 0o755 : 0o644 });
  }
  fs.writeFileSync(path.join(repo, 'rational-trains.product.conf'), OWN_PRODUCT_CONF);
  return entries.length;
}

/** gitleaks over the files, before git holds them; `ran: false` names why it could not start. */
function treeLeaks(gitleaks, repo, dir) {
  const v = spawnSync(gitleaks, ['version'], { encoding: 'utf8', env: cleanEnv() });
  if (v.error || v.status !== 0) return { ran: false, why: `${gitleaks} cannot be started`, found: [] };
  const report = path.join(dir, 'tree-leaks.json');
  const own = path.join(repo, '.gitleaks.toml');
  run(gitleaks, ['dir', repo, ...(fs.existsSync(own) ? ['--config', own] : []), '--report-path', report, '--ignore-gitleaks-allow', '--redact', '--no-banner', '--no-color', '--log-level', 'error', '--report-format', 'json', '--exit-code', '0']);
  return { ran: true, why: '', found: leaksOf(fs.readFileSync(report, 'utf8')).map((f) => ({ ...f, file: posix(path.relative(repo, f.file)) })) };
}

/**
 * The install's environment: the lanes' HOME and TMPDIR, npm's cache and an empty config inside the folder, no credential.
 * @param {Record<string, string>} lane @param {string} dir
 */
export function npmEnv(lane, dir) {
  const [user, global] = ['npmrc', 'npmrc-global'].map((f) => path.join(dir, f));
  for (const f of [user, global]) fs.writeFileSync(f, '');
  return { PATH: String(process.env.PATH ?? lane.PATH), HOME: lane.HOME, TMPDIR: lane.TMPDIR, LANG: lane.LANG, npm_config_cache: path.join(dir, 'npm-cache'), npm_config_userconfig: user, npm_config_globalconfig: global };
}

/** A lane's environment, from nothing: the export's stubs first on PATH, HOME and TMPDIR inside the rehearsal's folder. */
export function laneEnv(repo, dir) {
  const home = path.join(dir, 'home');
  const tmp = path.join(dir, 'tmp');
  for (const d of [home, tmp]) fs.mkdirSync(d, { recursive: true });
  const PATH = [path.join(repo, 'ci/test/fixtures/bin'), path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter);
  return { PATH, HOME: home, TMPDIR: tmp, LANG: 'C.UTF-8' };
}

/** One test file, alone, as run-tests.sh runs a lane. */
function runFile(repo, file, env) {
  const [cmd, ...args] = fileCommand(file);
  const r = spawnSync(cmd, args, { cwd: repo, env, encoding: 'utf8', maxBuffer: MAX });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const count = (k) => Number(new RegExp(`^# ${k} (\\d+)$`, 'm').exec(out)?.[1] ?? 0);
  const failing = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  if (r.error) failing.push(`did not start: ${r.error.message}`);
  if (r.status === 124 || r.status === 137) failing.push(`timed out after ${FILE_SECONDS} s`);
  return { file, ok: r.status === 0, pass: count('pass'), fail: count('fail'), failing, tail: r.status === 0 ? '' : out.split('\n').slice(-60).join('\n') };
}

/**
 * The move's tests (#2156): the moving tree laid out as the new repository, its settings page written there, one commit,
 * its lockfile installed, then both lanes, one file at a time, with no real tool on PATH. Writes only inside its own new folder under `scratch`.
 * @param {{ source: string, ref: string, scratch: string, gitleaks: string, keep?: boolean, log?: (line: string) => void }} o
 */
export async function rehearseTests(o) {
  const log = o.log ?? ((line) => process.stderr.write(`${line}\n`));
  const source = sourceOf(o.source);
  const base = scratchGuard(o.scratch, source);
  const sha = commitOf(source.top, o.ref);
  const plan = planOf(source.top, sha);
  const dir = fs.mkdtempSync(path.join(base, 'rt-move-tests-'));
  try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    const files = exportTree(source.top, sha, plan.kept, repo);
    log(`== ${files} files at the root of ${repo}`);
    if (fs.existsSync(path.join(repo, SETTINGS_PAGE))) run(process.execPath, [SETTINGS_PAGE, '--write'], { cwd: repo });
    const leaks = treeLeaks(o.gitleaks, repo, dir);
    run('git', ['init', '-q', '-b', 'main', repo]);
    git(repo, 'add', '-A', '-f');
    git(repo, '-c', 'user.name=rehearsal', '-c', 'user.email=rehearsal@example.com', 'commit', '-q', '--no-verify', '-m', `extracted from ${o.ref} at ${sha}`);
    const env = laneEnv(repo, dir);
    if (fs.existsSync(path.join(repo, 'package-lock.json'))) {
      log("== npm ci: the system's own devDependencies");
      run('npm', ['ci', '--no-audit', '--no-fund', '--ignore-scripts', '--loglevel=error'], { cwd: repo, env: npmEnv(env, dir) });
    }
    const lanes = LANES.map(({ name, dir: rel }) => {
      const folder = path.join(repo, rel);
      const tests = fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith('.test.mjs')).sort() : [];
      log(`== the ${name} lane: ${tests.length} files, one at a time`);
      return { name, dir: rel, files: tests.map((t) => runFile(repo, `${rel}/${t}`, env)) };
    });
    return { ref: o.ref, sha, at: new Date().toISOString(), files: { source: plan.tree.length, moved: files }, leaks, lanes };
  } finally {
    if (o.keep) log(`== kept: ${dir}`);
    else fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** @param {Awaited<ReturnType<typeof rehearseTests>>} r */
export function testsVerdictOf(r) {
  const reasons = [];
  for (const lane of r.lanes) {
    const red = lane.files.filter((f) => !f.ok);
    if (!lane.files.length) reasons.push(`the ${lane.name} lane has no tests`);
    else if (red.length) reasons.push(`the ${lane.name} lane fails in ${red.length} of ${lane.files.length} files`);
  }
  if (!r.leaks.ran) reasons.push(`gitleaks did not run (${r.leaks.why})`);
  else if (r.leaks.found.length) reasons.push(`${r.leaks.found.length} gitleaks finding(s) in the tree`);
  return { green: reasons.length === 0, reasons };
}

/** @param {Awaited<ReturnType<typeof rehearseTests>>} r */
export function testsReportOf(r) {
  const v = testsVerdictOf(r);
  const out = [`## The move's tests, rehearsed (#2156): ${v.green ? 'green' : 'red'}`, ''];
  out.push(`\`${r.ref}\` at \`${r.sha.slice(0, 12)}\`, ${r.at.slice(0, 16).replace('T', ' ')} UTC: the system at the root, ${r.files.moved} of the source's ${r.files.source} files, one commit, no product file. Each test file ran alone, with HOME and TMPDIR inside the rehearsal's folder and the stubs first on a PATH built from nothing.`, '');
  out.push(v.green ? '**Green.**' : `**Red:** ${v.reasons.join('; ')}.`, '');
  out.push(`**gitleaks over the tree:** ${r.leaks.ran ? `${r.leaks.found.length} finding(s)` : `not run (${r.leaks.why})`}`, '');
  for (const x of leakRows(r.leaks.found)) out.push(`- ${x.rule} in \`${x.file}\``);
  out.push('| lane | files | failing files | tests passed | tests failed |', '|---|---|---|---|---|');
  for (const l of r.lanes) {
    const sum = (k) => l.files.reduce((n, f) => n + f[k], 0);
    out.push(`| ${l.name} | ${l.files.length} | ${l.files.filter((f) => !f.ok).length} | ${sum('pass')} | ${sum('fail')} |`);
  }
  const red = r.lanes.flatMap((l) => l.files).filter((x) => !x.ok);
  if (red.length) out.push('', ...red.map((f) => `- \`${f.file}\`: ${f.failing.map((t) => cell(short(t))).join('; ') || 'no test reported'}`));
  return out.join('\n');
}

const short = (text, n = 110) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const LIMIT = 60000;

/** The report as Markdown; never a secret's value. */
export function reportOf(r) {
  const v = verdictOf(r);
  const out = [];
  out.push(`## The move, rehearsed (#1600): ${r.leaks ? (v.green ? 'green' : 'red') : 'the paths only'}`, '');
  out.push(`\`${r.ref}\` at \`${r.sha.slice(0, 12)}\`, ${r.at.slice(0, 16).replace('T', ' ')} UTC${r.tools ? `; git filter-repo ${r.tools.filterRepo}, gitleaks ${r.tools.gitleaks}` : ''}. Read-only: a scratch clone, removed at the end; nothing pushed, no repository made, no issue moved.`, '');
  if (r.leaks) out.push(v.green ? '**Green:** no new secret, every moved file reaches its past, and every import of a path left behind is an issue\'s to remove.' : `**Red:** ${v.reasons.join('; ')}.`, '');
  out.push('### What moves, from the boundary', '', '| path | list | why |', '|---|---|---|');
  for (const p of r.plan.paths) out.push(`| \`${p.path}\` | ${p.from} | ${cell(short(p.why))} |`);
  out.push('', "#1428's step 2, phrase by phrase:", '');
  for (const n of NAMED_BY_1428) out.push(`- ${n.phrase}: ${n.carriedBy ? `carried by ${n.carriedBy}${n.note ? ` (${n.note})` : ''}` : `**not moved**: ${n.note}`}`);
  const byTop = new Map();
  for (const p of r.plan.past) {
    const parts = p.old.split('/');
    const k = parts.length > 2 ? `${parts.slice(0, 2).join('/')}/` : parts.length === 2 ? `${parts[0]}/` : '(the root)';
    byTop.set(k, (byTop.get(k) ?? 0) + 1);
  }
  out.push('', `**Past names** (renames, for \`git log --follow\`): ${r.plan.past.length} names of ${new Set(r.plan.past.map((p) => p.now)).size} files kept, ${[...byTop].map(([k, n]) => `\`${k}\` ${n}`).join(', ') || 'none'}.`);
  out.push(r.plan.inUse.length ? `**${r.plan.inUse.length} past name(s) are another file's name today**, whose later commits would travel too: ${r.plan.inUse.map((p) => `\`${p.old}\` (now \`${p.now}\`)`).join(', ')}.` : 'No past name is another file\'s name today.', '');
  out.push(`${r.plan.kept.length} files of ${r.plan.tree.length} move.`, '');
  if (!r.leaks) return out.join('\n');

  out.push('### The result', '');
  out.push(`- **Commits:** ${r.commits.moved} of ${r.commits.source}; **files:** ${r.files.moved} of ${r.files.source}; **packed size:** ${(r.sizeKiB / 1024).toFixed(1)} MiB.`);
  if (r.files.missing.length) out.push(`- **Planned and missing:** ${r.files.missing.map((f) => `\`${f}\``).join(', ')}`);
  if (r.files.extra.length) out.push(`- **In the result and not planned:** ${r.files.extra.map((f) => `\`${f}\``).join(', ')}`);
  out.push(`- **\`git log --follow\`:** ${r.follow.checked - r.follow.short.length} of ${r.follow.checked} moved files reach as many commits as in the source.${r.follow.short.length ? ` Short: ${r.follow.short.map((s) => `\`${s.file}\` ${s.moved}/${s.source}`).join(', ')}` : ''}`, '');

  out.push('### gitleaks over the extracted history', '', 'By rule and file, with the commits each is in; never a value.', '');
  const table = (rows) => (rows.length ? ['| rule | file | commits |', '|---|---|---|', ...rows.map((x) => `| ${x.rule} | \`${x.file}\` | ${x.commits} |`)] : ['none']);
  out.push(`**New** (not in the history baseline, not let go by \`.gitleaks.toml\`): ${r.leaks.new.length}`, '', ...table(leakRows(r.leaks.new)), '');
  out.push(`**Known** (the history baseline, \`.gitleaksignore\`, on the rewritten commits): ${r.leaks.known.length}`, '', ...table(leakRows(r.leaks.known)), '');
  out.push(
    r.leaks.own
      ? `**Let go by the source's \`.gitleaks.toml\` and not by the new repository's own** (\`${OWN_GITLEAKS}\`, which the plain scan read): ${r.leaks.letGo.length}`
      : `**Let go by the source's \`.gitleaks.toml\`**, which stays with the product: the new repository needs these reasons in a file of its own (\`${OWN_GITLEAKS}\`): ${r.leaks.letGo.length}`,
    '',
    ...table(leakRows(r.leaks.letGo)),
    '',
  );

  const rows = breaksByTarget(r.breaks);
  const open = (x) => x.filed === 'not filed';
  out.push('### What would break', '', 'Paths left behind that the moved files name, by the worst way they name them, and how each is accounted for: an issue that removes the line (the dry check\'s `old-path` entries, #1581), a sample the dry check argues (`fixture`, `boundary`, …), or nothing yet.', '');
  out.push('| kind | paths | of them not filed | lines |', '|---|---|---|---|');
  for (const k of KINDS) {
    const of = rows.filter((x) => x.kind === k);
    out.push(`| ${k} | ${new Set(of.map((x) => x.target)).size} | ${new Set(of.filter(open).map((x) => x.target)).size} | ${of.reduce((n, x) => n + x.count, 0)} |`);
  }
  const line = (x) => `| \`${x.target}\` | ${x.kind} | ${x.filed} | ${x.count} | ${x.files.slice(0, 4).map((f) => `\`${f}\``).join(', ')}${x.files.length > 4 ? ` and ${x.files.length - 4} more` : ''} |`;
  const head = ['| path left behind | kind | accounted for | lines | named by |', '|---|---|---|---|---|'];
  const urgent = rows.filter((x) => open(x) && ['import', 'code', 'link'].includes(x.kind));
  out.push('', `**Not filed, and it fails or misleads** (import, code, link): ${urgent.length}`, '', ...(urgent.length ? [...head, ...urgent.map(line)] : ['none']), '');
  out.push('<details><summary>Every path left behind, and the moved files that name it</summary>', '', ...head);
  let size = out.join('\n').length;
  let cut = 0;
  for (const x of rows) {
    const text = line(x);
    if (size + text.length > LIMIT) {
      cut += 1;
      continue;
    }
    size += text.length + 1;
    out.push(text);
  }
  if (cut) out.push('', `${cut} more rows: run with --json for the whole list.`);
  out.push('', '</details>', '');
  return out.join('\n');
}

const USAGE = `node ${systemPrefix()}move/rehearse.mjs --tests | --history | --paths-only [--post <issue>] [--json <file>] [--ref origin/main] [--source <checkout>] [--scratch <folder>] [--filter-repo <exe>] [--gitleaks <exe>] [--keep]`;

/** @param {string[]} argv */
export function parseArgs(argv) {
  const o = { source: process.cwd(), ref: 'origin/main', scratch: os.tmpdir(), filterRepo: 'git-filter-repo', gitleaks: 'gitleaks', pathsOnly: false, tests: false, history: false, keep: false, post: '', json: '' };
  const takes = { '--source': 'source', '--ref': 'ref', '--scratch': 'scratch', '--filter-repo': 'filterRepo', '--gitleaks': 'gitleaks', '--post': 'post', '--json': 'json' };
  const flags = { '--paths-only': 'pathsOnly', '--tests': 'tests', '--history': 'history', '--keep': 'keep' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (flags[a]) o[flags[a]] = true;
    else if (takes[a] && argv[i + 1] !== undefined) o[takes[a]] = argv[(i += 1)];
    else throw new RehearsalError(`unknown argument ${a}\n${USAGE}`);
  }
  if (o.post && !/^\d+$/.test(o.post)) throw new RehearsalError(`--post takes an issue number, not ${o.post}`);
  if ([o.pathsOnly, o.tests, o.history].filter(Boolean).length !== 1) throw new RehearsalError(`name one of --tests (the day's export), --history (filter-repo) or --paths-only\n${USAGE}`);
  return o;
}

/** @param {string[]} argv */
async function main(argv) {
  let o;
  let r;
  try {
    o = parseArgs(argv);
    r = o.tests ? await rehearseTests(o) : await rehearse(o);
  } catch (e) {
    process.stderr.write(`rehearse: ${e instanceof Error ? e.message : e}\n`);
    return 2;
  }
  const verdict = o.tests ? testsVerdictOf(r) : verdictOf(r);
  const text = o.tests ? testsReportOf(r) : reportOf(r);
  process.stdout.write(`${text}\n`);
  if (o.json) fs.writeFileSync(o.json, `${JSON.stringify({ ...r, verdict }, null, 2)}\n`);
  if (o.post) {
    run('gh', ['issue', 'comment', o.post, '--repo', config().repo, '--body-file', '-'], { input: text });
    process.stderr.write(`== posted on #${o.post}\n`);
  }
  return verdict.green ? 0 : 1;
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
