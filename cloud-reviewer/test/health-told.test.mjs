// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { stateDir } from '../../lib/files.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { changesOf, LEGACY_FILE, memoryOf, MEMORY_FILE, recordNotice, rulesNow, tellHealth } from '../../train/health-told.mjs';
import { notify, PENDING } from '../../train/notify.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';
import { LOCK_FILE, takeWriteLock } from '../../train/notify-decisions.mjs';
import { REVISION } from '../../train/ride-rungs.mjs';
import { FILE, writeSnapshot } from '../../train/snapshot.mjs';
import { healthOf as healthView, journalReads, machineReads } from '../../train/status/health-view.mjs';
import { DISPOSABLE } from '../../train/uninstall.mjs';

const AT = Date.parse('2026-11-18T12:00:00.000Z');
const H = 3_600_000;
const RULES = Object.freeze({ clearReads: 2, retellMs: 6 * H });
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `health-told-1273-${name}-`));
const SIGNALS = ['journal', 'conductor', 'probe'];
const finding = (/** @type {string} */ id, more = {}) => ({ id, signal: id.split(':')[0], severity: 'red', what: `${id} is broken`, since: null, link: null, source: 'fixture', ...more });
/** @param {any[]} findings @param {Record<string, boolean | null>} [ok] the signals not named pass, but those with a finding */
const healthOf = (findings, ok = {}, revision = 1) => ({ findings, checked: SIGNALS.map((signal) => ({ signal, ok: signal in ok ? ok[signal] : !findings.some((f) => f.signal === signal), why: 'fixture', revision })) });

/** A clock one minute on per call, and a notice that records what it was told. */
function stand() {
  let t = AT;
  const said = /** @type {any[]} */ ([]);
  return { said, now: () => new Date((t += 60_000)), notice: (/** @type {any} */ n) => said.push(n) };
}
/** @param {string} dir @param {ReturnType<typeof stand>} s @param {any} health */
const tick = (dir, s, health) => tellHealth({ dir, health: async () => health, notice: s.notice, now: s.now, rules: () => RULES });

// protects: a red told every tick, or never; its clearing untold, told twice, or told on one read without it (#1273, #1545)
test('#1545 a finding that turns red is one notice, and one more after two reads without it; a tick with nothing new tells nothing', async () => {
  const dir = tmp('once');
  const s = stand();
  const red = finding('conductor:900:2026-11-18T10:00:00.000Z', { link: 'https://example.test/issues/900' });
  await tick(dir, s, healthOf([red]));
  await tick(dir, s, healthOf([{ ...red, what: 'its words moved on' }]));
  assert.deepEqual(s.said, [{ kind: 'health', severity: 'action', train: 900, text: `🔴 health: ${red.what}`, link: red.link }]);
  await tick(dir, s, healthOf([]));
  assert.deepEqual([s.said.length, memoryOf(dir).told[red.id].misses], [1, 1], 'one read without it clears nothing');
  await tick(dir, s, healthOf([]));
  assert.deepEqual(s.said.slice(1), [{ kind: 'recovered', severity: 'info', train: 900, text: `✅ health, cleared: ${red.what}`, link: red.link }]);
  assert.deepEqual([memoryOf(dir).told, Object.keys(memoryOf(dir).cleared)], [{}, [red.id]]);
  await tick(dir, s, healthOf([finding('probe:app:2026-11-18T11:00:00.000Z', { severity: 'amber' })]));
  assert.deepEqual([s.said.length, s.said[2].severity, s.said[2].train], [3, 'warn', null], 'amber waits for nobody; a probe names no train');
  assert.ok(DISPOSABLE.test(MEMORY_FILE) && DISPOSABLE.test(LEGACY_FILE), 'the uninstall removes both memories');
  assert.deepEqual(rulesNow(), RULES, 'RT_HEALTH_CLEAR_READS 2, RT_HEALTH_RETELL_HOURS 6');
  assert.deepEqual(rulesNow(() => ({ get: () => 'x' })), RULES, 'unreadable: the defaults');
});

