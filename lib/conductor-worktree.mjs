// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { conductorsDir, readJson, trainLock } from './files.mjs';
import { readIfThere } from './settings.mjs';
import { firstLine } from '../train/command-result.mjs';
import { moveWorktree } from '../train/dispatch-cron.mjs';
import { defaultAccount } from '../train/usage.mjs';
import { productVersionFile } from '../train/watch/rt-version.mjs';

/**
 * @typedef {{ name: string, dir: string }} Account
 * @typedef {(cmd: string, args: string[], opts?: { timeout?: number }) => { status: number | null, stdout: string, stderr: string, error: string | null }} Run
 * @typedef {{ stop?: string, cause?: string, dir: string, flags: string[], context: string, steps: string[] }} Place
 */

/** Only hasTrustDialogAccepted is read, of the folder and each one above it, as Claude Code reads it. @param {string | null} text @param {string} folder */
export function trustedIn(text, folder) {
  let projects;
  try {
    projects = JSON.parse(text ?? '')?.projects;
  } catch {
    return false;
  }
  if (!projects || typeof projects !== 'object') return false;
  for (let dir = path.resolve(folder); ; dir = path.dirname(dir)) {
    if (Object.hasOwn(projects, dir) && projects[dir]?.hasTrustDialogAccepted === true) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

/** @param {string} home @param {string} dir */
const isHome = (home, dir) => path.resolve(dir) === path.resolve(defaultAccount({ HOME: home }).dir);

/**
 * Claude Code reads $CLAUDE_CONFIG_DIR/.claude.json whenever that names the folder, ~/.claude itself too (#1098).
 * @param {string} home @param {string} dir @param {string} [configDir] the CLAUDE_CONFIG_DIR the session starts with
 */
const profileOf = (home, dir, configDir = undefined) => {
  const named = Boolean(configDir?.trim()) && path.resolve(String(configDir)) === path.resolve(dir);
  return path.join(isHome(home, dir) && !named ? home : dir, '.claude.json');
};

/** Throws ConfigError. @param {string} home @param {string} dir @param {string} folder @param {string} [configDir] */
export function trusts(home, dir, folder, configDir = undefined) {
  const text = readIfThere(profileOf(home, dir, configDir));
  return trustedIn(text, folder) || (fs.existsSync(folder) && trustedIn(text, fs.realpathSync(folder)));
}

/** proper-lockfile's, as Claude Code 2.1.333 takes it on its profile: a folder at `${file}.lock` (realpath false), stale past 10 s. */
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 2_000;
const pause = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * #1857 C1: under Claude Code's own lock on the profile, so neither another deployment's start nor a session's write is lost. Throws
 * when it stays held. @template T @param {string} file @param {() => T} act @returns {T}
 */
function underProfileLock(file, act) {
  const lock = `${file}.lock`;
  for (const until = Date.now() + LOCK_WAIT_MS; ; pause(100)) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error)?.code !== 'EEXIST') throw error;
      if (Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0) > LOCK_STALE_MS) fs.rmSync(lock, { recursive: true, force: true });
      else if (Date.now() > until) throw new Error(`${lock} is held`);
    }
  }
  try {
    return act();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

/** @param {string} target the profile's own file @param {string} folder */
function trustOf(target, folder) {
  const was = JSON.parse(fs.readFileSync(target, 'utf8'));
  if (!was || typeof was !== 'object' || Array.isArray(was)) throw new Error(`${target} holds no JSON object`);
  const projects = was.projects && typeof was.projects === 'object' && !Array.isArray(was.projects) ? was.projects : {};
  const keys = [...new Set([path.resolve(folder), ...(fs.existsSync(folder) ? [fs.realpathSync(folder)] : [])])].filter((k) => projects[k]?.hasTrustDialogAccepted !== true);
  return { was, projects, keys };
}

/**
 * #1857: the folder's own hasTrustDialogAccepted in the account's profile, an ancestor's trust never standing in for it; every other
 * field kept. Throws when the profile cannot be read or written. @param {string} file the profile, profileOf's @param {string} folder
 * @param {boolean} dry @returns {string[]} the keys written, or that a dry run would write
 */
function trustFolder(file, folder, dry) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  if (dry) return trustOf(target, folder).keys;
  return underProfileLock(file, () => {
    const { was, projects, keys } = trustOf(target, folder);
    if (!keys.length) return keys;
    const next = { ...was, projects: { ...projects, ...Object.fromEntries(keys.map((k) => [k, { ...projects[k], hasTrustDialogAccepted: true }])) } };
    const tmp = `${target}.rt-${process.pid}`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, target);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error)?.code !== 'EEXIST') fs.rmSync(tmp, { force: true });
      throw error;
    }
    return keys;
  });
}

