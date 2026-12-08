import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { agentFile, labelOf, renderAgent } from '../../lib/launchd.mjs';
import { checkDeployment, JOB_COMMANDS, MARK } from '../../train/deployment.mjs';
import { unitAgent, WATCHDOG_FILES, watchdogPlaces } from '../../train/machine.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const BLANK_PRODUCT = fs.readFileSync(path.join(systemRoot(), 'ci/test/fixtures/blank-product/rational-trains.product.conf'), 'utf8');
const DOMAIN = `gui/${process.getuid?.()}`;
const COMMANDS = `the commands the scheduled jobs find (${JOB_COMMANDS.join(', ')})`;
const LOGIN_ITEMS = 'switched off in System Settings → General → Login Items ("Allow in the Background"): switch it on';
const PMSET = (ac) => `Battery Power:\n lidwake              1\n sleep                1\n displaysleep         2\nAC Power:\n Sleep On Power Button 1\n displaysleep         10\n sleep                ${ac}\n standby              0\n`;

/**
 * A Mac stood in on any kernel: a scratch home and checkout, and an io that answers each probe the "This machine" items make.
 * @param {{ watchdog?: (agent: string) => string, agentMode?: number, standIn?: string, folder?: string[], script?: string, loaded?: string[], disabled?: string[], missing?: string[], signedIn?: boolean, pmset?: string | null, claudeAt?: string, shellPath?: string, rootEnv?: string, local?: Record<string, string>, files?: string[] }} [o]
 */
