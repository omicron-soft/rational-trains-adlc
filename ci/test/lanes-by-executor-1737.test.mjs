import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { config } from '../../lib/config.mjs';
import { CAR_KEYS } from '../../lib/reviewers.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { FORMAT_CASE } from '../../quality/railgun-check.mjs';
import { expandTwin, loadTwins, readTwin, releaseNames } from '../../quality/sqlite-views.mjs';
import { lanesSection, lanesSql, NOT_MEASURED, updateHistory } from '../../quality/history.mjs';
import { projectFields, readTurns, turnSession, withTurns } from '../../quality/project-fields.mjs';
import { LATE_COLUMNS } from '../../quality/record.mjs';
import { settingsColumns } from '../../train/settings.mjs';
import { unsetRelease } from '../../cloud-reviewer/test/release-facts.mjs';

const REPO = config().repo;
const T = (hm) => `2026-11-28T${hm}:00Z`;
const CODEX_TRAIN = '**Version:** 0.7.44\n**Developer executor:** codex';
const column = (trainBody) => settingsColumns({ car: 9737, carBody: '**Developer effort:** high', train: 9751, trainBody, defaults: { developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet'], runsAlone: false, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' } });
const twins = () => loadTwins().map((t) => (t.name !== 'railgun_lines' ? t : readTwin(t.name, expandTwin(t.sql, { release_files: () => releaseNames(unsetRelease()) }).replace(/sha IN \(([^)]*)\)/, `sha IN (${FORMAT_CASE.map((s) => `'${s}'`).join(', ')})`), t.file)));
const read = (db) => async (sql) => db.query(sql);
const real = (n) => Object.fromEntries(CAR_KEYS.map((k) => [`${k}_real`, k === 'sonnet' ? n : null]));

// protects: a car's row losing the executor its developer ran on, or a row from before the column reading as unknown
test('[1737-95bf8d] the cars row records set_developer_executor from the train line: codex, claude without it, null for a refused one; v_cars reads an older row as claude', () => {
  assert.equal(column(CODEX_TRAIN).set_developer_executor, 'codex');
  assert.match(column(CODEX_TRAIN).set_by_issue, /\bdeveloper_executor\b/);
  assert.equal(column('**Version:** 0.7.44').set_developer_executor, 'claude');
  assert.equal(column('**Version:** 0.7.44\n**Developer executor:** gpt').set_developer_executor, null);
  assert.ok(JSON.parse(fs.readFileSync(new URL('../../quality/schema/cars.json', import.meta.url), 'utf8')).some((f) => f.name === 'set_developer_executor' && f.type === 'STRING'));
  assert.ok(LATE_COLUMNS.cars.includes('set_developer_executor'), 'a cars table without it takes the row without it');
  for (const view of ['views', 'views-sqlite']) assert.match(fs.readFileSync(new URL(`../../quality/${view}/v_cars.sql`, import.meta.url), 'utf8'), /IFNULL\(c\.set_developer_executor, 'claude'\) AS set_developer_executor,/);
  const db = fixtureJournal({ rows: { cars: [{ pr: 9801, car_issue: 9737, train_issue: 9751, branch: 'feat/9737-a', opened_at: T('08:00'), recorded_at: T('08:00'), source: 'fixture', set_developer_executor: 'codex' }, { pr: 9802, car_issue: 9738, train_issue: 9751, branch: 'feat/9738-b', opened_at: T('08:00'), recorded_at: T('08:00'), source: 'fixture' }] }, twins: twins() });
  assert.deepEqual(db.query('SELECT pr, set_developer_executor FROM v_cars ORDER BY pr').map((r) => [Number(r.pr), r.set_developer_executor]), [[9801, 'codex'], [9802, 'claude']]);
  assert.deepEqual(db.query(lanesSql()).map((r) => r.executor), ['claude', 'codex'], 'the history reads it through the views as they are');
  db.close();
  const row = (recorded, merged, executor) => ({ pr: 9803, car_issue: 9739, train_issue: 9751, branch: 'feat/9739-c', opened_at: T('08:00'), recorded_at: T(recorded), merged_at: merged, source: 'fixture', set_developer_executor: executor });
  const later = fixtureJournal({ rows: { cars: [row('08:00', null, 'codex'), row('09:00', null, null), row('13:00', T('12:00'), 'claude')] }, twins: twins() });
  assert.equal(later.query('SELECT set_developer_executor FROM v_cars').at(0).set_developer_executor, 'codex', 'the run\'s executor, never a later sync\'s or a refused line\'s');
  later.close();
  assert.match(fs.readFileSync(new URL('../../quality/views/cars_latest.sql', import.meta.url), 'utf8'), /LAST_VALUE\(IF\(merged_at IS NULL, set_developer_executor, NULL\) IGNORE NULLS\) OVER every_row AS kept_developer_executor/);
});

