// @ts-check
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { typed } from '../../train/status/mcp-server.mjs';
import * as quality from '../../train/status/quality-view.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const run = (/** @type {string} */ run_id, /** @type {string} */ at, more = {}) => ({ repo: REPO, run_id, recorded_at: at, source: 'fixture', started_at: at, verdict: 'PASSED', from_summary: false, branch: 'main', commit: 'c1', vitest_seconds: 100, wall_seconds: 200, tests_total: 10, ...more });
const finding = (/** @type {string} */ run_id, /** @type {string} */ commit, /** @type {string} */ at) => ({ repo: REPO, run_id, tool: 'eslint', kind: 'rule', rule: `r-${commit}`, recorded_at: at, source: 'build', started_at: at, commit, branch: 'main', mode: 'enforce', status: 'ok' });

// protects: a day's test cost shown whole while one of its runs had no price (C12)
test('#1375 a day with a $0.50 run and an unpriced one gives cost_usd 0.5 beside unpriced_runs 1, in both stores\' views', async () => {
  const fx = fixtureJournal({ rows: { test_runs: [run('p1', '2026-11-18T10:00:00.000Z', { cost_usd: 0.5 }), run('u1', '2026-11-18T11:00:00.000Z', { cost_usd: null })] } });
  const ask = async (/** @type {string} */ view, /** @type {string} */ sql) => ({ journal: { read: view }, rows: fx.query(sql) });
  const days = (await quality.testsTrend(ask, {})).rows;
  assert.deepEqual(days.map((d) => [d.runs, d.cost_usd, d.unpriced_runs]), [[2, 0.5, 1]]);
  fx.close();
  assert.match(fs.readFileSync(path.join(ROOT, 'quality', 'views', 'v_tests_trend.sql'), 'utf8'), /COUNTIF\(cost_usd IS NULL\) AS unpriced_runs/);
});

// protects: a short commit sha that looks like a number (01234567, 4e183920) read back as one (L10)
test('#1375 the text columns stay text on the SQLite twins and from BigQuery\'s REST shape', async () => {
  const shas = ['01234567', '4e183920'];
  const fx = fixtureJournal({ rows: { static_findings: [finding('11', shas[0], '2026-11-18T10:00:00.000Z'), finding('11', shas[1], '2026-11-18T10:00:00.000Z')] } });
  const ask = async (/** @type {string} */ view, /** @type {string} */ sql) => ({ journal: { read: view }, rows: fx.query(sql) });
  const rows = (await quality.staticAnalysers(ask, {})).rows;
  assert.deepEqual(rows.map((r) => [r.commit, r.run_id]), shas.map((s) => [s, '11']));
  fx.close();

  const rest = { commit: shas[1], head: shas[0], version: '10', run_id: '42', branch: '7', rule: '1e5', count: '3' };
  const want = { ...rest, count: 3 };
  assert.deepEqual(typed(rest), want);
  const bq = async (/** @type {string} */ view) => ({ journal: { read: view }, rows: [typed(rest)] });
  assert.deepEqual((await quality.staticAnalysers(bq, {})).rows[0], want);
});
