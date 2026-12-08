import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { bellRow, LEVELS, paneView, pressBell, readBell } from '../../hooks/train-pane.mjs';
import { heldBy, notifyCmd, PENDING } from '../../train/notify.mjs';
import { FILE, LETS_THROUGH, letsThrough, writeUi } from '../../train/watch/ui-settings.mjs';
import { LETS_THROUGH as WATCHDOG_LETS_THROUGH, UI_FILE } from '../../train/watchdog.mjs';

const KIND = Object.freeze({ action: 'question', warn: 'stall', info: 'arrival' });
const NOTIFY = path.join(systemRoot(), 'train/notify.sh');
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `notify-level-1651-${name}-`));
/** @param {string | null} level */
const homeAt = (level) => {
  const home = tmp(`home-${level}`);
  if (level) writeUi({ notifications: level }, home);
  return home;
};

/** notifyCmd with a stand-in journal and push command, under a HOME at `level`: its answer, its rows, and the severities pushed. @param {string} home @param {string} severity */
function sendAt(home, severity) {
  const rows = /** @type {any[]} */ ([]);
  const pushed = /** @type {string[]} */ ([]);
  const spawn = /** @type {any} */ ((/** @type {string} */ _c, /** @type {string[]} */ _a, /** @type {any} */ o) => (pushed.push(o.env.RT_NOTICE_SEVERITY), { status: 0 }));
  const said = notifyCmd(`#1651 a ${severity} notice`, { env: { HOME: home, WATCHDOG_NOTIFY_CMD: 'push' }, spawn, journal: (r) => rows.push(...r), repo: {}, kind: KIND[/** @type {keyof typeof KIND} */ (severity)] });
  return { said, rows: rows.map((r) => [r.severity, r.pushed, r.push_error]), pushed };
}

// protects: a severity the level holds reaching the phone, one it lets through held, a held push read as a failure (retried), or a notice with no row
test('#1651 notify(): each severity under each level, pushed or held, its row written either way', () => {
  for (const level of [...LEVELS, null]) {
    const home = homeAt(level);
    const shown = level ?? 'important';
    for (const severity of ['action', 'warn', 'info']) {
      const r = sendAt(home, severity);
      const through = letsThrough(shown, severity);
      assert.deepEqual(r, through ? { said: true, rows: [[severity, false, PENDING], [severity, true, null]], pushed: [severity] } : { said: null, rows: [[severity, null, heldBy(shown)]], pushed: [] }, `${level ?? 'no file'}: ${severity}`);
    }
  }
  assert.deepEqual(LETS_THROUGH, { important: ['action'], all: ['action', 'warn', 'info'], off: [] }, 'important, the default: action only');
});

/** notify.sh with curl stood in, under a HOME: its exit, stderr, and whether curl ran. @param {string} home */
function notifySh(home) {
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\ncat > "$CURL_BODY"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(home, 'notify.env'), 'NTFY_TOPIC=stand_in_topic\n');
  const body = path.join(home, 'body');
  return (/** @type {Record<string, string>} */ env, /** @type {string[]} */ args = []) => {
    fs.rmSync(body, { force: true });
    const r = spawnSync('bash', [NOTIFY, ...args], { input: '🔴 health: #1651 a notice', env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, RT_NOTIFY_ENV: path.join(home, 'notify.env'), CURL_BODY: body, ...env }, encoding: 'utf8' });
    return { status: r.status, sent: fs.existsSync(body), stderr: r.stderr };
  };
}

