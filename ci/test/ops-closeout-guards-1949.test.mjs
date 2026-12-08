import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { closeOutHoldItems } from '../../train/holds.mjs';
import { indexOf, livenessOf } from '../../train/ops/core/base.mjs';
import { carTable } from '../../train/ops/core/cars.mjs';
import { changedTrains, refreshQuick } from '../../train/ops/core/refresh.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-12-02T12:00:00Z');
const BEAT = { at: new Date(NOW - 60 * 60_000).toISOString(), line: 'close-out step 3' };
const STEP = { stepId: 's-7', train: 1866, status: 'open', issue: 1947, ordinal: 1, title: 'apply the migration', kind: 'migration' };

/** A running train in its close-out, as snapshot.mjs closeOutOf writes it; `legacy` drops hold_items, as a snapshot before #1875 did. */
function running(steps, legacy = false) {
  const items = closeOutHoldItems({ state: 'running', boxes: { count: 5, open: ['3', '4'] }, steps });
  const closeout = legacy ? { state: 'filed', holds: items.map((h) => h.text) } : { state: 'filed', holds: items.map((h) => h.text), hold_items: items };
  return { train: 1866, state: 'running', roles: [], heartbeat: BEAT, cars: [], closeout };
}

// protects: [1949-009d19] conductor-ticked boxes read as the owner's wait, so a close-out never reads stalled
test('[1949-009d19] open boxes alone leave a quiet close-out stalled; an open journal step still waits for the owner, with and without hold_items', () => {
  for (const legacy of [false, true]) {
    const boxes = livenessOf(running([], legacy), NOW);
    assert.deepEqual([boxes.level, boxes.wait], ['stalled', null], `boxes only (legacy ${legacy})`);
    const step = livenessOf(running([STEP], legacy), NOW);
    assert.equal(step.level, 'waits', `an open step (legacy ${legacy})`);
    assert.match(step.wait.md, /7\.1 "apply the migration" open/);
    assert.doesNotMatch(step.wait.md, /step 3 open/);
  }
});

const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const ARRIVED = 9102;
const ROW = { train_issue: ARRIVED, car_issue: null, train_run_at: '2026-11-18T10:00:00.000Z', reviewer: 'codex', pr: 9133, verdict: 'real' };
const byCar = (findings) => Object.fromEntries(carTable({ ...raw, calls: { ...raw.calls, train_quality: { [ARRIVED]: { findings } } } }, indexOf(raw).trainOf.get(ARRIVED)).cars.map((c) => [c.n, c.closeout]));

// protects: [1949-dd98f1] kept close-out findings make a car they never read say "none on this car"
test('[1949-dd98f1] kept close-out findings keep the car they read and leave the car they lack not read; a fresh read says none', () => {
  const fresh = { ok: true, data: { findings: [ROW] } };
  assert.deepEqual(byCar({ ...fresh, kept_from: '2026-11-18T11:00:00.000Z' }), { 9123: { codex: { found: 1, real: 1, false: 0 } }, 9124: null, 9125: null });
  assert.deepEqual(byCar(fresh), { 9123: { codex: { found: 1, real: 1, false: 0 } }, 9124: {}, 9125: {} });
});

// protects: [1949-60a70a] a status read that failed counting every train as dropped, each starting a train_figures read
test('[1949-60a70a] a failed status read starts no figures read', async () => {
  const before = { trains: [{ train: 7, state: 'running', cars: [] }, { train: 8, state: 'arrived', cars: [] }] };
  assert.deepEqual([changedTrains(before, undefined), changedTrains(undefined, before)], [[], []]);
  const at = new Date(NOW).toISOString();
  const prev = { fetched_at: at, heavy_at: at, health_at: at, calls: { status: { ok: true, data: { status: before } }, board: { ok: true, data: { trains: [] } } } };
  const callTool = async (name) => (name === 'status' ? { ok: false, error: 'timeout after 30 s', ms: 1 } : { ok: true, data: {}, ms: 1 });
  const next = await refreshQuick(callTool, prev, { now: NOW + 30_000 });
  assert.deepEqual([next.changed, next.heavy_due?.trains ?? []], [[], []]);
});