// protects: a source that could not be read taken for a recovery, or one incident's end read from another's (#1273)
test('#1273 an unread check keeps a told finding and says nothing; one still failing keeps it while telling its new incident', async () => {
  const dir = tmp('unread');
  const s = stand();
  const old = finding('journal:2026-11-18T09:00:00.000Z');
  await tick(dir, s, healthOf([old]));
  for (let i = 0; i < 3; i += 1) await tick(dir, s, healthOf([], { journal: null }));
  assert.deepEqual([s.said.length, Object.keys(memoryOf(dir).told)], [1, [old.id]], 'ok null: no recovery');
  const next = finding('journal:2026-11-18T11:00:00.000Z');
  await tick(dir, s, healthOf([next]));
  assert.deepEqual([s.said.map((n) => n.kind), Object.keys(memoryOf(dir).told).sort()], [['health', 'health'], [old.id, next.id]]);
  await tick(dir, s, healthOf([]));
  await tick(dir, s, healthOf([]));
  assert.deepEqual(s.said.slice(2).map((n) => n.text), [`✅ health, cleared: ${old.what}`, `✅ health, cleared: ${next.what}`]);
  assert.deepEqual(changesOf(healthOf([]), { told: {}, cleared: {}, observed_at: null }, { ...RULES, at: new Date(AT).toISOString() }), { told: {}, cleared: {}, notices: [] });
});

/** recordNotice into a stand-in journal and a stand-in push command, under a HOME whose level is `level`: each row, and each push's severity. @param {string} level */
function channel(level) {
  const rows = /** @type {any[]} */ ([]);
  const pushes = /** @type {string[]} */ ([]);
  const home = tmp(`home-${level}`);
  writeUi({ notifications: level }, home);
  const env = { HOME: home, WATCHDOG_NOTIFY_CMD: 'push' };
  const spawn = /** @type {any} */ ((/** @type {string} */ _c, /** @type {string[]} */ _a, /** @type {any} */ o) => (pushes.push(o.env.RT_NOTICE_SEVERITY), { status: 0 }));
  return { rows, pushes, notice: (/** @type {any} */ n) => recordNotice(n, { journal: (r) => rows.push(...r), repo: {}, env, spawn }) };
}
const LEVELS = ['reviewers', 'test_cost', 'ride_check'];
/** @param {any[]} findings */
const levelHealth = (findings) => ({ findings, checked: LEVELS.map((signal) => ({ signal, ok: !findings.some((f) => f.signal === signal), why: 'fixture', revision: 1 })) });
/** @param {string} dir @param {ReturnType<typeof channel>} c @param {any} health @param {number} min */
const tellAt = (dir, c, health, min) => tellHealth({ dir, health: async () => health, notice: c.notice, now: () => new Date(AT + min * 60_000), rules: () => RULES });

const TOLD = [['health', 'warn', '🟠'], ['health', 'info', 'ℹ️'], ['health', 'action', '🔴'], ['recovered', 'info', '✅'], ['recovered', 'info', '✅'], ['recovered', 'info', '✅'], ['health', 'action', '🔴']];

for (const level of ['important', 'all', 'off']) {
  // protects: #1651 over #1545: a red that misses the phone under important, an amber, an info or a recovery that reaches it, any push under off, or a held notice with no row
  test(`#1651 the health producer under ${level}: a red, an amber, an info, their clearing and a flap, each a row, pushed as the level lets through`, async () => {
    const dir = tmp(`levels-${level}`);
    const c = channel(level);
    const found = [finding('reviewers:kimi_agentic:1351', { severity: 'amber' }), finding('ride_check:890:arrived', { severity: 'info', what: 'train #890 arrived, not closed' }), finding('test_cost:2026-11-13', { signal: 'test_cost' })];
    await tellAt(dir, c, levelHealth(found), 1);
    assert.equal(memoryOf(dir).told['ride_check:890:arrived'].train, 890);
    await tellAt(dir, c, levelHealth(found), 2);
    for (let min = 3; min < 5; min += 1) await tellAt(dir, c, levelHealth([]), min);
    for (let min = 5; min < 13; min += 1) await tellAt(dir, c, levelHealth(min % 2 ? [found[2]] : []), min);
    const through = (/** @type {string} */ severity) => level === 'all' || (level === 'important' && severity === 'action');
    const last = c.rows.filter((r) => r.push_error !== PENDING).map((r) => [r.kind, r.severity, r.text.split(/ health/)[0], r.pushed, r.push_error]);
    assert.deepEqual(last, TOLD.map(([kind, severity, mark]) => [kind, severity, mark, through(severity) ? true : null, through(severity) ? null : `held: notifications are ${level}`]), 'a flap inside the hysteresis is one notice');
    assert.deepEqual(c.pushes, TOLD.map(([, severity]) => severity).filter(through), 'each push carries its severity to the command');
  });
}

