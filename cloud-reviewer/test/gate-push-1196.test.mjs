// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main as gateRowMain, mayPush, previousOf, previousSql, pushFor, pushStep, readPrevious, unreadableOf, unreadablePush, unreadableStep, WINDOW_WAIT, windowOf } from '../../train/gate-row.mjs';
import { parseSignal } from '../../train/dispatch.mjs';
import { busyLine, idleNotice, nextSaved, signal, trainOf } from '../../train/signal.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { FILE, writeUi } from '../../train/watch/ui-settings.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';

// The gate's pauses are warn: these tests push them under all; the level's own are notify-level-1651.test.mjs.
writeUi({ notifications: 'all' });
const root = productRoot();
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const GATE = path.join(systemRoot(), 'train/gate.sh');
const TRAP = path.join(systemRoot(), 'cloud-reviewer/test/bq-trap.mjs');

const row = (verdict, reason = null, extra = {}) => ({ train_issue: 940, car_issue: 947, verdict, reason, recorded_at: new Date(Date.UTC(2026, 9, 17, 12, extra.at ?? 0)).toISOString(), reserve_pct: 10, weekly_reserve_pct: 10, five_hour_left_pct: 50, weekly_left_pct: 50, lanes_running: 0, weekly_ignored: false, ...extra });
const WEEKLY_WAIT = '<10% of the weekly window left, resets 2026-10-20T07:00:00+00:00';
const FIVE_WAIT = '<15% of the 5-hour window left, with 1 lane(s) running';

test('#1196: one pause, one resume, and nothing for a WAIT of minutes', () => {
  const rows = [];
  const step = (r) => {
    const push = pushFor(previousOf(rows, 940), r);
    rows.push(r);
    return push?.kind ?? null;
  };
  assert.equal(step(row('GO', null, { at: 0 })), null, 'a GO with no pause before it');
  assert.equal(step(row('WAIT', WEEKLY_WAIT, { at: 1, weekly_left_pct: 8 })), 'pause');
  assert.equal(step(row('WAIT', WEEKLY_WAIT, { at: 2, weekly_left_pct: 8 })), null, 'two WAITs in a row: one push');
  for (const [i, reason] of ['usage unreadable', 'weekly usage unreadable: ?', 'load 7.2 7.0 above 6, three quarters of 8 cores', 'touches: car #947 overlaps a car in progress; start another, or run the gate again once it is Done', 'lane 1 is held by car #948 of train #940 until …', 'lane lease unreadable: run the gate again in 5 minutes or more'].entries()) {
    assert.equal(windowOf('WAIT', reason), null, reason);
    assert.equal(step(row('WAIT', reason, { at: 3 + i })), null, `no push for: ${reason}`);
  }
  assert.equal(step(row('GO', null, { at: 10 })), 'resume', 'the first GO after the pause, past the minute-WAITs');
  assert.equal(step(row('GO', null, { at: 11, car_issue: 948 })), null, 'the resume is said once');
  assert.equal(step(row('WAIT', 'usage unreadable', { at: 12 })), null, 'a 429 after a GO is no pause');
  assert.equal(step(row('WAIT', FIVE_WAIT, { at: 13 })), 'pause', 'a new pause on the 5-hour window');
  assert.equal(step(row('WAIT', WEEKLY_WAIT, { at: 14 })), null, 'still paused, by the other window: no second push');
  assert.equal(pushFor(previousOf(rows, 941), row('WAIT', WEEKLY_WAIT, { train_issue: 941 }))?.kind, 'pause');
  assert.equal(pushFor(null, row('WAIT', WEEKLY_WAIT, { train_issue: null, car_issue: null })), null);
  assert.equal(mayPush(row('WAIT', WEEKLY_WAIT), { WATCHDOG_NOTIFY_CMD: 'x' }), true);
  assert.equal(mayPush(row('WAIT', 'usage unreadable'), { WATCHDOG_NOTIFY_CMD: 'x' }), false, 'a 429: the journal is not even read');
  assert.equal(mayPush(row('GO'), { RT_QUALITY_OFF: '1' }), false, 'no channel and no journal: nothing is read');
  assert.equal(mayPush(row('GO'), {}), true, 'no channel: the notice is kept in the journal all the same (#1272)');
  assert.equal(mayPush(row('STOP', 'settings: …'), { WATCHDOG_NOTIFY_CMD: 'x' }), false);
});

