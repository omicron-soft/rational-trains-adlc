import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { IDLE_TIP, linksView, trainPane } from '../../hooks/train-pane.mjs';
import { register, TICK_MS, TURN_TICKS } from '../../hooks/trains-status.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { linesAt, linesOf } from '../../train/watch/trains-line.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const REPO = fixture.calls.status.data.snapshot.repo;
const TICK = '2026-11-17T11:54:00.000Z';
const E = new Proxy({}, { get: (_, type) => (props) => ({ type, props }) });
const words = (n) => (n == null || typeof n !== 'object' ? (n == null ? [] : [String(n)]) : Array.isArray(n) ? n.flatMap(words) : [...['text', 'label'].flatMap((k) => (n.props?.[k] != null ? [n.props[k]] : [])), ...words(n.props?.children)]);

/** The fixture's status holding these trains, this signal and these waits; the board and the depot unread. */
function world(trains, { signal = null, waiting = [] } = {}) {
  const raw = structuredClone(fixture);
  const of = new Map(raw.calls.status.data.status.trains.map((t) => [t.train, t]));
  Object.assign(raw.calls.status.data.status, { trains: trains.map((t) => ({ ...structuredClone(of.get(9104)), manual: null, ...t })), signal, waiting, dispatch: [] });
  for (const name of ['board', 'depot']) raw.calls[name] = { ok: false, error: 'not read in this test' };
  return raw;
}

const paneOf = (raw, { now = Date.parse(raw.fetched_at), unread = null } = {}) => {
  const views = allViews(raw);
  return words(trainPane({ plugin: { root: '/plugin' } }, E, { views, cols: 120, now, error: null, hub: hubView(), links: linksView(), unread })).join('\n');
};
const red = (first, o = {}) => ({ at: TICK, outcome: 'red', train: 22, first, last_tick: TICK, next_tick: '2026-11-17T12:24:00.000Z', silent_after: '2026-11-17T12:59:00.000Z', ...o });
const WINDOW = { id: '6', kind: 'window', issue: null, until: '2026-11-17T14:10:00.000Z', text: 'the 5-hour window is at 4%, under its reserve of 10%' };
const STEP = { rule: 'step', what: '9112:7.1 "Device check on a clean machine"', step_id: '9112:7.1', kind: 'device', blocks: null };
const hhmm = (iso) => new Date(iso).toTimeString().slice(0, 5);

