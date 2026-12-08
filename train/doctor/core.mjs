// @ts-check
import path from 'node:path';

import { signedIn } from '../../lib/claude-login.mjs';
import { runtimeVerdict } from '../../lib/runtime.mjs';
import { API_KEY, claudeAccess, ENV_FILE } from '../../lib/settings.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { folderVerdict, sleepVerdict } from '../deployment.mjs';
import { PUSH_ON, pushesOffWhy } from '../push-verdict.mjs';
import { subscriptionAt } from '../setup/claude-accounts.mjs';
import { masked, readScheduleLine } from '../watch/schedule-line.mjs';
import { defaultAccount } from '../usage.mjs';

const CLAUDE_INSTALL = 'curl -fsSL https://claude.ai/install.sh | bash';

/** [macOS, Linux]; null where the OS needs none. The code host's and the cloud's rows are the wizard's (10-machine.mjs). */
export const INSTALL = Object.freeze({
  node: ['brew install node@24', 'nvm install 24'],
  git: ['brew install git', 'sudo apt install git'],
  claude: ['brew install --cask claude-code', CLAUDE_INSTALL],
  tmux: ['brew install tmux', 'sudo apt install tmux'],
  curl: ['brew install curl', 'sudo apt install curl'],
  crontab: [null, 'sudo apt install cron'],
  flock: [null, 'sudo apt install util-linux'],
});

/**
 * @typedef {'ok' | 'warn' | 'fail'} Level
 * @typedef {{ level: Level, found: string, fix?: string | null, required?: boolean }} Result  required: in place of its check's, for this result alone
 * @typedef {{ status: number | null, stdout: string, stderr: string, error?: NodeJS.ErrnoException }} Ran
 * @typedef {object} Io
 * @property {Record<string, string | undefined>} env
 * @property {string} home
 * @property {string | null} root
 * @property {string} system
 * @property {string} checkout
 * @property {'linux' | 'darwin' | null} platform
 * @property {string | null} platformError
 * @property {boolean} wsl
 * @property {boolean} beforeSetup
 * @property {string} node
 * @property {string} user
 * @property {(cmd: string, args: string[], o?: { timeoutMs?: number }) => Ran} run
 * @property {(file: string) => string | null} read
 * @property {(file: string) => boolean} exists
 * @property {(dir: string) => string[]} list
 * @property {() => import('../../lib/settings.mjs').Settings | null} settings
 * @property {() => { name: string, dir: string }[]} accounts
 * @property {() => boolean} login  `claude auth status`: the subscription, for ~/.claude
 * @property {() => { lines: string[], status: number }} checkSettings
 * @property {boolean} [fresh]  --fresh: a probe asks again whatever its cache holds (#2099)
 * @typedef {'core' | 'code-host' | 'product'} Source
 * @typedef {{ id: string, label: string, required: boolean, platforms: string[], setup?: boolean, source?: Source, run: (io: Io) => Result | null }} Check  run: null prints nothing
 */

/** @param {string} found @returns {Result} */
const ok = (found) => ({ level: 'ok', found });
/** @param {string} found @param {string} fix @returns {Result} */
const fail = (found, fix) => ({ level: 'fail', found, fix });
/** @param {string} found @param {string} fix @returns {Result} */
const warn = (found, fix) => ({ level: 'warn', found, fix });

/** A path under the home as `~/…`, a Windows user's folder as `<user>`, so no user name is printed. @param {string} file @param {string} home */
export const tilde = (file, home) => (file === home || file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file).replace(/^(\/mnt\/[a-z]\/Users\/)[^/]+/i, '$1<user>');

/** Where the shell's PATH, or `dirs`, finds a command; '' for nowhere. @param {Io} io @param {string} name @param {string} [dirs] */
export const where = (io, name, dirs) => (dirs ? io.run('sh', ['-c', 'PATH=$1; command -v "$2"', 'sh', dirs, name]) : io.run('sh', ['-c', 'command -v "$1"', 'sh', name])).stdout.trim();

/** @param {Io} io @param {keyof typeof INSTALL} name */
const installOf = (io, name) => String(INSTALL[name][io.platform === 'darwin' ? 0 : 1]);

const VERSION = /\d+\.\d+(?:\.\d+)?/;
/** @type {Partial<Record<keyof typeof INSTALL, string[]>>} */
const VERSION_ARGS = { git: ['--version'], tmux: ['-V'], curl: ['--version'], claude: ['--version'], flock: ['--version'] };

