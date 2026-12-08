// Imported first: the made-up names and this file's own HOME, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { validateSnapshot } from '../../lib/status-schema.mjs';
import { BOARD_FIELDS } from '../../quality/board-fields.mjs';
import { readCar } from '../../quality/car-summary.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { trainInputRow, trainStateRow } from '../../quality/journal.mjs';
import { FIELDS, planRoster, projectFields } from '../../quality/project-fields.mjs';
import { FIELD_TYPES } from '../../train/deployment.mjs';
import { build, gather } from '../../train/snapshot.mjs';
import { readBoard } from '../../train/status/board-view.mjs';

const at = (/** @type {string} */ day, /** @type {string} */ hm) => `2026-11-${day}T${hm}:00.000Z`;
const state = (/** @type {number} */ train, /** @type {string} */ s, /** @type {string} */ shortName, /** @type {string} */ version, /** @type {string} */ when) => trainStateRow({ train, state: s, shortName, version, source: 'fixture', recordedAt: when });
const input = (/** @type {number} */ train, /** @type {string} */ name, /** @type {string} */ value) => trainInputRow({ train, input: name, value, saidAt: at('01', '08:00') });
const move = (/** @type {number} */ car, /** @type {string} */ stage, /** @type {string} */ ts) => ({ event_id: `#${car}:${stage}:${ts}`, recorded_at: ts, source: 'board', ts, stage, pr: null, detail: `#${car}` });
const ride = (/** @type {number} */ pr, /** @type {string} */ stage, /** @type {string} */ ts) => ({ event_id: `${pr}:${stage}`, recorded_at: ts, source: 'fixture', ts, stage, pr });
const review = (/** @type {number} */ pr, /** @type {string} */ reviewer, /** @type {Record<string, any>} */ more) => ({ pr, head: `h${pr}`, reviewer, recorded_at: at('10', '12:00'), source: 'car-report', round: 1, gate: 'PASS', ...more });
const run = (/** @type {string} */ id, /** @type {number} */ pr, /** @type {Record<string, any>} */ more) => ({ run_id: id, recorded_at: at('10', '12:00'), source: 'wrapper', pr, from_summary: true, ...more });
const car = (/** @type {number} */ pr, /** @type {number} */ issue, /** @type {number} */ train, /** @type {Record<string, any>} */ more) => ({ pr, recorded_at: at('10', '12:00'), source: 'sync', car_issue: issue, train_issue: train, ...more });