// protects: an older observation that waited out a stale lock undoing a newer writer's decision (#1273)
test('#1273 an observation older than the memory decides nothing; a health read that fails or hangs is no decision', async () => {
  const dir = tmp('older');
  const red = finding('journal:2026-11-18T09:00:00.000Z');
  /** @type {(v: any) => void} */
  let answer = () => {};
  const said = /** @type {any[]} */ ([]);
  const at = (/** @type {number} */ min, /** @type {any} */ h) => tellHealth({ dir, health: async () => h, notice: (n) => said.push(n), now: () => new Date(AT + min * 60_000), rules: () => RULES });
  const slow = tellHealth({ dir, health: () => new Promise((r) => (answer = r)), notice: (n) => said.push(n), now: () => new Date(AT), rules: () => RULES });
  await at(1, healthOf([red]));
  await at(2, healthOf([]));
  await at(3, healthOf([]));
  answer(healthOf([red]));
  assert.deepEqual(await slow, { said: [], decided: false });
  assert.deepEqual([said.map((n) => n.kind), memoryOf(dir).told, memoryOf(dir).observed_at], [['health', 'recovered'], {}, new Date(AT + 180_000).toISOString()]);
  await assert.rejects(tellHealth({ dir, health: async () => Promise.reject(new Error('down')), notice: () => true }), /down/);
  await assert.rejects(tellHealth({ dir, health: () => new Promise(() => {}), notice: () => true, readMs: 50 }), /no answer in 0.05 s/);
  assert.equal(memoryOf(dir).observed_at, new Date(AT + 180_000).toISOString(), 'the memory as it was');
});

const UNREAD = { from: 'fixture', why: 'not read in this test' };
/** @param {number} min @param {string} note */
const tickAt = (min, note) => `${new Date(AT + min * 60_000).toISOString().slice(0, 19)}Z | - | idle | idle: no ready train | ${note}`;
/** @param {string} holder */
const busyNote = (holder) => `activation: nothing activated, an activation runs: it holds /h/.rational-trains/activation.lock, still after 300 s of waiting; ${holder} (exit 3)`;
/** Every source unread but the dispatcher's log, so activation_lock alone can turn red. @param {any} log @param {number | null} busyTicks */
const lockOf = (log, busyTicks) =>
  healthView({ now: new Date(AT + 3_600_000), clock: null, health: UNREAD, versions: UNREAD, lastTick: null, beats: UNREAD, log, paused: UNREAD, journal: { from: 'fixture' }, pull: UNREAD, lastGood: null, reviewers: UNREAD, costs: UNREAD, nightly: UNREAD, usage: UNREAD, trains: UNREAD, newest: UNREAD, probes: UNREAD, rides: UNREAD, reserves: null, repo: null, busyTicks });
/** @param {string[]} lines @param {number | null} busyTicks */
const lockHealth = (lines, busyTicks) => lockOf({ from: '/l/dispatcher.log', value: `${lines.join('\n')}\n` }, busyTicks);