// protects: notify.sh, the direct entry point, pushing what the machine's level holds, holding what it lets through, or a held push read as a failure (exit 1)
test('#1651 notify.sh: each RT_NOTICE_SEVERITY under each level; --urgent is action, none given is action, --test always goes', () => {
  for (const level of [...LEVELS, null]) {
    const send = notifySh(homeAt(level));
    const shown = level ?? 'important';
    for (const severity of ['action', 'warn', 'info']) {
      const r = send({ RT_NOTICE_SEVERITY: severity });
      assert.deepEqual([r.status, r.sent], letsThrough(shown, severity) ? [0, true] : [2, false], `${level ?? 'no file'}: ${severity}`);
      if (!r.sent) assert.equal(r.stderr, `notify.sh: held: notifications are ${shown}, and this is ${severity}: nothing sent\n`);
    }
    assert.equal(send({}).sent, shown !== 'off', 'no severity given: action');
    assert.equal(send({ RT_NOTICE_SEVERITY: 'info' }, ['--urgent']).sent, shown !== 'off', '--urgent is action');
    assert.equal(send({ RT_NOTICE_SEVERITY: 'info', RT_NOTIFY_URGENT: '1' }).sent, shown !== 'off');
    assert.equal(send({ RT_NOTICE_SEVERITY: 'info' }, ['--test']).sent, true, 'the owner asked for the test');
  }
  const legacy = tmp('legacy');
  fs.mkdirSync(path.join(legacy, '.gstack'), { recursive: true });
  fs.writeFileSync(path.join(legacy, '.gstack', 'release.lock'), '');
  fs.mkdirSync(path.join(legacy, '.gstack', 'x'));
  writeUi({ notifications: 'off' }, legacy);
  assert.ok(fs.existsSync(path.join(legacy, '.gstack', FILE)), 'the machine root a legacy home keeps');
  assert.equal(notifySh(legacy)({}).sent, false, 'notify.sh reads the same root');
  fs.writeFileSync(path.join(legacy, '.gstack', FILE), '{"status_line":"off","notifications":"loud"}');
  assert.equal(notifySh(legacy)({ RT_NOTICE_SEVERITY: 'warn' }).sent, false, 'a value it does not know: important');
});

/** The installed watchdog, a copy outside any checkout, fired on a heartbeat 41 minutes old under a HOME at `level`. @param {string} level */
function fireWatchdog(level) {
  const home = homeAt(level);
  const lib = path.join(home, '.local/lib/rt-train');
  fs.mkdirSync(lib, { recursive: true });
  fs.copyFileSync(path.join(systemRoot(), 'train/watchdog.mjs'), path.join(lib, 'watchdog.mjs'));
  const out = path.join(home, 'pushed');
  fs.writeFileSync(path.join(lib, 'push'), `#!/bin/sh\n{ printf '%s ' "$RT_NOTICE_SEVERITY"; cat; } >> "${out}"\n`, { mode: 0o755 });
  const beat = path.join(home, '.rational-trains', 'heartbeat-972.json');
  fs.writeFileSync(beat, JSON.stringify({ train: 972, at: new Date(Date.now() - 41 * 60_000).toISOString(), inProgress: [{ car: 1651 }], line: 'in review' }));
  const r = spawnSync(process.execPath, [path.join(lib, 'watchdog.mjs'), '--stale-min', '30'], { env: { PATH: process.env.PATH, HOME: home, WATCHDOG_NOTIFY_CMD: path.join(lib, 'push') }, encoding: 'utf8', timeout: 60_000 });
  return { status: r.status, stdout: r.stdout, pushed: fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null, notified: JSON.parse(fs.readFileSync(beat, 'utf8')).notifiedAt != null };
}

// protects: the standalone watchdog pushing under off, holding its action under important, or retrying a push the level held every run
test('#1651 the installed watchdog: its action pushed under important and all, held under off and never retried', () => {
  for (const level of LEVELS) {
    const r = fireWatchdog(level);
    assert.equal(r.status, 0, r.stdout);
    if (level === 'off') assert.deepEqual([r.pushed, r.notified, r.stdout.includes('NOT delivered')], [null, true, false], 'held: said, not retried');
    else assert.match(String(r.pushed), /^action Watchdog: no heartbeat from train #972's conductor for 41 min/);
  }
  assert.deepEqual([WATCHDOG_LETS_THROUGH, UI_FILE], [LETS_THROUGH, FILE], "the watchdog's copies of ui-settings.mjs's");
});

/** The pane's `$`, its node runs real, under `home`. @param {string} home */
const paneHost = (home) => ({
  plugin: { root: systemRoot() },
  clock: { now: async () => 0 },
  ui: { invalidate() {} },
  process: {
    run: async (/** @type {string[]} */ argv) => {
      const r = spawnSync(process.execPath, argv.slice(1), { env: { ...process.env, HOME: home }, encoding: 'utf8' });
      return { exitCode: r.status, stdout: r.stdout, stderr: r.stderr };
    },
  },
});
const E = Object.fromEntries(['Box', 'Text', 'Button'].map((type) => [type, (/** @type {any} */ props) => ({ type, props })]));
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 10));
};

