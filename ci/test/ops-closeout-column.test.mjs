import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { indexOf } from '../../train/ops/core/base.mjs';
import { carTable } from '../../train/ops/core/cars.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const ARRIVED = 9102;
const RUN = '2026-11-18T10:00:00.000Z';

// protects: #1378 C28 the close-out's findings, as findings_latest keeps them (the raw reviewer, train_run_at set), land on the car whose PR they read
test("the car table: the close-out's findings per car, by their train-level run, never a car's own review", () => {
  const t = indexOf(raw).trainOf.get(ARRIVED);
  assert.ok(carTable(raw, t).cars.every((c) => c.closeout === null), 'findings unread: unknown, never none');
  const closeout = { train_issue: ARRIVED, car_issue: null, train_run_at: RUN };
  const rows = [
    { ...closeout, reviewer: 'codex', pr: 9133, verdict: 'real' }, { ...closeout, reviewer: 'codex', pr: 9133, verdict: 'false' },
    { ...closeout, reviewer: 'claude', pr: 9134, verdict: null },
    { train_issue: ARRIVED, car_issue: 9123, train_run_at: null, reviewer: 'sonnet', pr: 9133, verdict: 'real' },
  ];
  const r = { ...raw, calls: { ...raw.calls, train_quality: { [ARRIVED]: { findings: { ok: true, data: { findings: rows } } } } } };
  const tb = carTable(r, t);
  const by = Object.fromEntries(tb.cars.map((c) => [c.n, c.closeout]));
  assert.deepEqual(by, { 9123: { codex: { found: 2, real: 1, false: 1 } }, 9124: { claude: { found: 1, real: 0, false: 0 } }, 9125: {} });
  assert.ok(tb.columns.some((c) => c.key === 'closeout'));
});