/** @param {string} file the profile @param {Account} own @param {string} dir @param {boolean} dry @returns {{ note: string, steps: string[] }} note: for the start comment's context */
function trustSaid(file, own, dir, dry) {
  try {
    const keys = trustFolder(file, dir, dry);
    return { note: '', steps: keys.length ? [`${dry ? 'would write' : 'wrote'} Claude Code's trust of ${dir} for ${own.name}`] : [] };
  } catch (error) {
    const failed = `Claude Code's trust of ${dir} not written for ${own.name} (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}): its "trust this folder?" may stand in the pane`;
    return { note: ` (${failed})`, steps: [failed] };
  }
}

/** A path under the home as ~/…, in a line that may be posted: the comment names no home path. @param {string} home @param {string} text */
const tilde = (home, text) => text.replace(new RegExp(`(^|[\\s'"\`(])${home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`, 'g'), '$1~/');

/** @param {string} home @param {string} dir */
export const claudeOn = (home, dir) => (isHome(home, dir) ? 'claude' : `CLAUDE_CONFIG_DIR=${tilde(home, dir)} claude`);

/** @param {string} command @param {string} folder */
export const openOnce = (command, folder) => `open ${command} in ${folder} once and accept "trust this folder?"`;

/** Read from the folder itself, never typed. @param {Run} run @param {string} dir @param {string} what */
function contextOf(run, dir, what) {
  let sha = '';
  let version = null;
  try {
    const r = run('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { timeout: 30_000 });
    sha = r.status === 0 ? r.stdout.trim() : '';
    const file = productVersionFile();
    version = file ? readIfThere(path.join(dir, file))?.trim() : null;
  } catch {
    // Unread, and said so below: the start never waits on its own comment.
  }
  return { sha: sha || '(its commit unread)', line: `Context: ${what} ${sha || '(its commit unread)'}${version ? ` (v${version})` : ''}, in \`${dir}\`` };
}

/** @param {Run} run @param {string} repo @param {string} dir */
function madeOrMoved(run, repo, dir) {
  if (fs.existsSync(dir)) {
    const moved = moveWorktree({ repo, worktree: dir }, run);
    if (moved.fetchFailed) throw new Error(`git fetch failed (${moved.fetchFailed})`);
    return;
  }
  // -f re-adds only this path when deleted by hand but still registered, never a prune; a lock still refuses. #538
  for (const args of [['fetch', '-q', 'origin', 'main'], ['worktree', 'add', '-q', '-f', '--detach', dir, 'origin/main']]) {
    const r = run('git', ['-C', repo, ...args], { timeout: 120_000 });
    if (r.status !== 0) throw new Error(`git ${args[0] === 'fetch' ? 'fetch' : 'worktree add'} failed (${firstLine(r)})`);
  }
}

/**
 * Where #n's conductor starts, made or moved here unless dry, its own trust written in the starting account's profile. A stop starts nothing.
 * @param {{ home: string, env: NodeJS.ProcessEnv, deployment: string | null, checkout: string, repo: string }} c  the tick's config
 * @param {Run} run @param {number} n @param {Account | null} account  null: the tick's own
 * @param {{ dry: boolean, keyed: boolean }} o  keyed: the API key's helper is claude's one --settings
 * @returns {Place}
 */
export function conductorPlace(c, run, n, account, { dry, keyed }) {
  const folder = conductorsDir(c.home, c.deployment);
  const dir = path.join(folder, String(n));
  const own = account ?? (c.env.CLAUDE_CONFIG_DIR ? { name: c.env.CLAUDE_CONFIG_DIR, dir: c.env.CLAUDE_CONFIG_DIR } : defaultAccount({ HOME: c.home }));
  const local = path.join(c.checkout, '.claude', 'settings.local.json');
  const flags = fs.existsSync(local) ? ['--settings', local] : [];
  // An account given starts with configDirOf's CLAUDE_CONFIG_DIR, unset for ~/.claude; the tick's own keeps the tick's.
  const configDir = account ? undefined : c.env.CLAUDE_CONFIG_DIR;
  let why;
  try {
    why = !trusts(c.home, own.dir, folder, configDir) ? `conductors' folder not trusted for ${own.name}: ${openOnce(claudeOn(c.home, own.dir), folder)}` : keyed && flags.length ? `the API key's helper is claude's one --settings, and the primary loads ${local} itself` : null;
  } catch (error) {
    why = `the trust of ${own.name} unread: ${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}`;
  }
  if (why) return { dir: c.checkout, flags: [], context: dry ? '' : tilde(c.home, `${contextOf(run, c.checkout, 'the primary checkout').line} (${why})`), steps: dry ? [tilde(c.home, `would start its conductor in the primary checkout (${why})`)] : [] };
  const profile = profileOf(c.home, own.dir, configDir);
  if (dry) return { dir, flags, context: '', steps: [`would ${fs.existsSync(dir) ? 'move' : 'make'} its worktree ${dir} at origin/main`, ...trustSaid(profile, own, dir, true).steps].map((s) => tilde(c.home, s)) };
  try {
    madeOrMoved(run, c.repo, dir);
  } catch (error) {
    const why = tilde(c.home, String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 300));
    // The cause keys the notice: digits (a timeout's ms) vary between ticks, a cause does not. #538
    return { stop: `its worktree ${tilde(c.home, dir)} was neither made nor moved to origin/main, and nothing in it was changed (${why})`, cause: why.replace(/\d+/g, '#'), dir, flags: [], context: '', steps: [] };
  }
  const trust = trustSaid(profile, own, dir, false);
  const { sha, line } = contextOf(run, dir, 'origin/main');
  return { dir, flags, context: tilde(c.home, `${line}${trust.note}`), steps: [...trust.steps, `its conductor in ${dir} at origin/main ${sha}`].map((s) => tilde(c.home, s)) };
}