// protects: #1163 a waiting release told never, at another count than DISPATCH_BUSY_PUSH_AFTER, or once per holder its busy line names
test('#1163 N ticks in a row that lost activation.lock are one notice however each names its holder, and one more once ticks take it', async () => {
  const holders = ['held by update-migrate.mjs --machine of shop (pid 41) since 2026-11-18T11:58:00.000Z', 'held by the activation (tick) of books (pid 42) since 2026-11-18T12:19:00.000Z', 'its holder left no note (a release before #1163, or one taking the lock this instant)', 'held by session-hook-install.mjs --install (pid 43) since 2026-11-18T12:59:00.000Z'];
  const busy = holders.map((h, i) => tickAt(i * 20, busyNote(h)));
  const dir = tmp('busy');
  const s = stand();
  for (let n = 1; n <= busy.length; n += 1) await tick(dir, s, lockHealth(busy.slice(0, n), 2));
  assert.deepEqual(s.said.map((n) => n.text), ["🔴 health: 2 ticks in a row lost the machine's activation lock (activation.lock) since 2026-11-18T12:00:00Z, the last held by the activation (tick) of books (pid 42): a new release waits unseen (#1163)"]);
  await tick(dir, s, lockHealth([...busy, tickAt(80, 'worktrees: 0 removed')], 2));
  await tick(dir, s, lockHealth([...busy, tickAt(80, 'worktrees: 0 removed'), busyNote('x')], 2));
  assert.deepEqual([s.said.map((n) => n.kind), memoryOf(dir).told], [['health', 'recovered'], {}], 'a line with no stamp is no tick');

  for (const [most, notices] of /** @type {const} */ ([[5, 0], [null, 1]])) {
    const t = stand();
    const into = tmp(`busy-${most}`);
    for (let n = 1; n <= busy.length; n += 1) await tick(into, t, lockHealth(busy.slice(0, n), most));
    assert.equal(t.said.length, notices, `DISPATCH_BUSY_PUSH_AFTER ${most ?? 'unread: 3'}`);
  }
});

// protects: [1829-64bf10] a DISPATCH_BUSY_PUSH_AFTER of 999, which the settings accept, never reached because the log's 128 KiB tail holds fewer ticks
test('[1829-64bf10] 999 long ticks in a row that lost the lock turn red at 999; a cut read too short to judge says so', () => {
  const dir = tmp('busy-999');
  const log = path.join(dir, 'dispatcher.log');
  const long = (/** @type {number} */ i, /** @type {string} */ note) => `${new Date(AT + i * 60_000).toISOString().slice(0, 19)}Z | - | idle | ${'x'.repeat(1500)} | ${note}`;
  const busy = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => long(i + 1, busyNote('held by the activation (tick) of books (pid 42) since 2026-11-18T12:00:00.000Z')));
  const settings = () => ({ get: (/** @type {string} */ k) => (k === 'busyPushAfter' ? '999' : null) });
  const health = (/** @type {number} */ n) => {
    fs.writeFileSync(log, `${[long(0, 'worktrees: 0 removed'), ...busy(n)].join('\n')}\n`);
    assert.ok(fs.statSync(log).size > 10 * 128 * 1024, 'the streak is longer than the old tail');
    const r = machineReads({ stateDir: () => dir, beatDir: () => dir, log: () => log, home: dir, settings });
    return lockOf(r.log, r.busyTicks);
  };
  const red = health(999).findings.find((/** @type {any} */ f) => f.signal === 'activation_lock');
  assert.equal(red?.what.split(' since ')[0], "999 ticks in a row lost the machine's activation lock (activation.lock)");
  assert.equal(red?.since, `${new Date(AT + 60_000).toISOString().slice(0, 19)}Z`, "the streak's first tick, however far back");
  const under = health(998).checked.find((/** @type {any} */ c) => c.signal === 'activation_lock');
  assert.equal(under?.why, '998 tick(s) in a row lost the activation lock, under 999');
  const short = lockOf({ from: '/l/dispatcher.log', value: `${busy(5).join('\n')}\n`, cut: true }, 999);
  const said = short.checked.find((/** @type {any} */ c) => c.signal === 'activation_lock');
  assert.deepEqual([said?.ok, short.findings.length], [null, 0]);
  assert.equal(said?.why, 'the 5 tick(s) read from /l/dispatcher.log all lost the activation lock, and the older ones were not read: too few to judge against 999');
  assert.equal(said?.revision, 2, 'an older evaluator, which read 128 KiB, never clears what this one tells');
  const capped = (/** @type {number} */ n) => lockOf({ from: '/l/dispatcher.log', value: `${busy(n).slice(1).join('\n')}\n`, cut: true }, 3).findings[0];
  assert.deepEqual([capped(5).id, capped(6).id], ['activation_lock:before-the-read', 'activation_lock:before-the-read'], 'a streak older than the read is one incident while it lasts');
  assert.match(capped(6).what, /^5 or more ticks in a row lost the machine's activation lock \(activation\.lock\) since before /);
});