/** @param {keyof typeof INSTALL} name @param {string[]} [platforms] @returns {Check} */
const tool = (name, platforms = ['any']) => ({
  id: `tool.${name}`,
  label: `${name} installed`,
  required: true,
  platforms,
  run: (io) => {
    const at = where(io, name);
    if (!at) return fail('not on the PATH', installOf(io, name));
    const args = VERSION_ARGS[name];
    if (!args) return ok(tilde(at, io.home));
    const r = io.run(name, args);
    if (r.status !== 0 || r.error) return fail(`${tilde(at, io.home)} found, but ${name} ${args.join(' ')} ${r.error ? `could not run (${r.error.code ?? r.error.message})` : `ended with ${r.status ?? 'a signal'}`}`, installOf(io, name));
    return ok(VERSION.exec(r.stdout.split('\n')[0])?.[0] ?? tilde(at, io.home));
  },
});

/** @param {Io} io @returns {Result} */
function nodeCheck(io) {
  const v = runtimeVerdict({ tree: io.system, node: io.node, run: io.run });
  if (!v.ok) return fail(String(v.reason), String(v.fix));
  return v.warn ? warn(v.line.replace(/^runtime: /, ''), installOf(io, 'node')) : ok(io.node);
}

/** @param {Io} io @returns {Result} */
function loginCheck(io) {
  const settings = io.settings();
  if (settings && claudeAccess(settings) === API_KEY) {
    const mode = `RT_CLAUDE_ACCESS is ${API_KEY}`;
    // The conductor unsets every ANTHROPIC_* and its key helper reads the file alone, as deployment.mjs's keyVerdict holds.
    if (settings.atLevel('anthropicApiKey', 'local')) return ok(`${mode}, a key in a settings file`);
    return fail(`${mode}, and no settings file holds the key (one the shell exports does not reach the conductors)`, `fill in the line ANTHROPIC_API_KEY of ${ENV_FILE} yourself`);
  }
  const accounts = io.accounts();
  const home = path.resolve(defaultAccount(io.env).dir);
  const stored = accounts.filter((a) => signedIn(a, { run: io.run, env: io.env }));
  const subscribed = stored.filter((a) => (a.dir === home ? io.login() : subscriptionAt(/** @type {import('../setup/wizard.mjs').Io} */ (/** @type {unknown} */ (io)), a.dir))).map((a) => a.name);
  if (subscribed.length) return ok(`the subscription${accounts.length > 1 ? `: ${subscribed.join(', ')} of ${accounts.map((a) => a.name).join(', ')}` : ''}`);
  return fail(stored.length ? 'not signed in to the subscription' : 'no saved sign-in the trains can read', 'claude auth login (or run claude and type /login in it)');
}

const MANAGED = Object.freeze({ darwin: '/Library/Application Support/ClaudeCode', linux: '/etc/claude-code' });

/** managed-settings.json, then managed-settings.d/*.json in name order, as Claude Code merges them. @param {Io} io */
const managedFiles = (io) => {
  const dir = MANAGED[io.platform ?? 'linux'];
  const drops = io.list(path.join(dir, 'managed-settings.d')).filter((f) => f.endsWith('.json') && !f.startsWith('.')).sort();
  return [path.join(dir, 'managed-settings.json'), ...drops.map((f) => path.join(dir, 'managed-settings.d', f))];
};

/** @param {any} s */
const autoOff = (s) => s?.disableAutoMode === 'disable' || s?.permissions?.disableAutoMode === 'disable';

/** #1505: read from the files, never by running claude. @param {Io} io @returns {Result} */
function permissionCheck(io) {
  const files = [...io.accounts().map((a) => path.join(a.dir, 'settings.json')), ...managedFiles(io)];
  /** @type {string[]} */ const off = [];
  /** @type {string[]} */ const bypass = [];
  /** @type {string[]} */ const broken = [];
  let read = 0;
  for (const file of files) {
    const text = io.read(file);
    if (text == null) continue;
    read++;
    let s;
    try {
      s = JSON.parse(text);
    } catch {
      broken.push(tilde(file, io.home));
      continue;
    }
    if (autoOff(s)) off.push(tilde(file, io.home));
    else if (s?.permissions?.defaultMode === 'bypassPermissions') bypass.push(tilde(file, io.home));
  }
  const managed = off.some((f) => f.startsWith('/'));
  if (off.length) return fail(`auto mode switched off in ${off.join(', ')}`, `${managed ? 'ask whoever manages this machine to take ' : 'remove '}"disableAutoMode": "disable" out of ${off.join(', ')}: the conductors start with --permission-mode auto, and without it every command waits on a prompt nobody answers`);
  if (bypass.length) return warn(`${bypass.join(', ')} makes bypassPermissions the default for every session on this machine`, `remove "defaultMode": "bypassPermissions" from ${bypass.join(', ')}; the trains start their conductors in auto mode themselves`);
  if (broken.length) return warn(`${broken.join(', ')} is not JSON, so Claude Code skips it`, `correct ${broken.join(', ')} (claude doctor names the error)`);
  return ok(`auto mode not switched off, no bypassPermissions default, ${read} settings file${read === 1 ? '' : 's'} read`);
}

