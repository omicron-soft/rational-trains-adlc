// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { build, firstUnmet } from '../../train/snapshot.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { carTable } from '../../train/ops/core/cars.mjs';
import { carFacts } from '../../train/status/car-facts.mjs';
import { rideCarOf } from '../../train/status/progress.mjs';
import { deploymentArg, startHub } from '../../train/ops/hub-address.mjs';
import { factoryOf, hubView } from '../../hooks/ui-kit.mjs';
import { figuresText } from '../../hooks/train-cars.mjs';
import { machineRoot } from '../../train/watch/trains-line.mjs';

const TICK = '2026-11-26T20:05:00.000Z';
const at = (/** @type {string} */ hm) => `2026-11-26T${hm}:00.000Z`;
const pr = (/** @type {number} */ car, /** @type {number} */ n, /** @type {string} */ hm, /** @type {string} */ state) => ({ train_issue: 30, car_issue: car, pr: n, branch: `fix/${car}-x`, state, opened_at: at(hm), merged_at: null });
const filed = (/** @type {number} */ n, /** @type {string} */ head, /** @type {string} */ id, /** @type {number} */ issue) => ({ event_id: `${n}:${head}:${id}:known_issue_filed`, recorded_at: at('12:00'), stage: 'known_issue_filed', pr: n, ts: at('12:00'), reviewer: 'claude-sonnet', head, detail: `${REPO}#${n} · ${id} · P2 → #${issue}`, link: `https://github.com/${REPO}/issues/${issue}` });

const ROWS = {
  cars: [pr(31, 131, '09:00', 'CLOSED'), pr(31, 141, '11:00', 'OPEN')],
  tests: [{ run_id: 'r1', pr: 141, branch: null, commit: 'abc1234', verdict: 'PASSED', started_at: at('11:30'), wall_seconds: 300, run_seconds: 280, tests_total: 40, tests_passed: 38, tests_skipped: 2 }],
  events: [filed(131, 'aaa1111', 'SK1', 501), { event_id: '141:review_start', recorded_at: at('11:40'), stage: 'review_start', pr: 141, ts: at('11:40'), reviewer: 'claude-sonnet', head: 'bbb2222', detail: null, link: null }],
  costs: [],
  reviews: [],
  steps: [],
  gates: [],
  handbacks: [],
  inputs: [{ train_issue: 30, input: 'roster', value: '31', said_at: TICK }],
  trains: [{ train_issue: 30, state: 'running', state_at: TICK, kind: null, short_name: 'T30', version: '0.1.5', arrived_at: null }],
};

function snapshot() {
  const snap = build({ trains: ROWS.trains }, { by: 'dispatcher', at: TICK, repo: REPO, deployment: null, rowsAt: TICK, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, inputs: null, inputsAt: null, status: { rows: ROWS, error: null }, inbox: { rows: [], at: TICK, error: null }, productLabel: null, telemetry: null, machine: null, previous: null });
  assert.deepEqual(validateSnapshot(snap), []);
  return snap;
}

// protects: [1835-4694ea] a car's cap read from whichever of its PRs the journal happened to return last
test('[1835-4694ea] the size cap is the newest PR\'s: v_pr_size is read in PR order, and a stand-in out of order is sorted', async () => {
  /** @type {[string, string][]} */
  let asked = [];
  const cars = [{ pr: 7, car_issue: 5, train_issue: 3, branch: 'feat/5-a', opened_at: at('09:00') }, { pr: 9, car_issue: 5, train_issue: 3, branch: 'feat/5-a', opened_at: at('10:00') }];
  const sizes = [{ pr: 9, bare_code_lines: 40, bare_partial: false, large: false, max_code_lines: 500 }, { pr: 7, bare_code_lines: 30, bare_partial: false, large: false, max_code_lines: 250 }];
  const got = await carFacts({ train: 3, askAll: async (reads) => ((asked = reads), { journal: null, rows: [cars, sizes, []] }) });
  assert.match(asked.find(([view]) => view === 'v_pr_size')?.[1] ?? '', /ORDER BY pr$/);
  assert.deepEqual(got.cars[0].size, { bare_code_lines: 70, bare_partial: false, large: false, max_code_lines: 500 });
});

// protects: [1835-14c4ce] a padded RT_DEPLOYMENT read as a project the hub does not list
test('[1835-14c4ce] the deployment name is trimmed, from RT_DEPLOYMENT and from --deployment', () => {
  assert.equal(deploymentArg([], { RT_DEPLOYMENT: ' shop \n' }), 'shop');
  assert.equal(deploymentArg(['--deployment', ' shop '], {}), 'shop');
  assert.equal(deploymentArg([], {}), null);
});

// protects: [1835-56bd1c] a train's own line read as a train ahead to wait for
test('[1835-56bd1c] conditions 1 and 2 that name the candidate\'s own line name no train ahead', () => {
  const own1 = firstUnmet('red: 1. #22 (v0.1.6) says ready, but its Status is In Progress: it has started (set its line with `--set-state 22 running`)', null);
  assert.deepEqual([own1?.id, own1?.kind, own1?.issue], ['1', 'other', null]);
  const own2 = firstUnmet('red: 2. #22 (v?) has no readable **Version:** line, so it has no place in the order', null);
  assert.deepEqual([own2?.id, own2?.kind, own2?.issue], ['2', 'other', null]);
  const ahead = firstUnmet('red: 2. the previous train, #30 (v0.1.5), has not arrived: it is running', null);
  assert.deepEqual([ahead?.kind, ahead?.issue], ['after', 30]);
});

