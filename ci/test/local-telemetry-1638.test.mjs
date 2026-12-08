import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { statusTools } from '../../train/status/mcp-server.mjs';

const FIXTURE = path.join(systemRoot(), 'ci/test/fixtures/ops/raw.json');
const NOW = '2026-11-29T12:00:00.000Z';
const ok = (data) => ({ ok: true, data, ms: 1 });

async function viewsOn(write) {
  const raw = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const dir = stateDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify({ schema: 2, at: NOW, status: raw.calls.status.data.status }));
  const journal = {
    readStore: () => 'sqlite',
    writeStore: () => write,
    readToken: () => 'sqlite',
    freshness: ({ store }) => ({ store, synced_at: write === 'bigquery' ? NOW : null, stale: false, why: null }),
    journalName: (table) => `\`${table}\` in the SQLite journal`,
    readOnlyQuery: async () => [],
  };
  const tools = await statusTools({ now: () => new Date(NOW), journal, read: async () => [] });
  const calls = { ...raw.calls };
  for (const name of ['status', 'tests_trend', 'compute_costs', 'scorecard', 'coverage', 'flaky_files', 'slowest_files', 'static_analysers']) {
    calls[name] = ok(await tools.call(name, name === 'compute_costs' ? { grain: 'train' } : {}));
  }
  assert.equal(calls.tests_trend.data.journal.store, 'sqlite');
  assert.equal(calls.tests_trend.data.journal.stale, false);
  return allViews({ ...raw, fetched_at: NOW, calls });
}

for (const write of ['sqlite', 'bigquery']) {
  test(`[1638-064f7b] Telemetry's test-cost tile follows the ${write} write store while reads are SQLite`, async () => {
    const views = await viewsOn(write);
    const tile = views.quality_trends.find((s) => s.key === 'tests_usd_per_car');
    assert.ok(tile, 'the test-cost figure remains present');
    assert.equal(tile.label, write === 'sqlite' ? 'Tests per car' : 'Cloud tests per car');
  });

  test(`[1638-bd6aff] Telemetry's cloud billing gaps follow the ${write} write store while reads are SQLite`, async () => {
    const views = await viewsOn(write);
    for (const name of ['v_costs', 'v_gemini_reconcile']) {
      const gap = views.quality_gaps.find((g) => g.view.includes(name));
      if (write === 'bigquery') {
        assert.ok(gap, `${name} stays visible for a cloud deployment reading its fresh cache`);
        assert.doesNotMatch(JSON.stringify(gap), /not this deployment's/);
      } else if (gap) {
        const text = Object.values(gap).join(' ');
        assert.ok(text.includes('➖') && text.includes("not this deployment's"), `${name} must be omitted or marked not this deployment's: ${text}`);
      }
    }
  });
}
