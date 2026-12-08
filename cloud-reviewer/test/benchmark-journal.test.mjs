import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { DASHBOARD_VIEWS } from '../../quality/dashboard-link.mjs';
import { append, ID_OF, query, RowsRefused, SYSTEM_VERSION_TABLES, writersColumns } from '../../quality/journal.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';
import { INDEXES, NOT_PULLED, tableSchema } from '../../quality/sqlite-schema.mjs';
import { readReport } from '../../quality/bench/report.mjs';
import { twins } from '../../quality/sqlite-views.mjs';

process.env.RT_GCP_PROJECT = 'none';

const TABLE = 'benchmark_runs';
const VIEW = 'v_benchmark';
const OTHER = 'example-owner/rational-delivery';
const quality = path.join(systemRoot(), 'quality');
const token = 'sqlite';
const T = `\`{{project}}.{{dataset}}.${TABLE}\``;
const V = `\`{{project}}.{{dataset}}.${VIEW}\``;
const AT = '2026-11-09T10:00:00.000Z';
const LATER = '2026-11-09T11:00:00.000Z';

const row = (task, o = {}) => ({
  recorded_at: AT, source: 'evaluate', set_name: 'RTB-1', task, arm: 'A', run_id: 'rtb-1-a-r1-20261109T090000Z', repetition: 1,
  model: 'claude-opus-5-5', effort: 'high', reviewers: [], status: 'predicted', reason: null, resolved: true, regressions: 0,
  not_evaluated: null, cost_usd: 1.5, tokens: 1000, seconds: 60, methodology_version: '1', ...o,
});
const code = (sql) => sql.replace(/--[^\n]*/g, '');
const runsOf = async (where = '') => query(`SELECT * FROM ${V}${where} ORDER BY repo, run_id`, { token });