const writer = (/** @type {string} */ dir, /** @type {any} */ tell) => writeSnapshot({ by: 'heartbeat', dir, env: { RT_INBOX: 'folder:/nowhere/inbox' }, queryImpl: async () => [], versionsImpl: () => null, closeoutImpl: () => null, inboxImpl: async () => [], now: () => new Date(AT), send: () => true, warn: () => {}, tell });

// protects: two writers at once each telling the same red, a tell outside the write lock, or a notice the journal does not hold once (#1273)
test("#1273 concurrent snapshot writers tell a red once, under the write lock, as one row of notifications_latest; a reader's write, or one into another folder, tells nothing", async () => {
  const dir = tmp('writers');
  const rows = /** @type {any[]} */ ([]);
  const red = finding('journal:2026-11-18T09:00:00.000Z');
  let t = AT;
  const tell = (/** @type {any[]} */ findings) => ({
    health: async () => healthOf(findings),
    now: () => new Date((t += 1000)),
    rules: () => RULES,
    notice: (/** @type {any} */ n) => (assert.ok(fs.existsSync(path.join(dir, LOCK_FILE)), 'told under the lock'), notify({ source: 'health-told', ...n }, { push: null, journal: (r) => rows.push(...r), now: () => new Date(t), repo: {} })),
  });
  const held = await takeWriteLock(dir);
  const both = Promise.all([writer(dir, tell([red])), writer(dir, tell([red])), writer(dir, tell([red]))]);
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(rows, [], 'nobody tells while another writer holds the lock');
  held?.();
  assert.ok((await both).every((o) => o.local === path.join(dir, FILE)));
  await writer(dir, tell([]));
  await writer(dir, tell([]));
  const fx = fixtureJournal({ rows: { notifications: rows } });
  const got = fx.query('SELECT source, kind, severity, text, pushed FROM `{{project}}.{{dataset}}.notifications_latest` ORDER BY recorded_at');
  assert.deepEqual(got.map((r) => [r.source, r.kind, r.severity, r.text]), [['health-told', 'health', 'action', `🔴 health: ${red.what}`], ['health-told', 'recovered', 'info', `✅ health, cleared: ${red.what}`]]);
  fx.close();

  const quiet = (/** @type {string} */ into, /** @type {'reader' | 'heartbeat'} */ by) => writeSnapshot({ by, dir: into, env: { RT_INBOX: 'folder:/nowhere/inbox' }, queryImpl: async () => [], versionsImpl: () => null, closeoutImpl: () => null, inboxImpl: async () => [], warn: (l) => assert.fail(l) });
  const [other, own] = [tmp('other'), stateDir()];
  for (const [into, by] of /** @type {const} */ ([[other, 'heartbeat'], [own, 'reader']])) await quiet(into, by);
  assert.deepEqual([other, own].map((d) => fs.existsSync(path.join(d, MEMORY_FILE))), [false, false], "another folder, or a reader's write: no tell");
  await quiet(own, 'heartbeat');
  assert.equal(typeof memoryOf(own).observed_at, 'string', "a heartbeat's write into the state folder reads the health tool and tells");
});

/** Every source unread but those given. @param {Record<string, any>} o */
const readsOf = (o) => healthView({ now: new Date(AT), clock: null, health: UNREAD, versions: UNREAD, lastTick: null, beats: UNREAD, log: UNREAD, paused: UNREAD, journal: { from: 'fixture' }, pull: UNREAD, lastGood: null, reviewers: UNREAD, costs: UNREAD, nightly: UNREAD, usage: UNREAD, trains: UNREAD, newest: UNREAD, probes: UNREAD, rides: UNREAD, reserves: null, repo: null, ...o });
const ago = (/** @type {number} */ min) => new Date(AT - min * 60_000).toISOString();
const rung = (/** @type {string} */ mark, /** @type {string} */ name) => ({ mark, rung: name, text: `${name} waits` });