const ROWS = {
  trains: [state(950, 'running', 'Board', '0.9.5', at('10', '09:00')), state(940, 'closed', 'History', '0.9.4', at('09', '18:00')), state(930, 'closed', 'Manual', '0.9.3', at('05', '18:00'))],
  train_inputs: [input(950, 'roster', '951 952 953'), input(940, 'roster', '941 942'), input(930, 'roster', '931'), input(930, 'car:932:size', 'none')],
  cars: [
    car(1951, 951, 950, { state: 'MERGED', branch: 'feat/951-a', opened_at: at('10', '10:00'), merged_at: at('10', '12:00') }),
    car(1952, 952, 950, { state: 'OPEN', branch: 'feat/952-b', opened_at: at('10', '11:00') }),
    car(1940, 941, 940, { state: 'CLOSED', branch: 'feat/941-x', opened_at: at('09', '09:00') }),
    car(1941, 941, 940, { state: 'MERGED', branch: 'feat/941-y', version: '0.9.4', opened_at: at('09', '10:00'), merged_at: at('09', '11:00') }),
    car(1949, 940, 940, { state: 'MERGED', branch: 'train/0.9.4', version: '0.9.4', opened_at: at('09', '12:00'), merged_at: at('09', '12:30') }),
    car(1921, 921, 920, { state: 'MERGED', branch: 'feat/921-z', opened_at: at('01', '10:00'), merged_at: at('01', '11:00') }),
  ],
  review_runs: [
    review(1951, 'sonnet', { verified_real: 1, verified_false: 1, kept: 2, cost_usd: 0.5, billing: 'subscription' }),
    review(1951, 'deepseek_agentic', { verified_real: 0, verified_false: 0, kept: 0, cost_usd: 0.25, billing: 'platform key' }),
    review(1940, 'sonnet', { verified_real: 1, verified_false: 0, kept: 1, cost_usd: 0.2, billing: 'subscription' }),
    review(1940, 'gemini', { verified_false: 0, kept: 1, cost_usd: 0.3, billing: 'credits' }),
    review(1941, 'sonnet', { verified_real: 0, verified_false: 1, kept: 1, cost_usd: 0.2, billing: 'subscription' }),
  ],
  test_runs: [
    run('t1', 1951, { commit: 'c1', started_at: at('10', '10:30'), wall_seconds: 60, verdict: 'FAILED', tests_total: 10, tests_passed: 9, cost_usd: 0.1 }),
    run('t2', 1951, { commit: 'c1', started_at: at('10', '10:40'), wall_seconds: 60, verdict: 'PASSED', tests_total: 10, tests_passed: 10, cost_usd: 0.1 }),
    run('t3', 1951, { commit: 'c1', started_at: at('10', '10:50'), verdict: 'PASSED', coverage_build: true, cost_usd: 9 }),
    run('t4', 1941, { commit: 'c2', started_at: at('09', '10:30'), verdict: 'PASSED', tests_total: 5, tests_passed: 5, cost_usd: 0.1 }),
  ],
  car_events: [
    ride(1951, 'pr_opened', at('10', '10:00')), ride(1951, 'merged', at('10', '12:00')), ride(1941, 'merged', at('09', '11:00')),
    move(951, 'status_in_progress', at('10', '09:00')), move(951, 'status_ready', at('10', '11:30')), move(951, 'status_done', at('10', '12:30')),
    move(952, 'status_in_progress', at('10', '11:45')), move(952, 'status_ready', at('10', '11:45')),
    move(941, 'status_in_progress', at('09', '08:30')), move(941, 'status_done', at('09', '13:00')),
    move(942, 'status_in_progress', at('09', '08:00')), move(942, 'status_ready', at('09', '09:30')), move(942, 'status_done', at('09', '09:45')),
    move(931, 'status_done', at('05', '12:00')),
  ],
  car_costs: [
    { pr: 1951, recorded_at: at('10', '12:00'), source: 'project-fields', car_issue: 951, api_price_usd: '2.500', human_hours: 1.5 },
    { pr: 1940, recorded_at: at('09', '12:00'), source: 'project-fields', car_issue: 941, api_price_usd: '1.000', human_hours: 0.5 },
    { pr: 1941, recorded_at: at('09', '12:00'), source: 'project-fields', car_issue: 941, api_price_usd: '2.000', human_hours: 1 },
  ],
};

const journal = () => fixtureJournal({ rows: Object.fromEntries(Object.entries(ROWS).map(([t, rows]) => [t, rows.map((r) => ({ ...r, repo: REPO }))])) });
const fx = journal();
const queryImpl = async (/** @type {any} */ sql) => fx.query(sql);
/** @type {import('../../train/status/board-view.mjs').AskAll} */
const askAll = async (reads) => ({ journal: { read: reads.map(([view]) => view) }, rows: await Promise.all(reads.map(([, sql]) => queryImpl(sql))) });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-1112-'));
const got = await gather({ by: 'reader', dir, queryImpl, now: () => new Date(at('10', '13:00')), versionsImpl: () => null, closeoutImpl: () => null, cfg: () => ({ repo: REPO, deployment: null }), inboxImpl: async () => [], labelImpl: () => null, telemetryImpl: () => null });
const snap = build(got.rows, got.state);
const board = await readBoard({ askAll, train: null, status: snap.status, why: null });
const trainOf = (/** @type {number} */ n) => board.trains.find((t) => t.train === n);
const carOf = (/** @type {number} */ train, /** @type {number} */ n) => trainOf(train)?.cars.find((/** @type {any} */ c) => c.car === n);
/** What the metric writer's dry run computes for this PR, over every PR of its issue. @param {number} pr */
const writer = async (pr) => (await projectFields(pr, { post: false, token: 't', queryImpl, readCarImpl: (n, o) => readCar(n, { ...o, queryImpl }) })).values;

// protects: the board, the writer, the deployment check and the tool drifting apart on a field's name or type
test('#1112 one field list: the writer, the deployment check and the board tool read the same export', () => {
  assert.deepEqual(Object.keys(FIELD_TYPES), BOARD_FIELDS.map((f) => f.name));
  assert.deepEqual(Object.entries(FIELDS).sort(), BOARD_FIELDS.filter((f) => f.writer === 'metrics').map((f) => [f.name, f.type]).sort());
  assert.deepEqual(board.fields, BOARD_FIELDS.filter((f) => f.scope === 'car').map((f) => f.name));
});