function macDeployment(o = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-macos-192-')));
  const home = path.join(dir, 'home');
  const checkout = path.join(home, ...(o.folder ?? ['code']), 'checkout');
  fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
  fs.writeFileSync(path.join(checkout, 'rational-trains.env'), `RT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-repo\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n${o.rootEnv ?? ''}`);
  for (const [name, text] of Object.entries(o.local ?? {})) {
    fs.mkdirSync(path.join(home, '.config', 'rt-train'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'rt-train', name), text);
  }
  for (const file of o.files ?? []) {
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    fs.writeFileSync(path.join(home, file), '{}');
  }
  const claudeAt = (o.missing ?? []).includes('claude') ? null : (o.claudeAt ?? path.join(home, '.local', 'bin'));
  const commandV = ([, , , dirs, name]) => {
    if (path.basename(name) !== 'claude') return (o.missing ?? []).includes(name) ? null : `/opt/homebrew/bin/${name}\n`;
    if (claudeAt == null) return null;
    if (path.isAbsolute(name)) return path.dirname(name) === claudeAt ? `${name}\n` : null;
    return dirs.split(':').includes(claudeAt) ? `${claudeAt}/claude\n` : null;
  };
  fs.writeFileSync(path.join(checkout, 'rational-trains.product.conf'), BLANK_PRODUCT);
  const dispatcher = labelOf('dispatcher');
  const script = path.join(path.dirname(checkout), 'rt-dispatcher', `${systemPrefix()}train/dispatch.sh`);
  fs.mkdirSync(path.dirname(agentFile(home, dispatcher)), { recursive: true });
  fs.writeFileSync(agentFile(home, dispatcher), renderAgent({ label: dispatcher, program: ['/bin/bash', o.script ?? script, '--tick'], minutes: [4, 24, 44] }));
  if (o.watchdog) {
    const from = path.join(path.dirname(checkout), 'rt-dispatcher', systemPrefix());
    const p = watchdogPlaces({ home, deployment: null });
    for (const f of [...WATCHDOG_FILES.map((w) => w.name), ...p.units.map((u) => path.join('systemd', u))]) {
      fs.mkdirSync(path.dirname(path.join(from, 'train', f)), { recursive: true });
      fs.copyFileSync(path.join(systemRoot(), 'train', f), path.join(from, 'train', f));
    }
    fs.mkdirSync(p.dir, { recursive: true });
    for (const w of WATCHDOG_FILES) {
      fs.copyFileSync(path.join(from, 'train', w.name), path.join(p.dir, w.name));
      fs.chmodSync(path.join(p.dir, w.name), w.mode);
    }
    fs.writeFileSync(agentFile(home, labelOf('watchdog')), o.watchdog(unitAgent({ from, home, deployment: null, units: p.units })));
    fs.chmodSync(agentFile(home, labelOf('watchdog')), o.agentMode ?? 0o644);
  }
  const loaded = o.loaded ?? ['dispatcher', 'watchdog'];
  const answers = {
    sw_vers: '15.1\n',
    uname: 'arm64\n',
    sh: (args) => (args[1] === 'PATH=$1; command -v "$2"' ? commandV(args) : args[1] === 'env -i "$@"; exit 0' ? (o.kick?.(args.slice(3)) ?? null) : null),
    security: o.signedIn === false ? null : 'keychain: "login.keychain-db"\n',
    pmset: o.pmset === undefined ? PMSET(0) : o.pmset,
    launchctl: (args) => {
      if (args[0] === 'print-disabled') return `disabled services = {\n${(o.disabled ?? []).map((k) => `\t"${labelOf(k)}" => disabled\n`).join('')}}\n`;
      return args[0] === 'print' && loaded.some((k) => args[1] === `${DOMAIN}/${labelOf(k)}`) ? `${args[1]} = {\n\tstate = waiting\n}\n` : null;
    },
  };
  const refused = (what) => () => {
    throw new Error(`${what}: not asked here`);
  };
  const io = {
    env: { HOME: home, RT_PLATFORM_STANDIN: o.standIn ?? 'darwin', ...(o.shellPath ? { PATH: o.shellPath } : {}) },
    root: checkout,
    home,
    codeRoot: dir,
    probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null },
    logins: { gh: () => null, gcloud: () => null },
    gh: refused('gh'),
    run: (file, args) => {
      const a = answers[file];
      return typeof a === 'function' ? a(args) : (a ?? null);
    },
    query: refused('query'),
    secret: refused('secret'),
    httpStatus: async () => 0,
  };
  return { io, home, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function machineLines(o) {
  const m = macDeployment(o);
  try {
    const { lines } = await checkDeployment(m.io);
    const from = lines.indexOf('This machine');
    const to = lines.findIndex((l, i) => i > from && !l.startsWith('  '));
    return { lines: lines.slice(from + 1, to).map((l) => l.trim()), home: m.home };
  } finally {
    m.done();
  }
}
const lineOf = (lines, label) => lines.find((l) => l.slice(2).startsWith(label)) ?? assert.fail(`no line for ${label}:\n${lines.join('\n')}`);

// protects: a Mac that fails at night (no LaunchAgent, a hidden folder, no login) passing --check
test('#192 a complete Mac: every new item ✅, the platform ❌ while stood in, no crontab or systemd line', async () => {
  const { lines } = await machineLines();
  assert.deepEqual(lines.slice(0, 7), [
    `${MARK.bad} the platform: macOS 15.1 (arm64), stood in by RT_PLATFORM_STANDIN, which is for tests: unset it`,
    `${MARK.ok} ${COMMANDS}`,
    `${MARK.ok} the Claude login`,
    `${MARK.ok} the checkout's folder`,
    `${MARK.ok} sleep on AC: never on AC`,
    `${MARK.ok} the dispatcher's schedule (LaunchAgent)`,
    `${MARK.bad} the dispatcher's worktree: not made: dispatch.sh --install makes it`,
  ]);
  assert.equal(lineOf(lines, 'the watchdog (LaunchAgent)'), `${MARK.ok} the watchdog (LaunchAgent)`);
  assert.ok(!lines.some((l) => /crontab|timer/.test(l)), lines.join('\n'));
});

// protects: each thing a Mac gets wrong silently reading ✅, or ❌ with no step to put it right
test('#192 each macOS item: its ❌ or ➖ and its words', async () => {
  const commands = lineOf((await machineLines({ missing: ['gh', 'claude'] })).lines, COMMANDS);
  assert.match(commands, new RegExp(`^${MARK.bad} .*: gh, claude not on their PATH \\([^)]*/usr/bin[^)]*\\): brew install gh, then brew install --cask claude-code$`));
  assert.equal(lineOf((await machineLines({ missing: ['tmux'] })).lines, COMMANDS).split(': ').at(-1), 'brew install tmux');

  assert.equal(
    lineOf((await machineLines({ signedIn: false })).lines, 'the Claude login'),
    `${MARK.bad} the Claude login: main: no Keychain item and no .credentials.json in its folder, so the gate cannot read the windows: sign in with claude, then /login`,
  );

  for (const folder of [['Documents'], ['Desktop', 'work'], ['Downloads'], ['Library', 'Mobile Documents', 'com~apple~CloudDocs']]) {
    const under = folder[0] === 'Library' ? 'Library/Mobile Documents' : folder[0];
    assert.equal(lineOf((await machineLines({ folder })).lines, "the checkout's folder"), `${MARK.bad} the checkout's folder: under ~/${under}: move it (e.g. ~/code): a LaunchAgent cannot read it without Full Disk Access`, folder.join('/'));
  }
  assert.equal(lineOf((await machineLines({ folder: ['Documentsx'] })).lines, "the checkout's folder"), `${MARK.ok} the checkout's folder`);

  const asleep = `${MARK.notMine} sleep on AC: nights run only while it is awake (System Settings → Battery → Options → Prevent automatic sleeping on power adapter when the display is off)`;
  assert.equal(lineOf((await machineLines({ pmset: PMSET(10) })).lines, 'sleep on AC'), asleep);
  assert.equal(lineOf((await machineLines({ pmset: 'AC Power:\n sleep                1\n' })).lines, 'sleep on AC'), asleep, 'a desktop Mac: AC alone');
  assert.equal(lineOf((await machineLines({ pmset: null })).lines, 'sleep on AC'), `${MARK.notMine} sleep on AC: pmset -g custom gave no sleep setting on AC, so whether it sleeps through the night is not known`);

  const schedule = async (o) => lineOf((await machineLines(o)).lines, "the dispatcher's schedule (LaunchAgent)");
  const fix = `${systemPrefix()}train/dispatch.sh --install from this checkout, or switch it on in Login Items`;
  assert.equal(await schedule({ loaded: ['watchdog'] }), `${MARK.bad} the dispatcher's schedule (LaunchAgent): not loaded: ${fix}`);
  assert.equal(await schedule({ disabled: ['dispatcher'] }), `${MARK.bad} the dispatcher's schedule (LaunchAgent): ${LOGIN_ITEMS}`);
  assert.equal(await schedule({ script: '/elsewhere/train/dispatch.sh' }), `${MARK.bad} the dispatcher's schedule (LaunchAgent): its program is not this deployment's ${systemPrefix()}train/dispatch.sh: ${fix}`);

  const watchdog = async (o) => lineOf((await machineLines(o)).lines, 'the watchdog (LaunchAgent)');
  assert.equal(await watchdog({ loaded: ['dispatcher'] }), `${MARK.bad} the watchdog (LaunchAgent): not loaded: node ${systemPrefix()}train/machine.mjs --watchdog`);
  assert.equal(await watchdog({ loaded: ['dispatcher'], disabled: ['watchdog'] }), `${MARK.bad} the watchdog (LaunchAgent): ${LOGIN_ITEMS}`);
});

// protects: a Mac's watchdog of another release, or a LaunchAgent whose node has moved, reading ✅
test("#396 a Mac compares the watchdog's copies and its LaunchAgent with the dispatcher worktree's", async () => {
  const copies = async (watchdog, agentMode) => lineOf((await machineLines({ watchdog, agentMode })).lines, "the watchdog's installed copies");
  assert.equal(await copies((agent) => agent), `${MARK.ok} the watchdog's installed copies`);
  assert.ok((await copies((agent) => agent, 0o666)).startsWith(`${MARK.bad} the watchdog's installed copies: not mode 644: ${labelOf('watchdog')}.plist: node `));
  const moved = await copies((agent) => agent.split(path.dirname(process.execPath)).join('/a/moved/node/bin'));
  assert.ok(moved.startsWith(`${MARK.bad} the watchdog's installed copies: not the dispatcher worktree's: ${labelOf('watchdog')}.plist (its PATH is not this node's, `), moved);
  assert.ok(moved.endsWith(`${path.join('rt-dispatcher', systemPrefix(), 'train', 'machine.mjs')} --watchdog`), moved);
});

// protects: a platform the system refuses passing the check, or reading as a Mac
test("#192 another platform is ❌ in platformOf's words, and the Linux items stay", async () => {
  const { lines } = await machineLines({ standIn: 'win32' });
  assert.equal(lineOf(lines, 'the platform'), `${MARK.bad} the platform: Rational Trains runs on Linux (WSL counts) and macOS, not on win32; on Windows, use WSL`);
  assert.ok(lineOf(lines, "the dispatcher's crontab line"));
  assert.ok(lineOf(lines, "the watchdog's timer, enabled"));
  assert.ok(!lines.some((l) => /LaunchAgent|checkout's folder|sleep on AC/.test(l)), lines.join('\n'));
});

// protects: claude installed by the suggested brew step still read as not there, with no step that puts it right
test('#335 a claude at a Homebrew prefix or on the shell PATH is found, and named for DISPATCH_CLAUDE', async () => {
  const commands = async (o) => lineOf((await machineLines(o)).lines, COMMANDS);
  const named = (at, file = 'dispatch.env') => `${MARK.bad} ${COMMANDS}: claude is at ${at}/claude, but the dispatcher starts ~/.local/bin/claude: add DISPATCH_CLAUDE=${at}/claude to ~/.config/rt-train/${file}`;
  assert.equal(await commands({ claudeAt: '/opt/homebrew/bin' }), named('/opt/homebrew/bin'));
  assert.equal(await commands({ claudeAt: '/usr/local/bin' }), named('/usr/local/bin'));
  assert.equal(await commands({ claudeAt: '/opt/node/bin', shellPath: '/usr/bin:/opt/node/bin' }), named('/opt/node/bin'));
  assert.equal(await commands({ claudeAt: '/opt/homebrew/bin', rootEnv: 'RT_DEPLOYMENT=shop\n' }), named('/opt/homebrew/bin', 'dispatch-<deployment>.env'));
  assert.match(await commands({ claudeAt: '/opt/node/bin' }), /: claude not on their PATH \([^)]*\): brew install --cask claude-code$/);
  assert.match(await commands({ claudeAt: '/opt/homebrew/bin', missing: ['gh'] }), /: gh not on their PATH \([^)]*\): brew install gh; claude is at \/opt\/homebrew\/bin\/claude, /);
  assert.equal(await commands({ claudeAt: '/opt/homebrew/bin', local: { 'dispatch.env': 'DISPATCH_CLAUDE=/opt/homebrew/bin/claude\n' } }), `${MARK.ok} ${COMMANDS}`);
});

// protects: [1814-9784eb] a Keychain login a kicked conductor cannot find reading ✅ (#1185)
test("#1185 the Claude login is probed with claude auth status in a kicked tick's environment", async () => {
  /** @type {string[]} */
  let seen = [];
  const say = (/** @type {boolean} */ loggedIn) => (/** @type {string[]} */ argv) => ((seen = argv), JSON.stringify({ loggedIn, authMethod: loggedIn ? 'claude.ai' : 'none' }));
  const out = await machineLines({ kick: say(false) });
  assert.equal(lineOf(out.lines, 'the Claude login'), `${MARK.bad} the Claude login: main: \`claude auth status\` reads "not logged in" in a kicked tick's environment (HOME, USER, LOGNAME, SHELL and the jobs' PATH alone), so a conductor that tick starts is logged out: sign in with claude there, then /login`);
  assert.deepEqual(seen.filter((a) => /^(HOME|SHELL)=/.test(a)).concat(seen.slice(-4)), [`HOME=${out.home}`, 'SHELL=/bin/sh', path.join(out.home, '.local', 'bin', 'claude'), 'auth', 'status', '--json']);
  assert.ok(seen.some((a) => /^USER=./.test(a)) && seen.some((a) => /^PATH=.*\/usr\/bin/.test(a)), seen.join(' '));
  assert.equal(lineOf((await machineLines({ kick: say(true) })).lines, 'the Claude login'), `${MARK.ok} the Claude login`);
});

// protects: --check reading the Claude accounts of the code's own checkout instead of --root's deployment
test("#335 the Claude login reads --root's accounts", async () => {
  const { lines } = await machineLines({
    signedIn: false,
    rootEnv: 'RT_DEPLOYMENT=shop\n',
    local: { 'dispatch-shop.env': 'RT_CLAUDE_ACCOUNTS=main=~/.claude,family=~/.claude-family\n' },
    files: [path.join('.claude', '.credentials.json')],
  });
  assert.equal(lineOf(lines, 'the Claude login'), `${MARK.bad} the Claude login: family: no Keychain item and no .credentials.json in its folder, so the gate cannot read the windows: sign in with claude, then /login`);
});
