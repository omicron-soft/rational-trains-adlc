import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lastMerge } from '../../train/snapshot.mjs';
import { ranPath } from '../../train/status/ran-path.mjs';
import { carFacts } from '../../train/status/car-facts.mjs';

const at = (/** @type {string} */ hm) => `2026-11-18T${hm}:00.000Z`;

// protects: a car's merged_at taken from its first merge, not its last as v_railgun takes it (#1380, L9 = C10)
test('#1380 a car merged at 11:00 and 15:00 merged at 15:00', () => {
  const prs = [{ pr: 1, state: 'MERGED', merged_at: at('11:00') }, { pr: 2, state: 'CLOSED', merged_at: null }, { pr: 3, state: 'MERGED', merged_at: at('15:00') }];
  assert.equal(lastMerge(prs), at('15:00'));
  assert.equal(lastMerge([{ pr: 4, state: 'OPEN', merged_at: null }]), null);
});

/** @param {number} car @param {number[]} depends @param {string} go @param {string} merged */
const ran = (car, depends, go, merged) => ({ car, depends, state: 'merged', moments: [{ stage: 'status_in_progress', at: at(go) }], first_opened_at: at(go), merged_at: at(merged) });

// protects: a lone late car with no dependency beating the real chain (#1380, L8)
test('#1380 a lone 6 h car does not beat a 3 h chain 1, 2, 4; no dependencies give null', () => {
  const chain = [ran(1, [], '00:00', '01:00'), ran(2, [1], '01:00', '02:00'), ran(4, [2], '02:00', '03:00')];
  assert.deepEqual(ranPath([...chain, ran(9, [], '04:00', '10:00')]), [1, 2, 4]);
  assert.equal(ranPath([ran(1, [], '00:00', '01:00'), ran(9, [], '04:00', '10:00')]), null);
});

// protects: one reviewer on two models folded into one entry labelled with the last model (#1380, L5 = L13 = C6 = C20)
test('#1380 two rounds of one reviewer on two models give two entries', async () => {
  const rows = [{ pr: 50, car_issue: 7, train_issue: 900, branch: 'fix/7-a', opened_at: at('09:00') }];
  const run = (/** @type {number} */ round, /** @type {string | null} */ model, /** @type {number} */ seconds, /** @type {number} */ unique) => ({ pr: 50, round, scope: 'car', reviewer: 'claude', model, seconds, changed_read: 1, changed_files: 1, unique_real: unique, unique_real_critical: 0, kept: 1 });
  const runs = [run(1, 'sonnet-5-5', 300, 2), run(2, 'opus-5-5', 120, 1), run(3, null, 60, 0)];
  const askAll = async () => ({ journal: 'fixture', rows: [rows, [], runs] });
  const got = await carFacts({ askAll, train: 900 });
  const pick = (/** @type {any} */ r) => [r.model, r.seconds, r.unique_real, r.runs];
  assert.deepEqual(got.cars[0].reviewers.map(pick), [['sonnet-5-5', 300, 2, 1], ['opus-5-5', 120, 1, 1], [null, 60, 0, 1]]);
});
