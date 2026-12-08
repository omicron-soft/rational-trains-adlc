import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { dispatchHolds, ledgerOf } from '../../train/holds.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import * as quality from '../../train/status/quality-view.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const LEDGER = ledgerOf({ at: '2026-11-27T10:00:00.000Z', answer: { envs: { dev: { missing: [] }, prod: { missing: [] } } } });

/** The core's sentence for a ready 0.9.4 behind 0.9.3 in `state`, the dispatch row as the snapshot builds it. */
function saidBehind(state) {
  const trains = [{ train: 9103, state, version: '0.9.3' }, { train: 9104, state: 'ready', version: '0.9.4', go: 'xx' }];
  const s = structuredClone(raw);
  const status = s.calls.status.data.status;
  const of = new Map(status.trains.map((t) => [t.train, t]));
  status.trains = trains.map((t) => ({ ...structuredClone(of.get(t.train) ?? of.get(9104)), ...t }));
  status.dispatch = dispatchHolds({ trains, blocksOf: () => ({ read: true, open: [] }), ledger: LEDGER });
  const v = allViews(s);
  const queued = v.line.next.find((t) => t.n === 9104);
  return [...v.line.signal.dispatch.map((d) => [d.says, d.waits_for]), [v.details[9104].waits_for, queued.waits_for]];
}

// protects: L1 a ready train named as waiting for a train that has already arrived or closed, which the signal passes, in the queue and the detail panel alike
test('#1767 a ready train behind an arrived or closed train reads next, behind a running one waits for it', () => {
  assert.deepEqual(saidBehind('arrived'), [['next', null], [null, null]]);
  assert.deepEqual(saidBehind('closed'), [['next', null], [null, null]]);
  assert.deepEqual(saidBehind('running'), [['waits for #9103', 9103], [9103, 9103]]);
});

const AT = '2026-11-01T10:00:00.000Z';
const LATER = '2026-11-01T11:00:00.000Z';
const finding = (id, at) => ({ pr: 9501, head: 'h1', finding_id: id, recorded_at: at, source: 'car-report', round: 1, reviewer: 'sonnet', kind: 'kept', severity: 'P2', verdict: 'real', overlap_ids: [], repo: REPO });
const run = (pr, at) => ({ pr, head: 'h1', round: 1, reviewer: 'sonnet', recorded_at: at, source: 'car-report', repo: REPO });

// protects: L7 a re-run's dropped finding still counted as a verified real P2 of its car, which review_runs_facts drops
test('#1767 a finding superseded by a later write of its review is not read, a finding with no run row still is', async () => {
  const rows = {
    cars: [9501, 9502].map((pr) => ({ pr, recorded_at: AT, source: 'fixture', car_issue: pr + 10, train_issue: 9500, state: 'MERGED', branch: `feat/${pr + 10}-a`, repo: REPO })),
    findings: [finding('S1', AT), finding('S2', LATER), { ...finding('S1', AT), pr: 9502 }],
    review_runs: [run(9501, AT), run(9501, LATER)],
  };
  const fx = fixtureJournal({ rows });
  const found = await quality.findings(async (view, sql) => ({ journal: { read: view }, rows: fx.query(sql) }), { train: 9500 });
  assert.deepEqual(found.rows.map((f) => [f.car_issue, f.finding_id]), [[9511, 'S2'], [9512, 'S1']]);
});

const closeOutRun = (pr, at, o = {}) => ({ pr, head: `m${pr}`, round: null, reviewer: 'codex', recorded_at: at, source: 'codex-train', train_issue: 9500, kept: 1, verified_real: 1, verified_false: 0, repo: REPO, ...o });
const closeOutFinding = (pr, id, at) => ({ pr, head: `m${pr}`, finding_id: id, recorded_at: at, source: 'codex-train', round: null, reviewer: 'codex', kind: 'kept', severity: 'P2', verdict: 'real', overlap_ids: [], train_issue: 9500, repo: REPO });

// protects: a close-out finding from before #986 (no train_run_at) listed by the findings tool while review_runs_facts drops it, or the reverse
test('[1824-426f93] a close-out finding with no train_run_at meets the run written with it, and the findings tool and review_runs_facts agree on it', async () => {
  const fx = fixtureJournal({
    rows: {
      review_runs: [closeOutRun(9601, AT), closeOutRun(9602, LATER, { train_run_at: AT })],
      findings: [closeOutFinding(9601, 'C1', AT), closeOutFinding(9602, 'C2', AT)],
    },
  });
  const found = await quality.findings(async (view, sql) => ({ journal: { read: view }, rows: fx.query(sql) }), { train: 9500 });
  const facts = fx.query('SELECT pr, unique_real, unique_unknown FROM review_runs_facts ORDER BY pr').map((r) => [r.pr, r.unique_real, r.unique_unknown].map(Number));
  fx.close();
  assert.deepEqual(found.rows.map((f) => [f.pr, f.finding_id]), [[9601, 'C1']], "C2 is older than its run's later write");
  assert.deepEqual(facts, [[9601, 1, 0], [9602, 0, 1]], 'C1 counted with its run, C2 not');
});