const LANE_ROWS = {
  v_cars: [
    { repo: REPO, pr: 9801, car_issue: 9737, train_issue: 9760, branch: 'feat/9737-a', set_developer_executor: 'codex', rounds: 2, ...real(3), api_price_usd: 6 },
    { repo: REPO, pr: 9802, car_issue: 9737, train_issue: 9760, branch: 'feat/9737-a2', set_developer_executor: 'codex', rounds: 1, ...real(1), api_price_usd: 2 },
    { repo: REPO, pr: 9803, car_issue: 9738, train_issue: 9760, branch: 'feat/9738-b', set_developer_executor: 'claude', rounds: 1, ...real(1), api_price_usd: 3 },
    { repo: REPO, pr: 9804, car_issue: 9739, train_issue: 9751, branch: 'feat/9739-c', set_developer_executor: 'claude', rounds: 2, ...real(2), api_price_usd: null },
    { repo: REPO, pr: 9805, car_issue: null, train_issue: 9751, branch: 'train/0.7.43', set_developer_executor: 'claude', rounds: 1, ...real(9), api_price_usd: 1 },
    { repo: REPO, pr: 9807, car_issue: 9741, train_issue: 9760, branch: 'feat/9741-e', set_developer_executor: 'codex', rounds: null, ...real(null), api_price_usd: null },
    { repo: 'other/repo', pr: 9806, car_issue: 9740, train_issue: 9760, branch: 'feat/9740-d', set_developer_executor: 'codex', rounds: 3, ...real(5), api_price_usd: 9 },
  ],
  car_events_latest: [
    { repo: REPO, pr: 9801, event_id: '9801:k1', stage: 'known_issue_filed' },
    { repo: REPO, pr: 9802, event_id: '9802:k1', stage: 'known_issue_filed' },
    { repo: REPO, pr: 9803, event_id: '9803:m', stage: 'merged' },
  ],
  v_railgun: [
    { repo: REPO, car_issue: 9737, first_pr: 9801, release_pr: false, merged_at: T('12:00'), code_add: 200, go_to_ready_min: 180 },
    { repo: REPO, car_issue: 9738, first_pr: 9803, release_pr: false, merged_at: T('12:00'), code_add: 100, go_to_ready_min: 60 },
    { repo: REPO, car_issue: 9739, first_pr: 9804, release_pr: false, merged_at: T('12:00'), code_add: 100, go_to_ready_min: 120 },
    { repo: REPO, car_issue: 9741, first_pr: 9807, release_pr: false, merged_at: null, code_add: null, go_to_ready_min: 600 },
  ],
};

// protects: the lanes compared on other figures than each car's own, a car of two PRs counted once, an unmerged car's clock in the median, or a release PR or another repository's car counted
test('[1737-53c089] the Quality history shows each train\'s lanes side by side by executor: review rounds, verified real per 100 code lines, escapes, cost, GO to Ready', async () => {
  const db = fixtureJournal({ asRows: LANE_ROWS });
  const rows = await read(db)(lanesSql());
  db.close();
  const n = (v) => (v == null ? null : Number(v));
  assert.deepEqual(rows.map((r) => [Number(r.train_issue), r.executor, n(r.rounds), n(r.findings_real), Number(r.escapes), n(r.cost_usd), n(r.code_add)]).sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]) || (b[2] ?? -1) - (a[2] ?? -1)), [
    [9751, 'claude', 2, 2, 0, null, 100],
    [9760, 'claude', 1, 1, 0, 3, 100],
    [9760, 'codex', 3, 4, 2, 8, 200],
    [9760, 'codex', null, null, 0, null, null],
  ]);
  const section = lanesSection(rows);
  const table = section.split('\n').filter((l) => l.startsWith('|'));
  assert.equal(table[0], `| measure | [#9760](${config().repoUrl}/issues/9760) Claude | [#9760](${config().repoUrl}/issues/9760) Codex | [#9751](${config().repoUrl}/issues/9751) Claude |`);
  assert.deepEqual(table.slice(2), [
    '| cars | 1 | 2 | 1 |',
    '| review rounds a car | 1.0 | 3.0 | 2.0 |',
    '| verified real findings per 100 code lines | 1.0 | 2.0 | 2.0 |',
    '| escapes: known issues filed | 0 | 2 | 0 |',
    `| cost a car, at API prices | $3.00 | $8.00 (1 of 2 priced) | ${NOT_MEASURED} |`,
    '| GO → Ready, median | 1.0 h | 3.0 h | 2.0 h |',
  ]);
  assert.match(lanesSection(null), /could not be read/);
  assert.equal(lanesSection([]), '');
  const quiet = process.stderr.write;
  process.stderr.write = () => true;
  try {
    const r = await updateHistory({ queryImpl: async (sql) => (sql === lanesSql() ? rows : []), syncImpl: async () => ({ ok: true }), on: () => true, token: 't', writes: () => 'sqlite' });
    assert.ok(r.ok && r.body.includes('## Lanes, by executor'), 'the refresh renders the section');
  } finally {
    process.stderr.write = quiet;
  }
});