// protects: #1478 a quota, a balance or a cost jump red on the strip, an arrived train's wait unseen or a ⚪ listed, nightly or probe no longer red, the order not red, amber, info
test('#1478 health: reviewers failing and the cost jump amber, an arrived train with only ⏳ one info (with a ❌ red), nightly missing and a probe down red; red, amber, info', () => {
  const waits = [rung('✅', 'cars'), rung('⏳', 'close-out'), rung('⏳', 'retrospective'), rung('⚪', 'telemetry')];
  const h = readsOf({
    reviewers: { from: 'r', value: [1, 2, 3, 4, 5].map((pr) => ({ reviewer_key: 'kimi_agentic', pr: 1360 - pr, landed_at: ago(pr * 60), failed: pr <= 3 ? 'quota' : null })) },
    costs: { from: 'c', value: Array.from({ length: 15 }, (_, i) => ({ day: new Date(AT - (14 - i) * 864e5).toISOString().slice(0, 10), cost_usd: i === 14 ? 25 : 10 })) },
    nightly: { from: 'n', value: [{ run_id: 'n1', started_at: ago(30 * 60), verdict: 'PASSED' }] },
    probes: { from: 'p', value: [{ target: 'app', recorded_at: ago(5), ok: false, reason: 'HTTP 502' }] },
    rides: { from: 'ride_check', value: [{ train: 890, state_at: ago(3000), link: null, from: 'ride_check', rungs: waits }, { train: 880, state_at: ago(4000), link: null, from: 'ride_check', rungs: [...waits, rung('❌', 'tests')] }] },
  });
  assert.deepEqual(h.findings.map((f) => [f.signal, f.severity]), [['ride_check', 'red'], ['nightly_coverage', 'red'], ['probe', 'red'], ['test_cost', 'amber'], ['reviewers', 'amber'], ['ride_check', 'info']]);
  assert.deepEqual([h.findings[5].id, h.findings[5].what], ['ride_check:890:arrived', 'train #890 arrived, not closed: ⏳ close-out: close-out waits; ⏳ retrospective: retrospective waits']);
  const waiting = readsOf({ rides: { from: 'ride_check', value: [{ train: 890, state_at: ago(3000), link: null, from: 'ride_check', rungs: waits }] } });
  assert.deepEqual([waiting.findings.length, waiting.checked.find((c) => c.signal === 'ride_check')?.ok], [1, true], 'an info alone passes, so a told red beside it clears');
  assert.deepEqual(h.checked.filter((c) => ['ride_check', 'probe'].includes(c.signal)).map((c) => [c.signal, c.revision, c.entities]), [['probe', 1, undefined], ['ride_check', REVISION, { 890: true, 880: false }]]);
});

const told = (/** @type {string} */ signal, /** @type {boolean | null} */ pushed, tries = 1) => ({ signal, severity: 'red', what: `${signal} was red`, train: null, link: null, at: new Date(AT).toISOString(), tries, pushed });

// protects: #1478 a red told before the levels kept red, recovered as a red; #1545 the memory of a release before it lost, or its delivery state
test('#1545 the memory of a release before it seeds this one, its delivery state kept; a told red that is amber now takes amber once, as a row', async () => {
  const dir = tmp('moved');
  const before = { 'reviewers:deepseek_agentic:1350': told('reviewers', true), 'reviewers:kimi_agentic:1351': told('reviewers', false, 2), 'test_cost:2026-11-13': told('test_cost', null) };
  fs.writeFileSync(path.join(dir, LEGACY_FILE), JSON.stringify({ told: before, observed_at: new Date(AT).toISOString() }));
  const now = Object.keys(before).map((id) => finding(id, { severity: 'amber', signal: id.split(':')[0], what: `${id.split(':')[0]} was red` }));
  const c = channel('off');
  await tellAt(dir, c, levelHealth(now), 1);
  assert.deepEqual(c.rows.map((r) => [r.severity, r.text.slice(0, 2), r.pushed]), [['warn', '🟠', null], ['warn', '🟠', null], ['warn', '🟠', null]]);
  assert.deepEqual(Object.values(memoryOf(dir).told).map((t) => [t.severity, t.tries, t.pushed]), [['amber', 1, true], ['amber', 2, false], ['amber', 1, null]]);
  await tellAt(dir, c, levelHealth(now), 2);
  assert.equal(c.rows.length, 3, 'moved once');
  await tellAt(dir, c, levelHealth([]), 3);
  await tellAt(dir, c, levelHealth([]), 4);
  assert.deepEqual(c.rows.slice(3).map((r) => [r.kind, r.pushed]), [['recovered', null], ['recovered', null], ['recovered', null]]);
  assert.deepEqual([memoryOf(dir).told, JSON.parse(fs.readFileSync(path.join(dir, LEGACY_FILE), 'utf8')).told], [{}, before], 'the old memory is never written');
});