// protects: a table that setup.sh, the SQLite schema, the stamps or the types do not know, so its first write fails
test('#799 benchmark_runs is registered: setup.sh, the SQLite indexes, the stamps, the writer and the types', () => {
  const setup = fs.readFileSync(path.join(quality, 'setup.sh'), 'utf8');
  assert.match(setup, /^table benchmark_runs recorded_at set_name,arm,run_id "/m);
  assert.deepEqual(INDEXES[TABLE], ['recorded_at', 'set_name', 'arm', 'run_id']);
  assert.ok(VIEWS.includes(VIEW));
  assert.ok(SYSTEM_VERSION_TABLES.includes(TABLE));
  const fields = tableSchema(TABLE);
  for (const name of ['repo', 'rt_version']) assert.deepEqual(fields.filter((f) => f.name === name).map((f) => [f.type, f.mode]), [['STRING', 'NULLABLE']], name);
  assert.deepEqual(Object.keys(row('t')).sort(), writersColumns(fields).sort(), 'a row of every column the writer sends');
  assert.match(fs.readFileSync(path.join(systemRoot(), 'types/journal.generated.d.ts'), 'utf8'), /benchmark_runs: \{/);
});

// protects: a long task id with a repository stamp passing BigQuery's 128-character insertId, which refuses the whole write (#866)
test('#866 the insertId is a hash: within 128 characters, the same for the same row, apart for another repository, task or write', () => {
  const long = row(`django__django-${'9'.repeat(150)}`, { repo: `${'o'.repeat(39)}/${'r'.repeat(100)}@install-1` });
  assert.match(ID_OF[TABLE](long), /^[0-9a-f]{64}$/);
  assert.equal(ID_OF[TABLE]({ ...long }), ID_OF[TABLE](long));
  const ids = [long, row('t-1'), row('t-1', { repo: OTHER }), row('t-2'), row('t-1', { recorded_at: LATER }), row('t-1', { arm: 'B' })].map(ID_OF[TABLE]);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ID_OF[TABLE](row('t-1', { repo: null })), ID_OF[TABLE](row('t-1')), 'no stamp is one id, written or not');
});

// protects: a delivery figure (Railgun, DORA, cost per car, scorecard, v_rt_versions) counting the benchmark's tasks
test('#799 no view but v_benchmark reads benchmark_runs, none reads v_benchmark, and the dashboard has no source on it', () => {
  const files = (dir) => fs.readdirSync(path.join(quality, dir)).filter((f) => f.endsWith('.sql')).map((f) => [`${dir}/${f}`, fs.readFileSync(path.join(quality, dir, f), 'utf8')]);
  const all = [...files('views'), ...files('views-sqlite'), ...twins().filter((t) => !t.file).map((t) => [`LATEST_TWINS.${t.name}`, t.sql])];
  const readers = all.filter(([, sql]) => /\b(benchmark_runs|v_benchmark)\b/.test(code(sql))).map(([name]) => name);
  assert.deepEqual(readers.sort(), ['views-sqlite/v_benchmark.sql', 'views/v_benchmark.sql']);
  assert.ok(!DASHBOARD_VIEWS.includes(VIEW));
});

// protects: a rescore counted twice, a repeated write kept twice, or rows written with no version stamp
test('#799 written through the journal on SQLite: stamped, a repeated write kept once, a rescore read as the newest', async () => {
  const first = [row('t-1'), row('t-2', { resolved: false, regressions: 2 }), row('t-3', { status: 'abstained', reason: 'the agent left the working tree unchanged', resolved: null, regressions: null, not_evaluated: 'no patch' })];
  assert.equal(await append(TABLE, first, { token }), 3);
  assert.equal(await append(TABLE, [first[0]], { token }), 1, 'BigQuery counts a deduplicated row as sent');
  await append(TABLE, [row('t-2', { recorded_at: LATER, resolved: true, regressions: 0 })], { token });
  const raw = await query(`SELECT task, repo, rt_version, recorded_at FROM ${T} ORDER BY task, recorded_at`, { token });
  assert.deepEqual(raw.map((r) => r.task), ['t-1', 't-2', 't-2', 't-3'], 'one row per write, the repeated one kept once');
  assert.ok(raw.every((r) => r.repo === REPO && r.rt_version === rtVersion()), 'the first deployment stamps its own repository (#941), and the version of the writing checkout');
  await append(TABLE, [row('t-1', { run_id: 'given' })], { token, version: '9.9.9' });
  assert.deepEqual(await query(`SELECT rt_version FROM ${T} WHERE run_id = 'given'`, { token }), [{ rt_version: '9.9.9' }], "the run's version, when the writer names it");
  const [run] = await runsOf(" WHERE run_id = 'rtb-1-a-r1-20261109T090000Z'");
  assert.equal(run.repo, REPO, 'a NULL repo is the configured repository');
  assert.deepEqual(
    [run.tasks, run.evaluated, run.resolved, run.not_evaluated, run.abstained, run.failed, run.regressions, Number(run.resolved_rate).toFixed(4)],
    ['3', '2', '2', '1', '1', '0', '0', (2 / 3).toFixed(4)],
  );
  assert.deepEqual([Number(run.cost_usd), Number(run.cost_per_task), Number(run.cost_per_resolved)], [4.5, 1.5, 2.25]);
  await assert.rejects(append(TABLE, [row('t-9', { task: null })], { token }), RowsRefused);
});

// protects: two repositories' runs with the same ids folded into one, or one unknown cost read as $0
test('#799 a named installation: the same set, arm, run and task ids from two repositories stay apart', async () => {
  const run = 'rtb-1-a-r1-two-repos';
  const rows = [row('t-1', { run_id: run }), row('t-2', { run_id: run, cost_usd: null })];
  await append(TABLE, rows, { token });
  await append(TABLE, rows.map((r) => ({ ...r, resolved: false })), { token, repo: OTHER });
  const raw = await query(`SELECT repo FROM ${T} WHERE run_id = '${run}' ORDER BY repo`, { token });
  assert.deepEqual(raw.map((r) => r.repo ?? 'none'), [REPO, REPO, OTHER, OTHER], 'each its own repository, the first deployment too (#941)');
  const runs = await runsOf(` WHERE run_id = '${run}'`);
  assert.deepEqual(runs.map((r) => [r.repo, r.tasks, r.resolved]), [[OTHER, '2', '0'], [REPO, '2', '2']].sort());
  for (const r of runs) assert.deepEqual([r.cost_usd, r.cost_per_task, r.cost_per_resolved], [null, null, null], `${r.repo}: unknown, never $0`);
});

// protects: cloud benchmark results hidden once reads turn local: benchmark_runs is never pulled (#1339)
test('#1339 the RTB report reads the write store, since the local copy holds no benchmark_runs', async () => {
  assert.ok(NOT_PULLED.includes(TABLE));
  const cloud = [{ arm: 'A', run_id: 'r1', model: 'm', effort: 'high', rt_version: '0.7.34', resolved: 2, regressions: 0, abstained: 0, cost_usd: 3, resolved_rate: 0.5, last_row_at: AT }];
  const read = async (_sql, o) => (o?.from === 'write' ? cloud : []);
  assert.match(await readReport({ read }), /^RTB-1 on RT 0\.7\.34 with m \(high\): A 50\.0% \(1 run\)/);
});