/**
 * Never ❌: an untrusted account's conductors start in the primary checkout, and an update's trial refuses a newly red item. #532
 * @param {{ home: string, deployment: string | null, accounts: Account[], stateDir: string, git: (args: string[]) => string | null, install: string }} o
 * @returns {{ ok: true, note: string, warn?: true }}
 */
export function conductorsVerdict({ home, deployment, accounts, stateDir, git, install }) {
  const folder = conductorsDir(home, deployment);
  const untrusted = accounts.filter((a) => !trusts(home, a.dir, folder));
  const train = Number(readJson(trainLock(stateDir))?.train);
  const dir = path.join(folder, String(train));
  const head = train > 0 && fs.existsSync(dir) ? git(['-C', dir, 'rev-parse', '--short', 'HEAD'])?.trim() : null;
  const behind = head ? git(['-C', dir, 'rev-list', '--count', 'HEAD..origin/main'])?.trim() : null;
  const running = train > 0 ? `; #${train}'s conductor runs ${head ? `in its worktree at ${head}, ${behind ?? '?'} commit(s) behind origin/main as last fetched` : 'in the primary checkout'}` : '';
  const where = fs.existsSync(folder) ? folder : `${folder} (not made yet: the wizard's machine-install step makes it, ${install})`;
  if (!untrusted.length) return { ok: true, note: `${where}, trusted in every account (${accounts.map((a) => a.name).join(', ')})${running}` };
  return { ok: true, warn: true, note: `${where}: ${untrusted.map((a) => `${a.name} does not trust it (${openOnce(claudeOn(home, a.dir), folder)})`).join('; ')}, so its conductors start in the primary checkout${running}` };
}
