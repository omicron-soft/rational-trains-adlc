import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { bestAccount, linesOf } from '../../train/usage.mjs';
import { fakeUsage, gateEnv, gateHome, OK } from './fake-usage-endpoint.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const GATE = path.join(systemRoot(), 'train/gate.sh');
const USAGE = path.join(systemRoot(), 'train/usage.mjs');
const FIVE_RESETS = '2026-10-12T20:00:00+00:00';
const WEEK_RESETS = '2026-10-16T07:00:00+00:00';
const out = (r) => r.stdout.trim().split('\n');
const rowsOf = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

async function withStandIn(answer, body) {
  const usage = await fakeUsage([answer]);
  const h = gateHome();
  try {
    await body({ usage, h });
  } finally {
    usage.close();
    h.done();
  }
}

// protects: [1848-b274c0] usage.mjs's line says the figure is what is left, and the gate reads that line as it did the bare one
test('[1848-b274c0] usage.mjs prints `<N>% left, resets <when>`, and gate.sh still reads the figure, the reset and its row', async () => {
  await withStandIn(OK(45, 98), async ({ usage, h }) => {
    const said = spawnSync(process.execPath, [USAGE], { env: gateEnv(h, usage), encoding: 'utf8', timeout: 60_000 });
    assert.deepEqual(out(said).slice(0, 2), [`45% left, resets ${FIVE_RESETS}`, `98% left, resets ${WEEK_RESETS}`], said.stderr);

    const runs = path.join(h.home, 'gate-runs.jsonl');
    const r = spawnSync('bash', [GATE, '--check'], { env: gateEnv(h, usage, { GATE_RUNS_FILE: runs }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(out(r).at(-1), 'GATE: GO', r.stdout + r.stderr);
    assert.match(r.stdout, /; 5h window left: 45% \(resets 2026-10-12T20:00:00\+00:00; read \d+ s ago\)\n/, 'the shared reading of the run before');
    assert.ok(out(r).includes(`weekly window left: 98% (resets ${WEEK_RESETS})`), r.stdout);
    const [row] = rowsOf(runs);
    assert.deepEqual([row.five_hour_left_pct, row.weekly_left_pct, Date.parse(row.five_hour_resets_at), Date.parse(row.weekly_resets_at)], [45, 98, Date.parse(FIVE_RESETS), Date.parse(WEEK_RESETS)]);
  });

  await withStandIn(OK(-3.5, 98), async ({ usage, h }) => {
    const r = spawnSync('bash', [GATE, '--check'], { env: gateEnv(h, usage), encoding: 'utf8', timeout: 60_000 });
    assert.equal(out(r).at(-1), 'GATE: WAIT (<10% of the 5-hour window left)', 'an overdrawn window, its minus sign read');
    assert.ok(r.stdout.includes(`5h window left: -3.5% (resets ${FIVE_RESETS})`), r.stdout);
  });
});

// protects: [1848-b274c0] --best still ranks accounts by the figure of the line that now says `left`
test('[1848-b274c0] --best reads each account from the worded line', async () => {
  const lines = { main: linesOf({ five_hour: { left: 60, resets_at: 'r' }, seven_day: { left: 20, resets_at: 'w' } }), family: linesOf({ five_hour: { left: 50, resets_at: 'r' }, seven_day: { left: 70.5, resets_at: 'w' } }) };
  const best = await bestAccount([{ name: 'main', dir: '/m' }, { name: 'family', dir: '/f' }], { env: { GATE_RESERVE_NOW: '10', GATE_WEEKLY_RESERVE_NOW: '10' }, read: async (a) => lines[a.name] });
  assert.deepEqual(best, ['family', 'main: 5-hour 60% left, weekly 20% left', 'family: 5-hour 50% left, weekly 70.5% left']);
});