/** checkSettings run once: its own lines say what each item needs, and it prints no value. @param {Io} io @returns {Result} */
function settingsCheck(io) {
  const { lines, status } = io.checkSettings();
  if (!status) return ok('no required group missing');
  const groups = lines.map((l) => /^(\S.*?): missing, required \(/.exec(l)?.[1]).filter(Boolean);
  return fail(groups.length ? `missing: ${groups.join(', ')}` : 'a setting is refused', `node ${systemPrefix()}lib/config.mjs --check`);
}

/** @param {Io} io @returns {Result} */
function folderCheck(io) {
  const v = folderVerdict(io.checkout, io.home);
  if (v.ok) return ok(tilde(io.checkout, io.home));
  const note = String(v.note);
  const at = note.indexOf(': ');
  return fail(note.slice(0, at), note.slice(at + 2));
}

const NO_SLEEP = 'System Settings → Battery → Options → Prevent automatic sleeping on power adapter when the display is off';

/** @param {Io} io @returns {Result} */
function sleepCheck(io) {
  const v = sleepVerdict(io.run('pmset', ['-g', 'custom']).stdout || null);
  return v.ok ? ok(String(v.note)) : warn(String(v.note).replace(/ \(System Settings[^)]*\)$/, ''), NO_SLEEP);
}

/** #2104: files only, as the deployment check's two push rows read them: the dispatcher's cron run has no shell's command. @param {Io} io @returns {Result} */
function pushCheck(io) {
  const s = io.settings();
  const why = pushesOffWhy({ settings: s && { get: (key) => s.atLevel(key, 'local') }, home: io.home, read: io.read });
  return why ? warn(why, PUSH_ON) : ok('WATCHDOG_NOTIFY_CMD set, NTFY_TOPIC in notify.env');
}

/** #2127: the dispatchers' schedule lines, read as every reader reads them; a line none can read is named, its values masked. @param {Io} io @returns {Result} */
function scheduleCheck(io) {
  const r = io.platform === 'darwin' ? io.run(process.execPath, [path.join(io.system, 'train', 'dispatch.mjs'), '--schedule']) : io.run(io.env.DISPATCH_CRONTAB || 'crontab', ['-l']);
  if (r.status !== 0 && !/no crontab/i.test(r.stderr)) return warn(`the schedule is not read (${(r.error?.message ?? r.stderr.trim().split('\n')[0]) || `exit ${r.status}`})`, io.platform === 'darwin' ? `node ${systemPrefix()}train/dispatch.mjs --schedule` : 'crontab -l');
  const lines = r.status === 0 ? r.stdout.split('\n') : [];
  const unread = lines.flatMap((line) => {
    const read = readScheduleLine(line);
    return read && 'unread' in read ? [line.startsWith('!! ') ? read.unread : `${masked(line.trim())}: ${read.unread}`] : [];
  });
  if (unread.length) return warn(unread.join('; '), `${systemPrefix()}train/dispatch.sh --install from its checkout, in manual mode`);
  const read = lines.filter((line) => readScheduleLine(line)).length;
  return ok(`${read} deployment${read === 1 ? '' : 's'} read`);
}

/** The core list: nothing in it names a vendor; the adapters' checks join the same list (#1506). @type {readonly Check[]} */
export const CORE = Object.freeze([
  { id: 'platform', label: 'the platform', required: true, platforms: ['any'], run: (io) => (io.platform ? ok(io.platform === 'darwin' ? 'macOS' : io.wsl ? 'Linux (WSL)' : 'Linux') : fail(String(io.platformError), 'run it on Linux, macOS, or WSL on Windows')) },
  { id: 'node', label: 'Node', required: true, platforms: ['any'], run: nodeCheck },
  tool('git'),
  tool('tmux'),
  tool('curl'),
  tool('claude'),
  tool('crontab', ['linux']),
  tool('flock', ['linux']),
  { id: 'claude.login', label: 'Claude Code signed in', required: true, setup: true, platforms: ['any'], run: loginCheck },
  { id: 'claude.permissions', label: "Claude Code's permission mode", required: true, platforms: ['any'], run: permissionCheck },
  { id: 'settings', label: 'the settings', required: true, setup: true, platforms: ['any'], run: settingsCheck },
  { id: 'push', label: 'the push channel', required: false, platforms: ['any'], run: pushCheck },
  { id: 'schedule.lines', label: "the dispatcher's schedule lines read", required: false, platforms: ['any'], run: scheduleCheck },
  { id: 'macos.folder', label: "macOS: the checkout's folder", required: true, platforms: ['darwin'], run: folderCheck },
  { id: 'macos.sleep', label: 'macOS: sleep on AC', required: false, platforms: ['darwin'], run: sleepCheck },
]);
