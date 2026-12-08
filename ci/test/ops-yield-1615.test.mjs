// #1615: its own file, ops-core.test.mjs being at the 800-line ceiling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../../lib/test-names.mjs';
import { indexOf, trainYield } from '../../train/ops/core/base.mjs';
import { closeoutReviews, reviewTable } from '../../train/ops/core/cars.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const ARRIVED = 9102;
const UNMEASURED = { ok: true, data: { journal: { measured: false, why: 'x' }, reviewers: [] } };
const withYield = (calls) => ({ ...raw, calls: { ...raw.calls, train_quality: { [ARRIVED]: { review_yield: UNMEASURED } }, ...calls } });

// protects: a SQLite-only journal's per-train review_yield read as "none recorded" on the train card (#1615)
test("a train's review_yield that measured nothing is not read: the close-out says 'not read', the table why", () => {
  const r = withYield({ review_yield: UNMEASURED });
  const t = indexOf(r).trainOf.get(ARRIVED);
  assert.deepEqual([t.state, closeoutReviews(r, t).state], ['arrived', 'not read']);
  assert.deepEqual([reviewTable(r, t).rows, reviewTable(r, t).read], [[], 'not measured: x']);
  assert.deepEqual([trainYield(r, ARRIVED).own, trainYield(r, ARRIVED).unmeasured], [false, 'x']);
});

// protects: the newest rows dropped where the train's own read measured nothing (#1615)
test("the newest rows stand in for a train's own read that measured nothing, and say so", () => {
  const r = withYield({});
  const t = indexOf(r).trainOf.get(ARRIVED);
  assert.equal(closeoutReviews(r, t).state, 'run');
  assert.equal(reviewTable(r, t).read, 'not measured: x; the newest rows');
  const measured = { ...raw, calls: { ...raw.calls, train_quality: { [ARRIVED]: { review_yield: { ok: true, data: { reviewers: [] } } } } } };
  assert.deepEqual([trainYield(measured, ARRIVED).own, trainYield(measured, ARRIVED).rows, reviewTable(measured, t).read], [true, [], 'this train']);
});