// protects: [1835-21ed2f] a known held tail hidden behind "signal unread" when the migration ledger could not be read
test('[1835-21ed2f] a held tail wins over an unreadable migration ledger in condition 5', () => {
  const f = firstUnmet('red: 5. #17, a manual tail of #16 (v0.1.4), is marked **Blocks:** next train; the migration ledger could not be read (timeout), so an unapplied migration cannot be ruled out', null);
  assert.deepEqual([f?.kind, f?.issue], ['tail', 16]);
  assert.equal(firstUnmet('red: 5. the migration ledger could not be read (timeout), so an unapplied migration cannot be ruled out', null)?.kind, 'unread');
});

// protects: [1835-c16838] 38 of 40 passed shown with nothing to explain the gap
test('[1835-c16838] a passed run carries its skipped tests to the snapshot, the table and the line', () => {
  const snap = snapshot();
  const car = snap.status.trains[0].cars[0];
  assert.deepEqual(car.tests, { verdict: 'PASSED', at: at('11:30'), total: 40, passed: 38, skipped: 2 });
  assert.equal(car.test_runs[0].skipped, 2);
  const row = carTable({ calls: { status: { ok: true, data: { status: snap.status } } } }, snap.status.trains[0]).cars[0];
  assert.deepEqual([row.tests_total, row.tests_passed, row.tests_skipped], [40, 38, 2]);
  assert.equal(figuresText(row).split(' · ').find((p) => p.startsWith('tests')), 'tests 38/40 passed, 2 skipped');
  assert.equal(row.road.steps.find((/** @type {any} */ s) => s.name === 'tests').count, '38/40, 2 skipped');
});

// protects: [1835-6a6cbf] an older PR's finding filed as a known issue losing its →#N
test('[1835-6a6cbf] the car carries every PR\'s events, and an older PR\'s filed finding keeps its known issue', () => {
  const snap = snapshot();
  const t = snap.status.trains[0];
  assert.deepEqual(t.cars[0].events.map((/** @type {any} */ e) => [e.pr, e.stage]), [[141, 'review_start'], [131, 'known_issue_filed']]);
  const findings = { ok: true, data: { findings: [{ car_issue: 31, pr: 131, head: 'aaa1111', finding_id: 'SK1', finding_key: 'k1', severity: 'P2', verdict: 'real', train_run_at: null }] } };
  const row = carTable({ calls: { status: { ok: true, data: { status: snap.status } }, train_quality: { 30: { findings } } } }, t).cars[0];
  assert.deepEqual(row.findings.backlog.map((/** @type {any} */ b) => b.issue), [501]);
  assert.deepEqual(row.known.map((/** @type {any} */ k) => k.issue), [501]);
  const ride = rideCarOf(t.cars[0]).events.map((/** @type {any} */ e) => e.stage);
  assert.ok(ride.includes('review_start') && !ride.includes('known_issue_filed'), `the status comment's ride reads the newest PR's events alone: ${ride}`);});

// protects: [1835-92465d] a hub that exits at once on a held port, its reason left in the log alone
test('[1835-92465d] a hub that exits at once is reported with its log\'s reason, and the band shows it beside Start', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'status-4-home-'));
  const script = path.join(home, 'held.mjs');
  fs.writeFileSync(script, "setTimeout(() => { console.error('hub: port 8787 is held by a Factory Center started on its own: stop it, or open http://127.0.0.1:8787/'); process.exit(3); }, 2500);\n");
  const listening = path.join(home, 'listening.mjs');
  fs.writeFileSync(listening, "console.log('00:00:00 Factory Center hub on http://127.0.0.1:8787/ (shop)'); console.log('00:00:01 unread: the schedule'); setTimeout(() => {}, 1000);\n");
  const quiet = path.join(home, 'quiet.mjs');
  fs.writeFileSync(quiet, 'setTimeout(() => {}, 1000);\n');
  try {
    fs.mkdirSync(machineRoot(home), { recursive: true });
    fs.writeFileSync(path.join(machineRoot(home), 'factory-hub.log'), 'an older start\n');
    assert.deepEqual(await startHub(home, { home, script, waitMs: 8000 }), { started: false, code: 3, why: 'hub: port 8787 is held by a Factory Center started on its own: stop it, or open http://127.0.0.1:8787/' }, 'an exit after 2 s is still seen');
    const begun = Date.now();
    assert.deepEqual(await startHub(home, { home, script: listening, waitMs: 8000, pollMs: 50 }), { started: true, code: null, why: null });
    assert.ok(Date.now() - begun < 5000, 'its listening line ends the wait');
    assert.deepEqual(await startHub(home, { home, script: quiet, waitMs: 200 }), { started: true, code: null, why: null });

    const E = new Proxy({}, { get: (_, type) => (/** @type {any} */ props) => ({ type, props }) });
    const runs = /** @type {string[][]} */ ([]);
    const $ = { plugin: { root: '/p' }, ui: { invalidate: () => undefined }, clock: { sleep: async () => undefined }, process: { run: async (/** @type {string[]} */ argv) => (runs.push(argv), { exitCode: 0, stdout: JSON.stringify({ started: false, code: 3, why: 'hub: port 8787 is held' }) }) } };
    const hub = { ...hubView(), key: 'shop', checkout: '/work/shop', link: { state: 'no-hub', url: null, why: null } };
    const button = factoryOf($, E, hub);
    assert.equal(button.type, 'Button');
    button.props.onPress();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(runs, [['node', '/p/train/ops/hub-address.mjs', '--start', '/work/shop']], 'no read of the link after a failed start');
    const drawn = factoryOf($, E, hub);
    assert.equal(drawn.type, 'Box');
    assert.deepEqual(drawn.props.children.map((/** @type {any} */ c) => c.type), ['Text', 'Button']);
    assert.equal(drawn.props.children[0].props.children, 'Factory Center: the hub did not start: hub: port 8787 is held');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