// protects: #1478 a told amber turning red under its id unseen; #1545 a cleared finding back every tick told every time
test('#1545 a told amber that turns red is one row; one cleared and back within RT_HEALTH_RETELL_HOURS is told once, after them again', async () => {
  const dir = tmp('rose');
  const c = channel('off');
  const amber = finding('version:abc', { signal: 'reviewers', severity: 'amber' });
  const red = { ...amber, severity: 'red' };
  await tellAt(dir, c, levelHealth([amber]), 1);
  await tellAt(dir, c, levelHealth([red]), 2);
  await tellAt(dir, c, levelHealth([red]), 3);
  assert.deepEqual([c.rows.map((r) => r.severity), memoryOf(dir).told['version:abc'].severity], [['warn', 'action'], 'red']);
  const cycle = async (/** @type {number} */ from) => {
    await tellAt(dir, c, levelHealth([]), from);
    await tellAt(dir, c, levelHealth([]), from + 1);
    await tellAt(dir, c, levelHealth([red]), from + 2);
  };
  for (const from of [10, 100, 200]) await cycle(from);
  assert.deepEqual(c.rows.slice(2).map((r) => r.kind), ['recovered', 'health', 'recovered', 'recovered'], 'back within 6 h: told once');
  await cycle(10 * 60);
  assert.deepEqual(c.rows.slice(6).map((r) => r.kind), ['recovered', 'health'], 'its retelling over 6 h old: told again');
});

/** A ride check's health as an evaluator of `revision` reads train 1425: red where it sees ❌, else passed. @param {number} revision @param {boolean} red */
const rideHealth = (revision, red) => ({
  findings: red ? [finding('ride_check:1425:telemetry', { what: "train #1425's ride check: ❌ telemetry: RT_TELEMETRY is not on: nothing is sent" })] : [],
  checked: [{ signal: 'ride_check', ok: !red, why: 'fixture', revision, entities: { 1425: !red } }],
});

// protects: #1545 two releases' ride checks on one machine telling the finding and its clearing in turn all night
test('#1545 two evaluators of one release that disagree, alternating on one memory, tell the finding once and its clearing once; a read of no revision clears nothing', async () => {
  for (const first of [0, 1]) {
    const dir = tmp(`flap-${first}`);
    const s = stand();
    for (let i = 0; i < 12; i += 1) await tick(dir, s, (i + first) % 2 ? rideHealth(1, true) : rideHealth(2, false));
    assert.deepEqual(s.said.map((n) => n.kind), ['health', 'recovered'], 'the newer revision settles it');
    assert.equal(memoryOf(dir).cleared['ride_check:1425:telemetry'].revision, 2, 'the clearing keeps its revision');
  }
  const dir = tmp('no-revision');
  const s = stand();
  await tick(dir, s, rideHealth(2, true));
  const blind = rideHealth(2, false);
  for (let i = 0; i < 3; i += 1) await tick(dir, s, { ...blind, checked: [{ ...blind.checked[0], revision: undefined }] });
  assert.deepEqual([s.said.length, Object.keys(memoryOf(dir).told)], [1, ['ride_check:1425:telemetry']]);
});