test('#1196: the pause and the resume say the figure, the reserve and why', () => {
  const pause = pushFor(null, row('WAIT', '<12% of the weekly window left, resets x', { weekly_left_pct: 8.5, weekly_reserve_pct: 12, weekly_resets_at: '2026-10-20T07:00:00.000Z' }));
  assert.equal(pause.message, '⏸️ #940 paused: weekly 8.5% < 12% reserve, resets 2026-10-20 07:00 UTC; car #947 waits, and the gate is run again every 10 minutes');
  const five = pushFor(null, row('WAIT', FIVE_WAIT, { five_hour_left_pct: 9, reserve_pct: 15, lanes_running: 1, five_hour_resets_at: '2026-10-17T20:00:00.000Z' }));
  assert.equal(five.message, '⏸️ #940 paused: 5-hour 9% < 15% reserve (1 lane running), resets 2026-10-17 20:00 UTC; car #947 waits, and the gate is run again every 10 minutes');

  // BigQuery gives a timestamp as seconds (1.7E9 as text): the reset read back from the journal.
  const waited = { verdict: 'WAIT', reason: WEEKLY_WAIT, weekly_resets_at: String(Date.parse('2026-10-20T07:00:00Z') / 1000), weekly_reserve_pct: '10' };
  const at = (extra) => pushFor(waited, row('GO', null, extra), { position: { n: 3, total: 10 } }).message;
  assert.equal(at({ weekly_resets_at: '2026-10-27T07:00:00.000Z' }), '▶️ #940 resumed: car 3/10 #947 started (the weekly window reset)');
  assert.equal(at({ weekly_resets_at: '2026-10-20T07:00:00.000Z', weekly_ignored: true }), "▶️ #940 resumed: car 3/10 #947 started (Weekly window: ignored, the owner's business decision for this train)");
  assert.equal(at({ weekly_resets_at: '2026-10-20T07:00:04.000Z', weekly_reserve_pct: 5 }), '▶️ #940 resumed: car 3/10 #947 started (the weekly reserve is now 5%)', 'seconds of jitter are no reset');
  assert.equal(at({ weekly_resets_at: '2026-10-20T07:00:00.000Z' }), '▶️ #940 resumed: car 3/10 #947 started', 'nothing known: no reason given');
  assert.equal(pushFor(waited, row('GO')).message, '▶️ #940 resumed: car #947 started', 'the plan not read: no place');

  // One pattern, two engines: the SQL carries the same RE2 the rows are classed by here.
  assert.ok(previousSql(940).bigquery.includes(`r'${WINDOW_WAIT}'`));
  assert.ok(previousSql(940).sqlite.includes(`'${WINDOW_WAIT}'`));
  assert.match(previousSql(940).bigquery, /train_issue = 940 AND car_issue IS NOT NULL/);
  assert.match(previousSql(940).bigquery, /ORDER BY recorded_at DESC LIMIT 1$/);
});