// protects: a switch that is not always shown, shows another level than the file's, or writes a level the next push does not read
test('#1651 the pane switch writes the setting, and the next push reads it', async () => {
  const home = homeAt(null);
  const $ = paneHost(home);
  const bell = paneView().bell;
  const row = () => bellRow($, E, bell).props.children;
  assert.deepEqual(row().map((/** @type {any} */ n) => n.props.label ?? n.props.children), ['🔔 Notifications:', 'important', 'all', 'off', 'not read yet']);
  await readBell($, bell, 0);
  assert.deepEqual(row().filter((/** @type {any} */ n) => n.props.variant === 'primary').map((/** @type {any} */ n) => n.props.label), ['important']);
  const press = async (/** @type {string} */ level) => {
    row().find((/** @type {any} */ n) => n.props.label === level).props.onPress();
    await settle();
  };
  await press('off');
  assert.equal(row()[0].props.children, '🔕 Notifications:', 'off: still shown, to turn them back on');
  assert.deepEqual([sendAt(home, 'action').said, sendAt(home, 'action').pushed], [null, []]);
  await press('all');
  assert.deepEqual(sendAt(home, 'info').pushed, ['info']);
  const refused = { ...$, process: { run: async () => ({ exitCode: 1, stdout: '', stderr: 'no' }) } };
  bellRow(refused, E, bell).props.children.find((/** @type {any} */ n) => n.props.label === 'off').props.onPress();
  await settle();
  assert.deepEqual(row().slice(-1).map((/** @type {any} */ n) => [n.props.children, n.props.color]), [['not written: off', 'warning']], 'a write that fails says so');
  assert.equal(bell.level, 'all');
});

// protects: #1651 a failed read retried at every redraw, two quick presses leaving the earlier one in the file, or a read begun before a press putting the old level back
test('#1651 the switch: a failed read waits a minute, presses write in their order, a read older than a press is dropped', async () => {
  const runs = /** @type {string[][]} */ ([]);
  const down = { ...paneHost(tmp('down')), process: { run: async (/** @type {string[]} */ argv) => (runs.push(argv), { exitCode: 1, stdout: '', stderr: 'node: not found' }) } };
  const lost = paneView().bell;
  for (const now of [1_000, 2_000, 30_000]) await readBell(down, lost, now);
  assert.equal(runs.length, 1, 'redraws within the minute read nothing more');
  await readBell(down, lost, 61_001);
  assert.equal(runs.length, 2);

  const home = homeAt(null);
  const real = paneHost(home);
  let first = true;
  const slowFirst = { ...real, process: { run: async (/** @type {string[]} */ argv) => {
    if (first) {
      first = false;
      await new Promise((r) => setTimeout(r, 150));
    }
    return real.process.run(argv);
  } } };
  const bell = paneView().bell;
  const off = pressBell(slowFirst, bell, 'off');
  const all = pressBell(slowFirst, bell, 'all');
  await Promise.all([off, all]);
  assert.deepEqual([bell.level, sendAt(home, 'info').pushed], ['all', ['info']], 'the last press is the file');

  let answer = (/** @type {any} */ _v) => {};
  const held = { ...real, process: { run: async (/** @type {string[]} */ argv) => (argv.includes('--notifications') ? real.process.run(argv) : new Promise((r) => (answer = r))) } };
  const late = paneView().bell;
  const read = readBell(held, late, 1_000);
  await pressBell(held, late, 'off');
  answer({ exitCode: 0, stdout: '{"status_line":"auto","notifications":"all"}\n', stderr: '' });
  await read;
  assert.equal(late.level, 'off');
});