// protects: a Status read from the PR's merge, or a car with no PR or no move given a Status it never had
test('#1112 the snapshot carries each car\'s newest move, whatever its PR, a manual car\'s too; no move is null, read', () => {
  assert.deepEqual(validateSnapshot(snap), []);
  const cars = Object.fromEntries(snap.status.trains.flatMap((/** @type {any} */ t) => t.cars.map((/** @type {any} */ c) => [c.car, c.workflow])));
  assert.deepEqual(cars[951], { stage: 'status_done', at: at('10', '12:30') });
  assert.deepEqual(cars[952], { stage: 'status_ready', at: at('10', '11:45') }, 'an open PR, Ready; a tie goes to the further stage');
  assert.deepEqual(cars[942], { stage: 'status_done', at: at('09', '09:45') }, 'a manual car with no PR');
  assert.deepEqual(cars[953], { stage: null, at: null });
  assert.deepEqual(snap.status.trains.map((/** @type {any} */ t) => t.train), [950, 940], 'the road and the last closed train; never #930');
});

// protects: a train or car the board shows dropped, a release PR counted as a car, or a manual car read off its PRs
test('#1112 board: every recorded train with its label and cars under the board\'s names, manual and legacy trains kept', () => {
  assert.deepEqual(board.trains.map((t) => [t.train, t.state, t.from, t.live]), [[950, 'running', 'trains_latest', 'snapshot'], [940, 'closed', 'trains_latest', 'snapshot'], [930, 'closed', 'trains_latest', 'journal'], [920, 'running', 'v_trains', 'journal']]);
  assert.deepEqual([trainOf(950)?.label, trainOf(950)?.label_why], ['🚅 · 2026-11-10 · Board · v0.9.5 ·', "the board's Train name adds its 🚩 flags and 🫵⛏️ manual mark, from the flag registry and the manual tail, which this read leaves out"]);
  assert.deepEqual(trainOf(950)?.cars.map((/** @type {any} */ c) => [c.car, c.prs, c.state, c.values['Car #'], c.values.Status]), [[951, [1951], 'merged', 951, 'Done'], [952, [1952], 'review', 952, 'Ready for Deployment'], [953, [], 'planned', 953, 'Todo']]);
  assert.deepEqual(trainOf(940)?.cars.map((/** @type {any} */ c) => [c.car, c.prs, c.values.Status]), [[941, [1940, 1941], 'Done'], [942, [], 'Done']], 'the release PR #1949 is no car');
  const manual = /** @type {any} */ (trainOf(930));
  assert.deepEqual([manual.label, manual.roster_why, manual.cars.map((/** @type {any} */ c) => [c.car, c.values.Status, c.values.Rounds])], [null, null, [[931, 'Done', null]]], 'a manual-only train absent from v_trains and the snapshot; `none` drops #932');
  assert.match(manual.label_why, /no PR's opening of it is recorded/);
  assert.match(manual.cars[0].why.Rounds, /a car with no PR/);
  assert.match(manual.cars[0].why.Live, /only the tracker holds/);
  assert.match(/** @type {any} */ (trainOf(920)).roster_why, /no roster/);
  assert.deepEqual(carOf(940, 942)?.values['Dev Time (min)'], 90);
});

// protects: the tool's figures drifting from what the writer puts on the board, or an unknown read as 0
test('#1112 board values are the writer\'s own: one PR, and two PRs with an older one\'s unknown findings', async () => {
  for (const [train, n, pr] of [[950, 951, 1951], [940, 941, 1941]]) {
    const theirs = await writer(pr);
    const ours = /** @type {any} */ (carOf(train, n)).values;
    for (const [name, value] of Object.entries(theirs)) assert.deepEqual(ours[name], value, `#${n} ${name}`);
  }
  const one = /** @type {any} */ (carOf(950, 951));
  assert.deepEqual([one.values.Rounds, one.values['Test runs'], one.values['Passed (%)'], one.values['Flaky runs'], one.values['Cost (USD)'], one.values['To Pay (USD)'], one.values['API price (USD)'], one.values['Human equivalent (h)'], one.values['Dev Time (min)'], one.values['Release Time (min)']], [1, 2, 50, 1, 0.95, 0.25, 2.5, 1.5, 150, 60]);
  const two = /** @type {any} */ (carOf(940, 941));
  assert.deepEqual([two.values.Rounds, two.values['Findings real'], two.values['Findings false'], two.values['API price (USD)'], two.values['Human equivalent (h)']], [2, null, 1, 3, 1.5]);
  assert.match(two.why['Findings real'], /no verdict count/);
  assert.deepEqual([carOf(950, 952)?.values['API price (USD)'], carOf(950, 952)?.why['API price (USD)']], [null, BOARD_FIELDS.find((f) => f.name === 'API price (USD)')?.unknown]);
});

const SPAN = {
  trains: [state(970, 'running', 'Span', '0.9.7', at('12', '09:00')), state(960, 'closed', 'Before', '0.9.6', at('11', '18:00'))],
  train_inputs: [input(970, 'roster', '971 972'), input(960, 'roster', '971')],
  cars: [
    car(1961, 971, 960, { state: 'CLOSED', branch: 'fix/971-a', opened_at: at('11', '10:00') }),
    car(1971, 971, 970, { state: 'MERGED', branch: 'fix/971-b', opened_at: at('12', '10:00'), merged_at: at('12', '12:00') }),
    car(1962, 972, /** @type {any} */ (null), { state: 'CLOSED', branch: 'fix/972-a', opened_at: at('11', '11:00') }),
    car(1972, 972, 970, { state: 'OPEN', branch: 'fix/972-b', opened_at: at('12', '11:00') }),
  ],
  review_runs: [
    review(1961, 'sonnet', { verified_real: 1, verified_false: 0, kept: 1, cost_usd: 1, billing: 'platform key' }),
    review(1971, 'sonnet', { verified_real: 0, verified_false: 1, kept: 1, cost_usd: 2, billing: 'platform key' }),
    review(1962, 'sonnet', { verified_real: 1, verified_false: 0, kept: 1, cost_usd: 0.5, billing: 'subscription' }),
    review(1972, 'sonnet', { verified_real: 0, verified_false: 0, kept: 0, cost_usd: 0.5, billing: 'platform key' }),
  ],
  test_runs: [run('s1', 1961, { commit: 'd1', started_at: at('11', '10:30'), wall_seconds: 60, verdict: 'PASSED', tests_total: 3, tests_passed: 3, cost_usd: 0.1 })],
  car_events: [ride(1971, 'merged', at('12', '12:00'))],
  car_costs: [
    { pr: 1961, recorded_at: at('11', '12:00'), source: 'project-fields', car_issue: 971, api_price_usd: '3.000', human_hours: 1 },
    { pr: 1971, recorded_at: at('12', '12:00'), source: 'project-fields', car_issue: 971, api_price_usd: '5.000', human_hours: 1 },
    { pr: 1962, recorded_at: at('11', '12:00'), source: 'project-fields', car_issue: 972, api_price_usd: '1.000', human_hours: 0.5 },
    { pr: 1972, recorded_at: at('12', '12:00'), source: 'project-fields', car_issue: 972, api_price_usd: '2.000', human_hours: 0.5 },
  ],
};

const PLAN_1069 = [
  '| # | car | depends on | touches | developer effort | status |',
  '|---|---|---|---|---|---|',
  "| 1 | #847: RTB-1's manifest | — | `quality/bench/rtb-set.mjs` | high (issue) | ↪️ moved to the next train: blocked on its scorer |",
  '| 2 | #1063: the rehearsal P1 | — | `train/setup/rehearsal.mjs` | medium (issue) | ✅ |',
  '| 3 | #1090: another car | #1063 | `train/x.mjs` | low (issue) | ↪️ moved to #1100 |',
  '| 4 | #1089: a manual step | — | — | low (issue) | ⏳ |',
].join('\n');
const ARRIVED = {
  trains: [state(1069, 'arrived', 'Rehearsal', '0.6.9', at('13', '18:00')), state(961, 'arrived', 'Older', '0.6.1', at('12', '18:00'))],
  train_inputs: [
    input(1069, 'roster', planRoster(PLAN_1069).map((c) => c.car).join(' ')),
    input(1069, 'subs_closed', '1063 1089'),
    input(961, 'roster', '1000 1005 1006'),
    input(961, 'subs_closed', '1000 1005'),
  ],
  cars: [
    car(2063, 1063, 1069, { state: 'MERGED', branch: 'fix/1063-a', opened_at: at('13', '10:00'), merged_at: at('13', '12:00') }),
    car(2000, 1000, 961, { state: 'MERGED', branch: 'fix/1000-a', opened_at: at('12', '10:00'), merged_at: at('12', '12:00') }),
  ],
  car_events: [move(1063, 'status_done', at('13', '12:30')), move(1000, 'status_done', at('12', '12:30')), move(1005, 'status_in_progress', at('12', '09:00'))],
};

// protects: #1005 and #1089, manual work closed with no PR, read Todo; a row marked moved out kept in the roster (#847)
test('#1329 arrived trains: a closed sub-issue with no PR reads Done, a moved-out row leaves the roster, on both paths', async () => {
  const fx = fixtureJournal({ rows: Object.fromEntries(Object.entries(ARRIVED).map(([t, rows]) => [t, rows.map((r) => ({ ...r, repo: REPO }))])) });
  const ask = async (/** @type {any} */ sql) => fx.query(sql);
  /** @type {import('../../train/status/board-view.mjs').AskAll} */
  const all = async (reads) => ({ journal: { read: reads.map(([view]) => view) }, rows: await Promise.all(reads.map(([, sql]) => ask(sql))) });
  const road = await gather({ by: 'reader', dir: fs.mkdtempSync(path.join(os.tmpdir(), 'status-1329-')), queryImpl: ask, now: () => new Date(at('14', '13:00')), versionsImpl: () => null, closeoutImpl: () => null, cfg: () => ({ repo: REPO, deployment: null }), inboxImpl: async () => [], labelImpl: () => null, telemetryImpl: () => null });
  const status = build(road.rows, road.state).status;
  const shown = (/** @type {any} */ b, /** @type {number} */ train) => b.trains.find((/** @type {any} */ t) => t.train === train).cars.map((/** @type {any} */ c) => [c.car, c.state, c.values.Status]);
  for (const [why, snapshot] of [['the journal', null], ['the snapshot', status]]) {
    const b = await readBoard({ askAll: all, train: null, status: snapshot, why: null });
    assert.deepEqual(b.trains.map((t) => t.live), snapshot ? ['snapshot', 'snapshot'] : ['journal', 'journal']);
    assert.deepEqual(shown(b, 1069), [[1063, 'merged', 'Done'], [1089, 'closed', 'Done']], `${why}: #847 and #1090 are moved out`);
    assert.deepEqual(shown(b, 961), [[1000, 'merged', 'Done'], [1005, 'closed', 'Done'], [1006, 'planned', 'Todo']], `${why}: #1006, with no closed state read, stays Todo`);
  }
  assert.deepEqual(status.trains.find((/** @type {any} */ t) => t.train === 961)?.cars.map((/** @type {any} */ c) => [c.car, c.state]), [[1000, 'merged'], [1005, 'closed'], [1006, 'planned']]);
  fx.close();
});

// protects: a car whose PRs ride two trains, or whose older PR has no train, shown with this train's share of its figures
test('#1149 a car\'s figures are over every PR of its issue, whatever its train, as the writer adds them', async () => {
  const span = fixtureJournal({ rows: Object.fromEntries(Object.entries(SPAN).map(([t, rows]) => [t, rows.map((r) => ({ ...r, repo: REPO }))])) });
  const ask = async (/** @type {any} */ sql) => span.query(sql);
  const spanned = await readBoard({ askAll: async (reads) => ({ journal: { read: reads.map(([view]) => view) }, rows: await Promise.all(reads.map(([, sql]) => ask(sql))) }), train: null, status: null, why: null });
  const shown = (/** @type {number} */ train, /** @type {number} */ n) => /** @type {any} */ (spanned.trains.find((t) => t.train === train)?.cars.find((/** @type {any} */ c) => c.car === n));
  const money = (/** @type {any} */ c) => [c.prs, c.state, c.values['Cost (USD)'], c.values['To Pay (USD)'], c.values['API price (USD)'], c.values['Human equivalent (h)']];
  assert.deepEqual(money(shown(970, 971)), [[1961, 1971], 'merged', 3.1, 3, 8, 2], 'its earlier PR rode train #960');
  assert.deepEqual(money(shown(960, 971)), [[1961, 1971], 'closed', 3.1, 3, 8, 2], "the older train shows the same board item; its state stays its own PR's");
  assert.deepEqual(money(shown(970, 972)), [[1962, 1972], 'review', 1, 0.5, 3, 1], 'its earlier PR has no train recorded');
  for (const [train, n, pr] of [[970, 971, 1971], [960, 971, 1961], [970, 972, 1972], [970, 972, 1962]]) {
    const theirs = (await projectFields(pr, { post: false, token: 't', queryImpl: ask, readCarImpl: (m, o) => readCar(m, { ...o, queryImpl: ask }) })).values;
    for (const [name, value] of Object.entries(theirs)) assert.deepEqual(shown(train, n).values[name], value, `#${n} on #${train}, ${name}, against PR #${pr}'s dry run`);
  }
});
