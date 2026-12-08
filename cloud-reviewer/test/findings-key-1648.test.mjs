import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import * as quality from '../../train/status/quality-view.mjs';

const AT = '2026-11-01T10:00:00.000Z';
const DEFECT = 'F000000000000001';
const ROWS = {
  cars: [{ pr: 9501, recorded_at: AT, source: 'fixture', car_issue: 9511, train_issue: 9500, state: 'MERGED', branch: 'feat/9511-a', repo: REPO }],
  findings: [
    { pr: 9501, head: 'h1', finding_id: 'S1', recorded_at: AT, source: 'car-report', round: 1, reviewer: 'sonnet', kind: 'kept', severity: 'P2', verdict: 'real', overlap_ids: [], finding_key: DEFECT, repo: REPO },
    { pr: 9501, head: 'h1', finding_id: 'A1', recorded_at: AT, source: 'car-report', round: 1, reviewer: 'codex', kind: 'kept', severity: 'P2', verdict: 'false', overlap_ids: [], repo: REPO },
  ],
};

// protects: #1648 each finding carries its finding_key, so the pane counts one defect once; a journal whose table lacks the column still answers, the key null, and any other failure stays one
test('#1648 the findings tool carries finding_key, and reads a journal before the column without it', async () => {
  const fx = fixtureJournal({ rows: ROWS });
  const found = await quality.findings(async (view, sql) => ({ journal: { read: view }, rows: fx.query(sql) }), { train: 9500 });
  assert.deepEqual(found.rows.map((f) => [f.car_issue, f.finding_id, f.finding_key]), [[9511, 'A1', null], [9511, 'S1', DEFECT]]);
  /** @type {string[]} */
  const sent = [];
  const old = async (/** @type {string} */ view, /** @type {string} */ sql) => {
    sent.push(sql);
    if (sql.includes('finding_key')) throw new Error('Unrecognized name: finding_key at [1:200]');
    return { journal: { read: view }, rows: [{ finding_id: 'S1', severity: 'P2' }] };
  };
  assert.deepEqual((await quality.findings(old, { train: 9500 })).rows, [{ finding_id: 'S1', severity: 'P2', finding_key: null }]);
  assert.equal(sent.length, 2);
  await assert.rejects(
    quality.findings(async () => {
      throw new Error('quota exceeded');
    }, { train: 9500 }),
    /quota exceeded/,
  );
});