// protects: a train with no Codex lane drawn with an empty Codex column, or with nothing saying why it has one column
test('[1737-d4b5f0] a train with no Codex lane shows its Claude column alone, and the section says so', () => {
  const one = lanesSection([{ train_issue: 9751, executor: 'claude', rounds: 1 }, { train_issue: 9751, executor: null, rounds: 3 }]);
  assert.match(one, /\| measure \| \[#9751\]\([^)]*\) Claude \|\n\|---\|---\|\n\| cars \| 2 \|/);
  assert.doesNotMatch(one, /Codex \|/);
  assert.match(one, /No train here had a Codex lane: each shows its Claude column alone\./);
  const mixed = lanesSection([{ train_issue: 9760, executor: 'codex' }, { train_issue: 9751, executor: 'claude' }]);
  assert.match(mixed, /#9751 had no Codex lane: its Claude column alone\./);
  assert.doesNotMatch(mixed, /#9760 had no Codex lane/);
});

// protects: a Codex car's developer missing from its cost, a turn counted twice through a saved session, or an unpriced turn read as $0
test("a car's turns on another executor are its developer's cost: summed onto the newest PR, an unpriced turn the whole unknown", async () => {
  assert.deepEqual(turnSession([{ cost_usd: '1.25' }, { cost_usd: 0.75 }]), { requests: 2, costUsd: 2, unpriced: 0, unmapped: 0, tokens: null });
  assert.equal(turnSession([{ cost_usd: '1' }, { cost_usd: null }]).unpriced, 1);
  assert.equal(turnSession([]), null);
  const claude = { requests: 3, costUsd: 4, unpriced: 0, unmapped: 0, tokens: [1, 0, 0, 2, 3] };
  assert.deepEqual(withTurns(claude, turnSession([{ cost_usd: 1 }])), { ...claude, requests: 4, costUsd: 5 });
  assert.equal(withTurns(null, null), null);
  const asked = [];
  await readTurns(9737, { token: 't', queryImpl: async (sql, o) => (asked.push([sql, o.from]), []) });
  assert.deepEqual(asked, [["SELECT cost_usd FROM `{{project}}.{{dataset}}.turn_usage_latest` WHERE car_issue = 9737 AND repo = '{{repo}}'", 'write']]);

  const car = { pr: 9801, car_issue: 9737, train_issue: null, branch: 'feat/9737-a', merge_commit: null, opened_at: '2026-11-28T08:00:00.000Z' };
  const gh = (args) => (args[0] === 'pr' ? JSON.stringify({ files: [], headRefName: 'feat/9737-a', mergeCommit: null }) : args[0] === 'project' ? JSON.stringify({ fields: [] }) : JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [] } } } } }));
  const run = async (turns, saved) => {
    const written = [];
    await projectFields(9801, { post: true, gh, readCarImpl: async () => ({ car, events: [], reviews: [{ round: '1', source: 'car-report', cost_usd: '1' }], tests: [] }), queryImpl: async (sql) => (sql.includes('car_costs_latest') && sql.includes('pr = 9801') ? [saved] : []), sessionsImpl: async () => new Map(), turnsImpl: async () => turns, recordImpl: async (t) => (written.push(...(t.car_costs ?? [])), { ok: true }), diffImpl: () => [], token: 't', startImpl: async () => null });
    return written[0];
  };
  const quiet = process.stderr.write;
  process.stderr.write = () => true;
  try {
    const priced = await run([{ cost_usd: '2.5' }, { cost_usd: '0.5' }], { session_requests: 2, session_cost_usd: '3.000' });
    assert.deepEqual([priced.session_cost_usd, priced.api_price_usd, priced.session_requests], ['3.000', '4.000', 2], 'the turns read again, never the saved session on top of them');
    const unknown = await run([{ cost_usd: '2.5' }, { cost_usd: null }], null);
    assert.deepEqual([unknown.session_cost_usd, unknown.api_price_usd], [null, null]);
  } finally {
    process.stderr.write = quiet;
  }
});
