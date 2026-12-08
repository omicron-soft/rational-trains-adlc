// The Factory Center's heavy figures (#1599): each one's source, "not measured" with its reason, and the client's wait per tool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../../lib/test-names.mjs';
import { HEAVY_DEADLINE_MS } from '../../quality/bounded-read.mjs';
import { qualityTrends, qualityView, reviewerTrends, rhythmView } from '../../train/ops/core/quality.mjs';
import { telemetryView } from '../../train/ops/core/telemetry.mjs';
import { HEAVY_CALL_MS, mcpClient, TOOL_MS } from '../../train/ops/node/mcp-client.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OPS = path.join(here, '../../train/ops');
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));

// protects: a figure read from BigQuery past the copy's budget, or not measured, drawn as if the copy gave it
test('#1599 each heavy figure names its source: the local copy, BigQuery past its budget, or not measured with its reason', () => {
  const why = "the local copy's v_train_scorecard is over its budget (over its 512 MB budget, stopped): read from BigQuery";
  const local = { store: 'sqlite', synced_at: '2026-11-23T01:00:00Z', stale: false, why: null };
  const unread = { store: 'sqlite', synced_at: null, stale: false, why: "the SQLite journal's v_reviewer_stats is over its budget (over its 512 MB budget, stopped), and there is no BigQuery journal to read it from", measured: false };
  const ok = (data) => ({ ok: true, data, ms: 1 });
  const rail = structuredClone(raw.calls.railgun);
  rail.data.journal = { store: 'bigquery', synced_at: null, stale: false, why: why.replace('v_train_scorecard', 'v_railgun_trains') };
  const calls = { ...raw.calls, scorecard: ok({ journal: { store: 'bigquery', why }, trains: [{ train_issue: 9102, cars: 3, merged: 3 }] }), tests_trend: ok({ journal: local, days: [] }), review_yield: ok({ journal: unread, reviewers: [] }), railgun: rail };
  const r = { ...raw, calls };
  const T = telemetryView(r);
  assert.deepEqual([T.scorecard.source, T.scorecard.unmeasured, T.scorecard.rows.length], ["read from BigQuery: the local copy's v_train_scorecard is over its budget (over its 512 MB budget, stopped)", null, 1]);
  assert.deepEqual([T.tests.source, T.coverage.source], ['read from the local SQLite copy', undefined]);
  const q = qualityView(r);
  assert.deepEqual([q.reviewers_error, q.reviewers_source], [`not measured: ${unread.why}`, `not measured: ${unread.why}`]);
  assert.equal(reviewerTrends(r).source, `not measured: ${unread.why}`);
  const speed = qualityTrends(r).filter((s) => s.source);
  assert.deepEqual([speed.map((s) => s.key), speed[0].source, rhythmView(r).source], [['lead_h', 'lines_per_h'], "read from BigQuery: the local copy's v_railgun_trains is over its budget (over its 512 MB budget, stopped)", speed[0].source]);
  assert.equal(telemetryView({ ...raw, calls: { ...calls, scorecard: ok({ journal: unread, trains: [] }) } }).scorecard.unmeasured, unread.why);
  const unmeasured = { ...r, calls: { ...calls, yield_by_train: { 9101: ok({ journal: unread, reviewers: [] }) } } };
  const real = qualityTrends(unmeasured).find((s) => s.key === 'real_per_car').points.find((p) => p.n === 9101);
  assert.equal(real.partial, "the close-out's reviews of this train were not read", 'C2 of PR #1603: unknown, never 0 close-out findings');
  const page = fs.readFileSync(path.join(OPS, 'index.html'), 'utf8');
  for (const drawn of ['const toolRead = (s) => (s.read ? ` <span class="faint small"${sourceTip(s.source)}>', '<div class="mlabel"${sourceTip(s.source)}>', 'readAt(Q.yield_from, RT.source)', 'readAt(Q.yield_from, Q.reviewers_source)', 's.unmeasured ? `<div class="faint small">not measured: ${esc(s.unmeasured)}</div>`']) assert.ok(page.includes(drawn), drawn);
});

// protects: the Factory Center's client giving up on a heavy call the server is still answering, 90 s for a cold grouped read (the grill, G3)
test("#1599 the MCP client waits per tool: the heavy ones past the server's deadline, every other its own limit", async () => {
  assert.deepEqual(Object.entries(TOOL_MS).sort(), ['railgun', 'review_yield', 'scorecard', 'train_figures'].map((t) => [t, HEAVY_CALL_MS]));
  assert.ok(HEAVY_CALL_MS > HEAVY_DEADLINE_MS);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-mcp-1599-'));
  const server = path.join(dir, 'slow-mcp.cjs');
  fs.writeFileSync(
    server,
    `#!${process.execPath}\nconst rl = require('readline').createInterface({ input: process.stdin });
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return say(m.id, { serverInfo: { name: 'slow' } });
  setTimeout(() => say(m.id, { structuredContent: { name: m.params.name } }), 300);
});`,
    { mode: 0o755 },
  );
  const client = mcpClient({ product: dir, server, timeoutMs: 100, limits: { railgun: 2_000, train_figures: 2_000 } });
  try {
    const [speed, figures, board] = await Promise.all([client.call('railgun', { train: 9 }), client.call('train_figures', { train: 9 }), client.call('board')]);
    assert.deepEqual([speed.ok, figures.ok, board.ok, board.error], [true, true, false, 'timeout after 0.1 s']);
  } finally {
    client.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