// protects: [2012-20b91f] a draft or ready train's head names what it waits for, the go or the signal's first red from the last tick, with its link
test('[2012-20b91f] the head of a draft or ready train says its next step: the go, a red the last tick read, or the signal unread', () => {
  const link = `[#22](https://github.com/${REPO}/issues/22)`;
  const draft = paneOf(world([{ train: 22, state: 'draft', go: 'x--' }]));
  assert.match(draft, /WAITS FOR YOU/);
  assert.ok(draft.includes(`👉 Next for ${link}: your go, tick its go boxes (1 of 3 ticked)`), draft);

  const ready = [{ train: 22, state: 'ready', go: 'xxx' }];
  const view = allViews(world(ready, { signal: red(WINDOW) }));
  assert.deepEqual(view.line.signal.reading, { train: 22, outcome: 'red', first: WINDOW, at: TICK, last_tick: TICK, next_tick: '2026-11-17T12:24:00.000Z', silent_after: '2026-11-17T12:59:00.000Z' }, "the snapshot's signal carried through the view");
  const windowed = paneOf(world(ready, { signal: red(WINDOW) }));
  assert.ok(windowed.includes(`⏳ Next for ${link}: the signal's first red, 6: ${WINDOW.text} (until ${hhmm(WINDOW.until)})`), windowed);

  const outdated = paneOf(world(ready, { signal: red(WINDOW, { at: '2026-11-17T11:24:00.000Z' }) }));
  assert.ok(outdated.includes(`❔ Next for ${link}: signal unread: the last tick, ${hhmm(TICK)}, did not read it`), outdated);
  assert.doesNotMatch(outdated, /first red|under its reserve/, 'an outdated red names no condition');
  assert.match(paneOf(world(ready, { signal: red(WINDOW, { train: 23 }) })), /signal unread: it read #23/, "another train's red is not this one's");
  assert.match(paneOf(world(ready, { signal: red({ ...WINDOW, kind: 'unread', text: 'the gate cannot be checked' }) })), /signal unread: a condition could not be read: the gate cannot be checked/);
  assert.match(paneOf(world(ready)), /signal unread: no tick has read it yet/);
  const green = world(ready, { signal: red(null, { outcome: 'green' }) });
  assert.ok(paneOf(green).includes(`🟢 Next for ${link}: it starts at the next tick, ~${hhmm('2026-11-17T12:24:00.000Z')}`));
  const silent = paneOf(green, { now: Date.parse('2026-11-17T14:00:00.000Z') });
  assert.ok(silent.includes(`❔ Next for ${link}: signal unread: the dispatcher is silent since ${hhmm(TICK)}`), 'a green past its silent_after promises no start');
  assert.doesNotMatch(silent, /starts at the next tick/);
  const old = structuredClone(green);
  old.calls.status.data.snapshot.at = '2026-11-17T10:00:00.000Z';
  assert.ok(paneOf(old).includes(`❔ Next for ${link}: signal unread: the reading is old`), 'an old reading never reads green');
});

// protects: [2012-20b91f] with nothing riding or arrived, other trains' open manual steps fill the head, each with its link, and IDLE only with none
test('[2012-20b91f] no riding or arrived train: the other trains\' open manual steps head the pane, IDLE only when there is nothing', () => {
  const stepLink = `[#9112 ↗](https://github.com/${REPO}/issues/9112)`;
  const waiting = [{ kind: 'manual', train: 9102, car: null, what: `step: ${STEP.what}`, since: TICK }];
  const tail = { train: 9102, state: 'closed', version: '0.9.2', go: 'xxx', manual: { state: 'open', open: [STEP], done: [], unread: [] } };
  const empty = paneOf(world([tail], { waiting }));
  assert.match(empty, /MANUAL STEPS/);
  assert.doesNotMatch(empty, /\bIDLE\b/);
  assert.ok(empty.includes(`🔨 #9102 · **9112:7.1** Device check on a clean machine · ${stepLink}`), empty);
  assert.equal(empty.split('Device check on a clean machine').length - 1, 1, 'the step is said once, not again in Waits for you');

  const beside = paneOf(world([tail, { train: 22, state: 'ready', go: 'x-' }], { waiting }));
  assert.match(beside, /👉 Next for \[#22\]/);
  assert.ok(beside.includes(`🔨 #9102 · **9112:7.1** Device check on a clean machine · ${stepLink}`), 'a ready head names the other trains\' steps too');

  const kept = paneOf(world([tail], { waiting }), { unread: { why: 'status temporarily unavailable', kept: TICK } });
  assert.match(kept, /UNREAD/);
  assert.equal(kept.split('Device check on a clean machine').length - 1, 1, 'an unread status with a kept reading still says its step, once');

  const idle = paneOf(world([]));
  assert.match(idle, /\bIDLE\b/);
  assert.ok(idle.includes(IDLE_TIP));
});

const AT = () => new Date().toISOString();
const CLOSE = ['checks', 'review', 'triage', 'release', 'stats', 'retro', 'arrived'];
const running = { train: 16, state: 'running', kind: 'standard', version: '0.1.3', go: 'xxx', gate: null, manual: null, progress: { current: 'cars', stages: [{ name: 'go', dots: '●' }, { name: 'cars', dots: '●', count: '12/16' }, ...CLOSE.map((name) => ({ name, dots: '○' }))] } };
const waitsGo = { ...running, train: 22, state: 'ready', go: 'xx-', progress: { ...running.progress, stages: [{ name: 'go', dots: '○' }, { name: 'cars', dots: '○', count: '0/5' }] } };
const snap = (name, trains) => ({ at: AT(), status: { deployment: { system_name: name }, trains, dispatch: [], waiting: [], sources: {} } });

/** A machine with the shop's deployment and another's, and the shop's checkout. */
function machine() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-next-step-2012-'));
  for (const [key, s] of [['shop', snap('Shop', [running])], ['other', snap('Other', [waitsGo])]]) {
    fs.mkdirSync(path.join(home, '.rational-trains', 'deployments', key), { recursive: true });
    fs.writeFileSync(path.join(home, '.rational-trains', 'deployments', key, 'snapshot.json'), JSON.stringify(s));
  }
  const shop = path.join(home, 'shop');
  fs.mkdirSync(path.join(shop, '.git'), { recursive: true });
  fs.writeFileSync(path.join(shop, 'rational-trains.env'), 'RT_SYSTEM_NAME=Shop\n');
  const elsewhere = path.join(home, 'notes');
  fs.mkdirSync(elsewhere);
  return { home, shop, elsewhere, snaps: [snap('Other', [waitsGo]), snap('Shop', [running])] };
}

/** The status line the hooks module draws on each tick, its reader the real trains-line.mjs on this machine. */
async function drawn(home, cwd, ticks) {
  const hooks = {};
  const status = [];
  const timers = new Map();
  register((event, hook) => { hooks[event] = hook; });
  const $ = {
    plugin: { root: systemRoot() },
    process: { run: async (argv) => { const r = spawnSync(process.execPath, argv.slice(1), { encoding: 'utf8', env: { ...process.env, HOME: home } }); return { exitCode: r.status, stdout: r.stdout, stderr: r.stderr }; } },
    ui: { status: (text) => status.push(text), invalidate: () => undefined },
    clock: { every: (ms, fn) => (timers.set(ms, fn), { cancel() {} }) },
  };
  await hooks['session.start']($, { cwd }, async () => undefined);
  for (let i = 0; i < 40 && !status.length; i++) await new Promise((r) => setTimeout(r, 25));
  const seen = [];
  for (let i = 0; i < ticks; i++) {
    timers.get(TICK_MS)();
    seen.push(status.at(-1));
  }
  return seen;
}

// protects: [2012-d95b10] in a product's folder its own line holds the status line on every tick, the other deployment's go one mark with a count
test('[2012-d95b10] in the product\'s folder its own line shows first and on every tick, the other deployment\'s wait as +1 👉', async () => {
  const { home, shop, snaps } = machine();
  try {
    const rows = linesAt(shop, snaps, new Date());
    assert.deepEqual(rows.map((r) => r.line), ['🚅 #16 ▰▰▰▱▱▱ 12/16 +1 👉']);
    assert.equal(rows[0].blink, '🚅 #16 ▰▰▰▰▱▱ 12/16 +1 👉');
    assert.ok(linesOf(snaps, new Date()).some((r) => r.holds && r.line.startsWith('Other 🚅 #22')), 'outside the folder the other deployment\'s go holds the line');
    const seen = await drawn(home, shop, TURN_TICKS * 3);
    assert.ok(seen.length === TURN_TICKS * 3 && seen.every((s) => /^🚅 #16 ▰▰▰[▰▱]▱▱ 12\/16 \+1 👉$/.test(s)), seen.join('\n'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// protects: [2012-e22fd0] outside any product's folder, or with no folder, the status line is every deployment's as before, the go holding it
test('[2012-e22fd0] outside any product\'s folder the status line is unchanged', async () => {
  const { home, elsewhere, snaps } = machine();
  try {
    const now = new Date();
    assert.deepEqual(linesAt(elsewhere, snaps, now), linesOf(snaps, now));
    assert.deepEqual(linesAt(null, snaps, now), linesOf(snaps, now));
    const seen = await drawn(home, elsewhere, TURN_TICKS * 2);
    assert.ok(seen.every((s) => s === linesOf(snaps, now).find((r) => r.holds).line), seen.join('\n'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
