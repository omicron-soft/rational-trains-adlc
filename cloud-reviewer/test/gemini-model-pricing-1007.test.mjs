// Imported first: the made-up names, before the code it tests.
import { FAKE } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withEarlierRuns } from '../cloud-run.mjs';
import { modelOf, modelStats } from '../lib/report-findings.mjs';
import { GEMINI_RATES } from '../lib/gemini-rates.mjs';
import { reviewRunRows } from '../../quality/reviews.mjs';

void FAKE;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const head = 'f'.repeat(40);
const PRO = 'gemini-3.1-pro-preview';
const ARGON = 'gemini-4-argon';

test('a commit reviewed on 3.1 Pro and then on Argon is not filed under Argon', () => {
  // 3.1 Pro at list (its discount is not in force), then Argon at half of list (its launch discount).
  const first = { execution: 'e1', head, model: PRO, costUsd: 8, costEffectiveUsd: 8 };
  const second = JSON.stringify({ execution: 'e2', head, model: ARGON, costUsd: 4, costEffectiveUsd: 2 });
  const merged = JSON.parse(withEarlierRuns(second, first));
  assert.deepEqual(merged.earlierRuns, [{ execution: 'e1', model: PRO, costUsd: 8, costEffectiveUsd: 8 }]);
  assert.deepEqual(merged.headModels, [PRO, ARGON]);
  assert.deepEqual([merged.headCostUsd, merged.headCostEffectiveUsd], [12, 10]);

  assert.equal(modelOf(merged), `${PRO} + ${ARGON}`);
  const stats = modelStats(merged, [], 'Gemini');
  assert.equal(stats.model, `${PRO} + ${ARGON}`);
  assert.deepEqual([stats.costUsd, stats.costEffectiveUsd], [12, 10]);
  const [row] = reviewRunRows({ pr: 1007, rounds: [{ head, gemini: stats }] });
  assert.equal(row.model, `${PRO} + ${ARGON}`);
  assert.equal(row.cost_usd, '12.000');

  assert.ok(GEMINI_RATES.discounts.every((d) => d.model !== row.model));
  const view = fs.readFileSync(path.join(HERE, '..', '..', 'quality', 'views', 'reviewer_discounts.sql'), 'utf8');
  const models = [...view.matchAll(/'([^']+)' AS model/g)].map((m) => m[1]);
  assert.deepEqual(models, [PRO, ARGON]);
  assert.ok(!models.includes(row.model));
});

test('one model on a commit stays that model; a third model joins the name', () => {
  const same = JSON.parse(withEarlierRuns(JSON.stringify({ execution: 'e2', head, model: ARGON, costUsd: 4, costEffectiveUsd: 2 }), { execution: 'e1', head, model: ARGON, costUsd: 2, costEffectiveUsd: 1 }));
  assert.equal(same.headModels, undefined);
  assert.equal(modelOf(same), ARGON);
  assert.equal(modelStats(same, [], 'Gemini').model, ARGON);

  const legacy = JSON.parse(withEarlierRuns(JSON.stringify({ execution: 'e2', head, model: ARGON, costUsd: 4 }), { execution: 'e1', head, costUsd: 2 }));
  assert.equal(legacy.headModels, undefined);
  assert.equal(modelOf(legacy), ARGON);

  const third = JSON.parse(withEarlierRuns(JSON.stringify({ execution: 'e3', head, model: PRO, costUsd: 1 }), JSON.parse(withEarlierRuns(JSON.stringify({ execution: 'e2', head, model: ARGON, costUsd: 4 }), { execution: 'e1', head, model: PRO, costUsd: 2 }))));
  assert.deepEqual(third.earlierRuns.map((r) => r.model), [PRO, ARGON]);
  assert.deepEqual(third.headModels, [PRO, ARGON]);
  assert.equal(modelOf(third), `${PRO} + ${ARGON}`);

  assert.equal(modelOf({ model: PRO }), PRO);
  assert.equal(modelOf({}), null);
  assert.equal(modelOf(null), null);
});
