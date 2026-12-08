// @ts-check
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jobEnv } from './platform.mjs';

export const DEFAULT_SERVICE = 'Claude Code-credentials';
const NOT_FOUND = 44;
const SECURITY_TIMEOUT_MS = 15_000;

/** @typedef {{ name?: string, dir: string }} Account */
/** @typedef {{ status: number | null, stdout?: string, error?: NodeJS.ErrnoException }} RunResult */
/** @typedef {(command: string, args: string[]) => RunResult} Run */

/** stdout only, and a limit: a Keychain dialog in a LaunchAgent is never answered. @type {Run} */
export const runSecurity = (command, args) => spawnSync(command, args, { encoding: 'utf8', timeout: SECURITY_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });

/** Its words name the service and the exit, never what `security` printed. */
export class LoginError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'LoginError';
  }
}

const credentialsFile = (/** @type {Account} */ account) => path.join(account.dir, '.credentials.json');

/**
 * Claude Code's own rule, as its published cli.js names the item: a CLAUDE_CONFIG_DIR adds `-` and the first 8 hex digits of
 * the folder's SHA-256; #193's ci/macos-check.mjs confirms it on a Mac (#192).
 * @param {Account} account @param {NodeJS.ProcessEnv} [env]
 */
export function serviceOf(account, env = process.env) {
  if (path.resolve(account.dir) === path.resolve(env.HOME || os.homedir(), '.claude')) return DEFAULT_SERVICE;
  return `${DEFAULT_SERVICE}-${createHash('sha256').update(account.dir).digest('hex').slice(0, 8)}`;
}

/** Null where there is no `security`, as on Linux. @param {Run} run @param {string[]} args */
function security(run, args) {
  const r = run('security', args);
  return r.error?.code === 'ENOENT' ? null : r;
}

/** Attributes and the exit code only, never `-w`. @param {Account} account @param {{ run?: Run, env?: NodeJS.ProcessEnv }} [o] */
export function signedIn(account, { run = runSecurity, env = process.env } = {}) {
  if (fs.existsSync(credentialsFile(account))) return true;
  return security(run, ['find-generic-password', '-s', serviceOf(account, env)])?.status === 0;
}

/**
 * #1185: `claude auth status` with only what a kicked tick hands its conductor; null where its answer could not be read.
 * @param {Account} account @param {{ run: Run, env: NodeJS.ProcessEnv, home: string, platform: 'linux' | 'darwin', claude?: string | null }} o
 * @returns {boolean | null}
 */
function kickedSignedIn(account, { run, env, home, platform, claude }) {
  const user = env.USER || env.LOGNAME || os.userInfo().username;
  const own = path.resolve(account.dir) === path.resolve(home, '.claude') ? [] : [`CLAUDE_CONFIG_DIR=${account.dir}`];
  const vars = [`HOME=${home}`, `USER=${user}`, `LOGNAME=${env.LOGNAME || user}`, 'SHELL=/bin/sh', `PATH=${jobEnv({ home, platform }).PATH}`, ...own];
  try {
    return JSON.parse(run('sh', ['-c', 'env -i "$@"; exit 0', 'sh', ...vars, claude || path.join(home, '.local', 'bin', 'claude'), 'auth', 'status', '--json']).stdout ?? '').loggedIn === true;
  } catch {
    return null;
  }
}

/** Each account's name where it has no login, and, all signed in, where a kicked tick's `claude auth status` reads none. @param {Account[]} accounts @param {Parameters<typeof kickedSignedIn>[1]} o */
export function loginsOut(accounts, o) {
  const out = accounts.filter((a) => !signedIn(a, o)).map((a) => a.name ?? a.dir);
  return { out, kicked: out.length ? [] : accounts.filter((a) => kickedSignedIn(a, o) === false).map((a) => a.name ?? a.dir) };
}

/**
 * The file first, as on Linux; then the Keychain. Kept in memory only.
 * @param {Account} account @param {{ run?: Run, env?: NodeJS.ProcessEnv }} [o]
 * @returns {string}
 */
export function oauthToken(account, { run = runSecurity, env = process.env } = {}) {
  let text;
  try {
    text = fs.readFileSync(credentialsFile(account), 'utf8');
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error)?.code !== 'ENOENT') throw error;
    const service = serviceOf(account, env);
    const r = security(run, ['find-generic-password', '-s', service, '-w']);
    if (!r) throw error;
    if (r.status !== 0) throw new LoginError(`keychain item ${service} ${r.status === NOT_FOUND ? 'not found' : 'not readable'} (${r.status == null ? 'no answer' : `exit ${r.status}`})`);
    let token;
    try {
      token = JSON.parse(String(r.stdout ?? '')).claudeAiOauth.accessToken;
    } catch {
      token = null;
    }
    if (typeof token !== 'string' || !token) throw new LoginError(`keychain item ${service} holds no Claude login`);
    return token;
  }
  return JSON.parse(text).claudeAiOauth.accessToken;
}