test('#1196: an unknown memory sends nothing, a refused push says so', async () => {
  const said = [];
  const sent = [];
  const send = (m) => (sent.push(m), { sent: false, why: 'exit 1' });
  const env = { WATCHDOG_NOTIFY_CMD: 'x' };
  const r = await pushStep({ ok: false, error: 'gate_runs: 503' }, row('WAIT', WEEKLY_WAIT), { env, warn: (l) => said.push(l), send });
  assert.equal(r, null);
  assert.deepEqual(sent, []);
  assert.match(said[0], /^== gate push: not sent \(the train's last pause could not be read: gate_runs: 503\); the verdict stands$/);
  const refused = await pushStep({ ok: true, row: null }, row('WAIT', WEEKLY_WAIT), { env, warn: (l) => said.push(l), send });
  assert.equal(refused.sent, false);
  assert.match(said[1], /^== gate push: not delivered \(exit 1\): ⏸️ #940 paused: weekly 50% < 10% reserve/);
  assert.equal(await pushStep({ ok: true, row: null }, row('WAIT', WEEKLY_WAIT), { env, remembered: false, warn: (l) => said.push(l), send }), null);
  assert.equal(sent.length, 1, 'nothing sent for a run that is not remembered');
  assert.match(said[2], /^== gate push: not sent \(this run's row was not written, so the pause could not be remembered\): ⏸️ #940 paused/);
  assert.equal(await pushStep({ ok: true, row: row('GO') }, row('GO'), { env, remembered: false, warn: (l) => said.push(l), send }), null);
  assert.equal(said.length, 3, 'no push due: nothing said');
  assert.equal((await pushStep({ ok: true, row: null }, row('WAIT', WEEKLY_WAIT), { env: {}, warn: (l) => said.push(l), send })).sent, false);
  assert.deepEqual([sent.length, said.length], [1, 3], 'no channel: the notice goes to the journal alone, never to send, and nothing is said (#1272)');
  assert.deepEqual(await readPrevious(940, { env: { RT_QUALITY_OFF: '1' }, read: () => assert.fail('the journal is off: nothing is read') }), { ok: false, error: 'the journal is off (RT_QUALITY_OFF=1), so the last pause is not known' });
  assert.equal((await readPrevious(940, { env: {}, read: async () => [{ verdict: 'GO' }] })).row.verdict, 'GO');
  assert.equal((await readPrevious(940, { env: {}, read: async () => [] })).row, null, 'no row: the first pause pushes');
  assert.match((await readPrevious(940, { env: {}, read: async () => assert.fail('down') })).error, /down/);
});

const UNREADABLE = 'usage unreadable: HTTPError 429, 3 tries';
const T0 = Date.UTC(2026, 9, 29, 3, 0);
const atMin = (m) => T0 + m * 60_000;

test('#1737: an unreadable run pushes once at 30 minutes, with the last status', () => {
  let runs = {};
  const step = (m, verdict, reason = null, extra = {}) => {
    const r = unreadableStep(runs, { train_issue: 1742, car_issue: 1737, account: 'main', verdict, reason, ...extra }, { nowMs: atMin(m), minutes: 30 });
    runs = r.runs;
    return r.push;
  };
  for (const m of [0, 10, 20, 29]) assert.equal(step(m, 'WAIT', UNREADABLE), null, `${m} min`);
  assert.equal(step(31, 'WAIT', UNREADABLE), '⚠️ #1742 waiting: the usage window has been unreadable for 31 min (last: HTTPError 429, 3 tries); the gate keeps asking every 5 minutes.');
  for (const m of [35, 40]) assert.equal(step(m, 'WAIT', UNREADABLE), null, `${m} min: once a run`);
  assert.equal(step(45, 'GO'), null);
  assert.deepEqual(runs, {}, 'a GO ends every run of the car');
  for (const m of [50, 60, 70]) assert.equal(step(m, 'WAIT', UNREADABLE), null);
  assert.match(step(80, 'WAIT', 'usage unreadable'), /unreadable for 30 min \(last: no reason given\)/, 'a new run pushes again');
  assert.equal(step(90, 'GO'), null);
  step(100, 'WAIT', UNREADABLE);
  assert.equal(step(115, 'WAIT', '<10% of the 5-hour window left'), null);
  for (const m of [120, 130, 140]) assert.equal(step(m, 'WAIT', UNREADABLE), null, 'the window WAIT at 115 restarted the count');
  assert.match(step(150, 'WAIT', UNREADABLE), /for 30 min/);
  runs = {};
  for (const m of [0, 10]) step(m, 'WAIT', UNREADABLE);
  for (const m of [360, 370, 389]) assert.equal(step(m, 'WAIT', UNREADABLE), null, `${m} min: a new run since 360`);
  assert.match(step(390, 'WAIT', UNREADABLE), /for 30 min/);

  runs = {};
  step(0, 'WAIT', `${UNREADABLE}, account main`);
  for (const m of [0, 10, 20]) step(m, 'WAIT', `${UNREADABLE}, account family`, { account: 'family' });
  step(10, 'WAIT', '<10% of the 5-hour window left, account main');
  step(20, 'WAIT', `${UNREADABLE}, account main`);
  assert.equal(step(31, 'WAIT', `${UNREADABLE}, account main`), null, "main's run began at 20");
  assert.equal(step(31, 'WAIT', `${UNREADABLE}, account family`, { account: 'family' }), '⚠️ #1742 waiting: the usage window of account family has been unreadable for 31 min (last: HTTPError 429, 3 tries); the gate keeps asking every 5 minutes.');
  let held = {};
  const dayRow = { train_issue: 1742, car_issue: 1737, account: 'constructor', verdict: 'WAIT', reason: `${UNREADABLE}, account constructor` };
  for (let m = 0; m < 1440; m += 10) {
    const r = unreadableStep(JSON.parse(JSON.stringify(held)), dayRow, { nowMs: atMin(m), minutes: 1440 });
    assert.equal(r.push, null, `${m} min`);
    held = r.runs;
  }
  assert.match(unreadableStep(held, dayRow, { nowMs: atMin(1440), minutes: 1440 }).push, /of account constructor has been unreadable for 1440 min/);
  runs = {};
  for (const m of [0, 40]) assert.equal(step(m, 'WAIT', UNREADABLE, { train_issue: null, car_issue: null }), null);

  assert.deepEqual(unreadableOf('WAIT', 'usage unreadable: HTTPError 429, 3 tries, account main'), { last: 'HTTPError 429, 3 tries', account: 'main' });
  for (const reason of ['weekly usage unreadable: ?', 'lane lease unreadable: run the gate again in 5 minutes or more', '<10% of the weekly window left, resets x']) assert.equal(unreadableOf('WAIT', reason), null, reason);
  assert.equal(unreadableOf('STOP', UNREADABLE), null);
});

test('#1737: gate-row.mjs keeps the run in the waits folder and pushes once', async () => {
  const s = standIns();
  try {
    const waits = path.join(s.bin, 'waits');
    const env = { ...s.env, GATE_WAITS_DIR: waits };
    const run = (m, args, extra = {}) => gateRowMain(['--verdict=WAIT', `--reason=${UNREADABLE}`, '--exit=2', '--account=main', '--test=1', ...args], { env: { ...env, ...extra }, nowMs: atMin(m) });
    const car = ['--train=1742', '--car=1737'];
    for (const m of [0, 10, 29]) await run(m, car);
    assert.deepEqual(s.pushes(), []);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(waits, '1742-1737.unreadable'), 'utf8'))), ['main']);
    await run(31, car);
    assert.deepEqual(s.pushes(), ['⚠️ #1742 waiting: the usage window has been unreadable for 31 min (last: HTTPError 429, 3 tries); the gate keeps asking every 5 minutes.']);
    await run(36, car);
    assert.equal(s.pushes().length, 1);

    for (const m of [0, 40]) await run(m, ['--source=check']);
    assert.equal(s.pushes().length, 1, 'a --check run never pushes');

    await gateRowMain(['--verdict=GO', '--exit=0', '--account=main', '--test=1', ...car], { env, nowMs: atMin(50) });
    assert.ok(!fs.existsSync(path.join(waits, '1742-1737.unreadable')), 'a GO clears the run');
    await run(50, car, { GATE_UNREADABLE_PUSH_MIN: '5' });
    await run(55, car, { GATE_UNREADABLE_PUSH_MIN: '5' });
    assert.match(s.pushes()[1], /for 5 min/);

    const said = [];
    const late = { dir: () => path.join(s.bin, 'w2'), key: '1742:1738', row: { train_issue: 1742, car_issue: 1738, account: 'main', verdict: 'WAIT', reason: UNREADABLE }, env: { HOME: s.bin, WATCHDOG_NOTIFY_CMD: 'x', GATE_UNREADABLE_PUSH_MIN: '5' }, warn: (l) => said.push(l), send: () => ({ sent: false, why: 'exit 1' }) };
    assert.equal(unreadablePush({ ...late, nowMs: T0 }), null);
    assert.equal(unreadablePush({ ...late, nowMs: atMin(5) }).sent, false);
    assert.equal(unreadablePush({ ...late, nowMs: atMin(10) }), null, 'not retried');
    assert.deepEqual(said, ['== gate push: not delivered (exit 1): ⚠️ #1742 waiting: the usage window has been unreadable for 5 min (last: HTTPError 429, 3 tries); the gate keeps asking every 5 minutes.; the verdict stands']);

    const { GATE_WAITS_DIR, ...bare } = env;
    void GATE_WAITS_DIR;
    await gateRowMain(['--verdict=WAIT', `--reason=${UNREADABLE}`, '--exit=2', '--test=1', '--train=1742', '--car=1739'], { env: bare, nowMs: T0 });
    assert.deepEqual(fs.readdirSync(path.join(s.bin, '.rational-trains')), [FILE], 'a test with no waits folder keeps no run');
  } finally {
    s.done();
  }
});

function standIns(extra = []) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-1196-'));
  writeUi({ notifications: 'all' }, bin);
  for (const [name, body] of [['nproc', 'echo 8'], ['pgrep', 'exit 1'], ['sleep', 'exit 0'], ['push', `cat >> "${path.join(bin, 'pushes')}"; echo >> "${path.join(bin, 'pushes')}"`], ['refuse', 'cat > /dev/null; exit 1'], ...extra]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(bin, 'bodies'));
  const plan = ['| # | car | depends on | developer effort |', '|---|---|---|---|', '| 1 | #946: one | — | high (default) |', '| 2 | #947: two | — | high (default) |', '| 3 | #948: three | — | high (default) |'].join('\n');
  const t940 = `**Short name:** T940\n**Version:** 0.5.30\n**State:** running\n\n${plan}\n`;
  const t941 = `**Short name:** T941\n**Weekly window:** ignored\n**Version:** 0.5.31\n**State:** running\n\n${plan.replaceAll('#94', '#95')}\n`;
  fs.writeFileSync(path.join(bin, 'bodies', '940.md'), t940);
  fs.writeFileSync(path.join(bin, 'bodies', '941.md'), t941);
  const cars = (ns) => ns.map((number) => ({ number, status: 'Todo' }));
  fs.writeFileSync(path.join(bin, 'settings.json'), JSON.stringify({ bodies: { 940: t940, 941: t941, 946: '', 947: '', 948: '', 956: '', 957: '', 958: '' }, cars: { 940: cars([946, 947, 948]), 941: cars([956, 957, 958]) }, config: null }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_') && !k.startsWith('BQ_TRAP') && k !== 'WATCHDOG_NOTIFY_CMD'));
  return {
    bin,
    pushes: () => (fs.existsSync(path.join(bin, 'pushes')) ? fs.readFileSync(path.join(bin, 'pushes'), 'utf8').split('\n').filter(Boolean) : []),
    env: { ...env, HOME: bin, PATH: `${bin}:${process.env.PATH}`, GATE_NO_BOARD: '1', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50', GATE_LOADAVG: '0.5 0.5 0.5', GATE_TRAIN_BODY_DIR: path.join(bin, 'bodies'), GATE_SETTINGS_STAND_IN: path.join(bin, 'settings.json'), DISPATCH_DEVELOPER_EFFORT: 'high', GATE_RUNS_FILE: path.join(bin, 'runs.jsonl'), WATCHDOG_NOTIFY_CMD: path.join(bin, 'push') },
    done: () => fs.rmSync(bin, { recursive: true, force: true }),
  };
}
const lastLine = (r) => r.stdout.trim().split('\n').at(-1);

test('#1196: gate.sh pushes the pause once and the resume once', () => {
  const s = standIns();
  try {
    const gate = (car, extra = {}, train = '940') => spawnSync('bash', [GATE, '--train', train, '--car', String(car)], { env: { ...s.env, ...extra }, encoding: 'utf8' });
    const low = { GATE_WEEKLY_LEFT_PCT: '8', GATE_WEEKLY_RESERVE_PCT: '12' };
    const w1 = gate(947, low);
    assert.deepEqual([w1.status, lastLine(w1)], [2, 'GATE: WAIT (<12% of the weekly window left, resets test)']);
    assert.equal(w1.stdout.split('\n')[0], 'reserves: 5-hour 10%, weekly 12%', 'the reserves, from their variables, first');
    assert.deepEqual(s.pushes(), ['⏸️ #940 paused: weekly 8% < 12% reserve, resets at a time the endpoint did not give; car #947 waits, and the gate is run again every 10 minutes']);
    assert.match(w1.stderr, /== gate push: sent: ⏸️ #940 paused/);
    assert.equal(gate(947, low).status, 2);
    assert.equal(gate(947, { GATE_LEFT_PCT: '?' }).status, 2, 'usage unreadable (a 429)');
    assert.equal(gate(947, { GATE_LOADAVG: '7.5 7.5 7.5' }).status, 2, 'the load ceiling');
    assert.equal(s.pushes().length, 1, 'two window WAITs, a 429 and a load WAIT: one push');

    const go = gate(947);
    assert.deepEqual([go.status, lastLine(go)], [0, 'GATE: GO']);
    assert.deepEqual(s.pushes().slice(1), ['▶️ #940 resumed: car 2/3 #947 started (the weekly reserve is now 10%)']);
    assert.equal(gate(948).status, 0);
    assert.equal(s.pushes().length, 2, 'the resume once');

    assert.equal(gate(957, { GATE_LEFT_PCT: '5' }, '941').status, 2);
    assert.match(s.pushes()[2], /^⏸️ #941 paused: 5-hour 5% < 10% reserve, resets/);
    assert.equal(gate(957, { GATE_WEEKLY_LEFT_PCT: '3' }, '941').status, 0, 'weekly 3%, ignored by its line: GO');
    assert.equal(s.pushes()[3], '▶️ #941 resumed: car 2/3 #957 started');
    assert.equal(gate(958, { GATE_LEFT_PCT: '5' }, '941').status, 2);
    const { GATE_SETTINGS_STAND_IN, ...bare } = s.env;
    void GATE_SETTINGS_STAND_IN;
    assert.equal(spawnSync('bash', [GATE, '--train', '941', '--car', '958'], { env: bare, encoding: 'utf8' }).status, 0);
    assert.equal(s.pushes()[5], '▶️ #941 resumed: car #958 started');

    const refused = { WATCHDOG_NOTIFY_CMD: path.join(s.bin, 'refuse') };
    const w2 = gate(947, { ...low, ...refused });
    assert.deepEqual([w2.status, lastLine(w2)], [2, 'GATE: WAIT (<12% of the weekly window left, resets test)']);
    assert.match(w2.stderr, /== gate push: not delivered \(exit 1\): ⏸️ #940 paused/);
    const check = spawnSync('bash', [GATE, '--check'], { env: { ...s.env, ...low }, encoding: 'utf8' });
    assert.equal(check.status, 2);
    assert.equal(s.pushes().length, 6);
    assert.doesNotMatch(check.stderr, /gate push/);
  } finally {
    s.done();
  }
});

// protects: the push command, a secret, readable in the gate's argv through ps for the writer's 75 s
test('#269: the push command reaches the writer in its environment and in no argv', () => {
  const s = standIns([['timeout', `printf '%s\\n' "$*" >> "$(dirname "$0")/argv"\ncase "$*" in *gate-row.mjs*) printf '%s\\n' "\${WATCHDOG_NOTIFY_CMD-unset}" >> "$(dirname "$0")/env" ;; esac\nshift\nexec "$@"`]]);
  try {
    const wait = spawnSync('bash', [GATE, '--train', '940', '--car', '947'], { env: { ...s.env, GATE_WEEKLY_LEFT_PCT: '8', GATE_WEEKLY_RESERVE_PCT: '12' }, encoding: 'utf8' });
    assert.equal(wait.status, 2, wait.stderr);
    assert.equal(s.pushes().length, 1, 'the writer pushed with it');
    const said = (f) => fs.readFileSync(path.join(s.bin, f), 'utf8').trim().split('\n');
    assert.deepEqual(said('env'), [s.env.WATCHDOG_NOTIFY_CMD]);
    assert.ok(said('argv').some((l) => l.includes('gate-row.mjs')));
    assert.deepEqual(said('argv').filter((l) => l.includes(s.env.WATCHDOG_NOTIFY_CMD)), []);
  } finally {
    s.done();
  }
});

test('#1196: a journal that cannot be read sends nothing and changes nothing', () => {
  const s = standIns([['gcloud', 'echo stand-in-token']]);
  const log = path.join(s.bin, 'bq.jsonl');
  try {
    const { RT_QUALITY_OFF, GATE_RUNS_FILE, ...live } = s.env;
    void RT_QUALITY_OFF;
    void GATE_RUNS_FILE;
    const env = { ...live, GATE_RUNS_SEND: '1', NODE_OPTIONS: `--import ${TRAP}`, BQ_TRAP_LOG: log };
    const wait = spawnSync('bash', [GATE, '--train', '940', '--car', '947'], { env: { ...env, GATE_WEEKLY_LEFT_PCT: '3' }, encoding: 'utf8' });
    assert.deepEqual([wait.status, lastLine(wait)], [2, 'GATE: WAIT (<10% of the weekly window left, resets test)']);
    assert.match(wait.stderr, /== gate push: not sent \(the train's last pause could not be read: query: 503 .*\); the verdict stands/);
    const go = spawnSync('bash', [GATE, '--train', '940', '--car', '947'], { env, encoding: 'utf8' });
    assert.deepEqual([go.status, lastLine(go)], [0, 'GATE: GO']);
    assert.deepEqual(s.pushes(), []);
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(calls.map((c) => c.url.replace(/^.*\/(queries|tables\/gate_runs(?:\/insertAll)?)$/, '$1')), ['queries', 'queries', 'tables/gate_runs', 'tables/gate_runs/insertAll', 'queries', 'queries', 'tables/gate_runs', 'tables/gate_runs/insertAll'], 'the memory first (a 5xx asked once more, bigquery.mjs), then the schema read for rt_version (#1749) and the row');

    fs.mkdirSync(path.join(s.bin, '.config', OLD_MACHINE_NAMES.dir), { recursive: true });
    fs.writeFileSync(path.join(s.bin, '.config', OLD_MACHINE_NAMES.dir, 'dispatch.env'), `WATCHDOG_NOTIFY_CMD=${path.join(s.bin, 'push')}\n`);
    const { WATCHDOG_NOTIFY_CMD, ...unnamed } = s.env;
    void WATCHDOG_NOTIFY_CMD;
    assert.equal(spawnSync('bash', [GATE, '--train', '940', '--car', '947'], { env: { ...unnamed, GATE_WEEKLY_LEFT_PCT: '3' }, encoding: 'utf8' }).status, 2);
    assert.deepEqual(s.pushes(), [], 'no channel named by the test: no push');
  } finally {
    s.done();
  }
});

const GO_BOXES = ["## Before the start: the owner's go", '', '- [x] **Authority**', '- [x] **Models**'].join('\n');
const PLAN = ['| # | car | depends on |', '|---|---|---|', '| 1 | #1170: a | — |', '| 2 | #1171: b | — |', '| 3 | #1172: c | — |'].join('\n');
const issueOf = (number, { state, version, name, cars = [] }) => ({
  number,
  title: '',
  state: 'OPEN',
  body: [`**Short name:** ${name}`, version && `**Version:** ${version}`, `**State:** ${state}`, '', GO_BOXES, '', PLAN].filter(Boolean).join('\n'),
  projectItems: { nodes: [] },
  subIssues: { nodes: cars },
});
const running = (cars) => trainOf(issueOf(1162, { state: 'running', version: '0.5.21', name: 'Reader Bugs', cars }));

test('#1196: path busy, who runs and who is next', () => {
  const cars = [{ number: 1170, state: 'CLOSED' }, { number: 1171, state: 'OPEN' }, { number: 1172, state: 'OPEN' }];
  const next = trainOf(issueOf(1188, { state: 'draft', version: '0.5.22', name: 'Window' }));
  const older = trainOf(issueOf(1100, { state: 'draft', version: '0.5.20', name: 'Old' }));
  const noVersion = trainOf(issueOf(1190, { state: 'draft', name: 'Someday' }));
  const r = signal({ trains: [running(cars), next, older, noVersion] });
  assert.equal(r.outcome, 'idle');
  assert.equal(r.line, 'path busy: #1162 Reader Bugs running (car 1/3). Next draft: #1188 Window (waits for the go).');
  assert.equal(r.idleKey, 'idle:1162', 'the key is the running trains, as before');
  const alone = signal({ trains: [running(cars), older] });
  assert.equal(alone.line, 'path busy: #1162 Reader Bugs running (car 1/3). Next: none ready.', 'a draft below the running version is no next');
  assert.match(busyLine([running(cars), trainOf(issueOf(1163, { state: 'running', version: '0.5.21.1', name: 'Touch' }))].map((t) => ({ ...t, effective: 'running' })), []), /^path busy: #1162 Reader Bugs running \(car 1\/3\), #1163 Touch running \(car 0\/3\)\. Next: none ready\.$/);

  let saved = null;
  const step = (result) => {
    const notice = idleNotice(saved, result);
    saved = nextSaved(saved, result, { notice, delivered: true, now: new Date('2026-10-17T12:00:00Z') });
    return notice;
  };
  const first = step(r);
  assert.equal(first.message, 'Train dispatcher: the check passed; path busy: #1162 Reader Bugs running (car 1/3). Next draft: #1188 Window (waits for the go).');
  assert.equal(step(signal({ trains: [running(cars.map((c) => ({ ...c, state: 'CLOSED' }))), next] })), null, 'a car closed: no second push');

  const arrived = trainOf(issueOf(1162, { state: 'arrived', version: '0.5.21', name: 'Reader Bugs' }));
  const idle = signal({ trains: [arrived] });
  assert.equal(idle.line, 'idle: no ready train (the last train, #1162 (Reader Bugs 0.5.21), has arrived)');
  assert.ok(step(idle), 'the running train arrived: a new notice');

  assert.equal(parseSignal(5, `${r.line}\n`).outcome, 'idle');

  // protects: a ready train is promised a start on arrival only when arrival is its last blocker (#876)
  const ready = trainOf(issueOf(1188, { state: 'ready', version: '0.5.22', name: 'Window' }));
  const waits = signal({ trains: [running(cars), ready] });
  assert.equal(waits.outcome, 'red');
  assert.match(waits.line, /^#1188 🔴 red: 1\. #1162 \(Reader Bugs 0\.5\.21\) is running.*; it starts when #1162 arrives$/);
  const gated = signal({ trains: [running(cars), ready], gate: () => ({ go: false, text: 'WAIT' }) });
  assert.equal(gated.outcome, 'red');
  assert.match(gated.line, /^#1188 🔴 red: 1\. .*; 6\. the gate says WAIT/);
  assert.doesNotMatch(gated.line, /starts when/);
  assert.equal(parseSignal(5, `${idle.line}\n`).outcome, 'idle');
  assert.equal(parseSignal(0, `${r.line}\n`).outcome, 'inconsistent');
});

function windowWhy(vars) {
  const src = read(`${systemPrefix()}train/watch/train-watch`).split('\n');
  const from = src.findIndex((l) => l.startsWith('below() {'));
  const start = src.findIndex((l) => l.startsWith('window_why() {'));
  const end = src.findIndex((l, i) => i > start && l === '}');
  assert.ok(from >= 0 && start > from && end > start, 'train-watch defines below and window_why');
  const set = Object.entries({ W5V: '', WKV: '', R5: '', RW: '', WEEKLY: '', ...vars }).map(([k, v]) => `${k}='${v}'`).join('; ');
  const script = `${src[from]}\n${src.slice(start, end + 1).join('\n')}\n${set}\nwindow_why\nprintf '%s' "$WHY"\n`;
  return spawnSync('bash', ['-c', script], { encoding: 'utf8' }).stdout;
}

test("#1196: train-watch gives a delayed train's reason, the reserve from the gate", () => {
  assert.equal(windowWhy({ W5V: '60', WKV: '8', R5: '10', RW: '10', WEEKLY: 'ignored' }), 'weekly 8% < 10% reserve · authority to pass: business decision on a guardrail exception (Weekly window: ignored); the 5-hour window still holds');
  assert.equal(windowWhy({ W5V: '60', WKV: '8', R5: '10', RW: '10', WEEKLY: 'default' }), 'weekly 8% < 10% reserve: the next car waits for the reset');
  assert.equal(windowWhy({ W5V: '60', WKV: '8', R5: '10', RW: '10', WEEKLY: 'unreadable: HTTP 502' }), 'weekly 8% < 10% reserve: the next car waits for the reset', 'unreadable: the gate keeps the reserve');
  assert.equal(windowWhy({ W5V: '60', WKV: '8', R5: '10', RW: '10' }), "weekly 8% < 10% reserve (reading the train's Weekly window line…)");
  assert.equal(windowWhy({ W5V: '12', WKV: '8', R5: '15', RW: '10', WEEKLY: 'ignored' }), '5-hour 12% < 15% reserve: the next car waits for the reset', 'the 5-hour window holds whatever the weekly line says');
  assert.equal(windowWhy({ W5V: '9.5', WKV: '50', R5: '10', RW: '10' }), '5-hour 9.5% < 10% reserve: the next car waits for the reset', 'unrounded, as the gate compares');
  assert.equal(windowWhy({ W5V: '60', WKV: '12', R5: '10', RW: '15', WEEKLY: 'default' }),'weekly 12% < 15% reserve: the next car waits for the reset', 'the reserve as the gate gave it');
  assert.equal(windowWhy({ W5V: '60', WKV: '3', R5: '10', RW: '' }), '', 'the weekly check off (no weekly reserve on the line): nothing holds it');
  assert.equal(windowWhy({ W5V: '60', WKV: '50', R5: '10', RW: '10' }), '');
  assert.equal(windowWhy({ W5V: '5', WKV: '5' }), '', 'no reserves line read: no guess');

  const watch = read(`${systemPrefix()}train/watch/train-watch`);
  assert.doesNotMatch(watch, /under 10%|-lt 10\b|-le 10\b.*reserve/, 'no reserve typed in the view');
  assert.match(watch, /node "\$HERE\/\.\.\/signal\.mjs" --weekly-window "\$N"/, 'the line read the one way the gate reads it');
});
