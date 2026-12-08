// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { REPO } from '../../lib/test-names.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { telemetryView } from '../../train/ops/core/telemetry.mjs';
import { coverageBuilds } from '../../train/status/quality-view.mjs';

const run = (run_id, started_at, more = {}) => ({ run_id, started_at, recorded_at: started_at, source: 'fixture', verdict: 'PASSED', from_summary: true, branch: 'main', coverage_build: true, repo: REPO, ...more });
const OTHER = 'someone/else';

/** @param {Record<string, any>[]} test_runs */
async function history(test_runs) {
  const fx = fixtureJournal({ rows: { test_runs } });
  try {
    return await coverageBuilds(async (view, sql) => ({ journal: { read: view }, rows: fx.query(sql) }));
  } finally {
    fx.close();
  }
}

// protects: Telemetry's reason counting another repository's builds, a car's affected run, a plain test run, or only the chart's newest rows
test("#1539 the coverage builds' history: this repository's full coverage builds alone, the first one's start, how many have a figure", async () => {
  const none = await history([run('t1', '2026-11-10T03:00:00.000Z', { coverage_build: false })]);
  assert.deepEqual([none.builds, none.since, none.measured], [0, null, 0]);
  const rows = [
    run('c1', '2026-11-13T03:00:00.000Z'),
    run('c2', '2026-11-21T15:41:27.000Z', { scope: 'full' }),
    run('c3', '2026-11-22T03:00:00.000Z', { scope: 'affected', coverage_lines_pct: 70 }),
    run('c4', '2026-11-01T03:00:00.000Z', { repo: OTHER, coverage_lines_pct: 60 }),
  ];
  const old = await history(rows);
  assert.deepEqual([old.builds, old.since, old.measured], [2, '2026-11-13T03:00:00.000Z', 0]);
  const measured = await history([...rows, run('c5', '2026-11-25T03:00:00.000Z', { coverage_lines_pct: 71.5 })]);
  assert.deepEqual([measured.builds, measured.measured], [3, 1]);
  const rest = await coverageBuilds(async (view) => ({ journal: { read: view }, rows: [{ builds: '34', started_at: '1.7630064E9', measured: '0' }] }));
  assert.deepEqual([rest.builds, rest.since, rest.measured], [34, '2025-11-13T04:00:00.000Z', 0], "BigQuery's REST shape reads as the SQLite twin's");
});

const raw = (coverage) => ({ calls: { coverage }, heavy_at: '2026-11-25T08:00:00.000Z' });
const answered = (builds, h, journal = { store: 'sqlite' }) => ({ ok: true, ms: 1, data: { journal, dir: '(all)', builds, history: h } });

// protects: Telemetry's coverage charts reading "no data" where the journal knows why, or a reason in place of a pending, failed or unmeasured read
test("#1539 Telemetry's empty coverage charts say why: no build, builds with no figure; a figure, or an unread journal, keeps its own", () => {
  const view = (c) => telemetryView(raw(c)).coverage;
  assert.equal(view(answered([], { builds: 0, since: null, measured: 0 })).empty, 'No coverage build is recorded.');
  assert.equal(view(answered([], { builds: 34, since: '2026-11-13T03:00:00.000Z', measured: 0 })).empty, '34 coverage builds since 2026-11-13, none recorded a figure.');
  assert.equal(view(answered([], { builds: 1, since: '2026-11-13T03:00:00.000Z', measured: 0 })).empty, '1 coverage build since 2026-11-13, none recorded a figure.');
  const drawn = view(answered([{ day: '2026-11-25', lines_pct: 71.5, branches_pct: 60 }], { builds: 35, since: '2026-11-13T03:00:00.000Z', measured: 1 }));
  assert.deepEqual([drawn.empty, drawn.rows.map((r) => r.lines)], [null, [71.5]]);
  assert.equal(view(answered([], null)).empty, null, 'no history read: the chart says no data, as before');
  const failed = view({ ok: false, error: 'the journal read failed: down', ms: 1 });
  assert.deepEqual([failed.ok, failed.error, failed.empty], [false, 'the journal read failed: down', null]);
  const pending = view({ pending: true });
  assert.deepEqual([pending.pending, pending.empty], [true, null]);
  assert.equal(view(answered([], { builds: 3, since: '2026-11-13', measured: 0 }, { store: 'sqlite', measured: false, why: 'no journal here' })).empty, null, 'an unmeasured read keeps its own words');
});