/** journalReads answered by a stand-in journal: `trains` newest first, each train's rungs from `rungs`. @param {number[]} trains @param {Record<number, any[]>} rungs */
async function rideReads(trains, rungs) {
  const ask = async (/** @type {string} */ view) => ({ journal: { read: 'fixture' }, rows: view === 'trains_latest' ? trains.map((n, i) => ({ train_issue: n, state: 'arrived', state_at: ago(i * 60) })) : [] });
  const reads = await journalReads({ ask, ride: (n) => ({ rungs: rungs[n] ?? [rung('✅', 'cars')], journal: { read: 'fixture' } }) });
  return readsOf({ rides: reads.rides, trains: reads.trains });
}

// protects: #1545 a broken train's red cleared because the newest three trains passed after it left their window
test('#1545 a told broken train outside the newest three is no recovery, two passing reads of others or not; a train no longer arrived clears it', async () => {
  const dir = tmp('window');
  const s = stand();
  const broken = { 1425: [rung('❌', 'telemetry')] };
  await tick(dir, s, await rideReads([1425], broken));
  assert.deepEqual(s.said.map((n) => n.text.split(':')[0]), ['🔴 health']);
  const later = await rideReads([1430, 1429, 1428, 1425], broken);
  assert.deepEqual(later.checked.find((c) => c.signal === 'ride_check')?.entities, { 1425: null, 1428: true, 1429: true, 1430: true });
  for (let i = 0; i < 3; i += 1) await tick(dir, s, later);
  assert.deepEqual([s.said.length, Object.keys(memoryOf(dir).told)], [1, ['ride_check:1425:telemetry']]);
  const closed = await rideReads([1430, 1429, 1428], broken);
  await tick(dir, s, closed);
  await tick(dir, s, closed);
  assert.deepEqual(s.said.map((n) => n.kind), ['health', 'recovered']);
});

/** 0.7.33's health-told.mjs as it shipped (0.7.34 and 0.7.35 the same), run beside this one: its imports point here. */
async function legacyWriter() {
  const root = tmp('legacy');
  const here = new URL('../../', import.meta.url);
  fs.mkdirSync(path.join(root, 'train'));
  fs.mkdirSync(path.join(root, 'lib'));
  fs.copyFileSync(new URL('fixtures/health-told-0.7.33.txt', import.meta.url), path.join(root, 'train', 'health-told.mjs'));
  fs.writeFileSync(path.join(root, 'lib', 'files.mjs'), `export * from '${new URL('lib/files.mjs', here)}';\n`);
  fs.writeFileSync(path.join(root, 'train', 'notify.mjs'), `export * from '${new URL('train/notify.mjs', here)}';\n`);
  return import(pathToFileURL(path.join(root, 'train', 'health-told.mjs')).href);
}

// protects: #1545 a writer of a release before it, still running, undoing this memory, or this one undoing the old one's
test('#1545 an unchanged 0.7.33 writer beside this one on one state folder: each its own memory, the old one kept; the clearing told once, no loop', async () => {
  const old = await legacyWriter();
  const dir = tmp('beside');
  const red = rideHealth(1, true);
  const pre = { 'ride_check:1425:telemetry': { signal: 'ride_check', severity: 'red', what: red.findings[0].what, train: 1425, link: null, at: new Date(AT).toISOString(), tries: 1, pushed: true } };
  fs.writeFileSync(path.join(dir, LEGACY_FILE), JSON.stringify({ told: pre, observed_at: new Date(AT).toISOString() }));
  const [legacy, mine] = [stand(), stand()];
  for (let i = 0; i < 8; i += 1) {
    await old.tellHealth({ dir, health: async () => ({ findings: red.findings, checked: [{ signal: 'ride_check', ok: false, why: 'fixture' }] }), notice: legacy.notice, now: () => new Date(AT + (2 * i + 1) * 60_000) });
    await tellHealth({ dir, health: async () => rideHealth(REVISION, false), notice: mine.notice, now: () => new Date(AT + (2 * i + 2) * 60_000), rules: () => RULES });
  }
  assert.deepEqual([legacy.said, mine.said.map((n) => n.kind)], [[], ['recovered']]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, LEGACY_FILE), 'utf8')).told, pre, 'the old memory as the old writer keeps it');
  assert.deepEqual([memoryOf(dir).told, Object.keys(memoryOf(dir).cleared)], [{}, ['ride_check:1425:telemetry']]);
});
