import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { healthLines, toolLines } from '../../hooks/train-pane.mjs';
import { allViews, lineView } from '../../train/ops/core/model.mjs';
import { failPending, HEAVY, refreshHeavy, refreshQuick } from '../../train/ops/core/refresh.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));
const PAGE = path.join(here, '../../train/ops/index.html');

// protects: a freshly started Factory Center drawing every tool not answered yet as failed, red, with no loading state
test('#1407 a record with no heavy answer yet: every kept tool pending, none failed, each view loading', async () => {
  const quickOnly = async (name) => raw.calls[name] ?? { ok: true, data: {}, ms: 1 };
  const first = await refreshQuick(quickOnly, null);
  const v = allViews(first);
  const kept = [...HEAVY, 'scorecard', 'compute_costs', 'tests_trend', 'coverage', 'flaky_files', 'slowest_files', 'static_analysers', 'health', 'notifications'];
  assert.deepEqual([v.line.meta.failed, [...v.line.meta.pending].sort()], [[], [...kept].sort()]);
  assert.deepEqual(v.line.meta.tools.filter((t) => t.state === 'ok').map((t) => t.tool), ['status', 'waiting', 'manual_tail', 'depot', 'telemetry']);
  assert.deepEqual([v.health.pending, v.inbox.pending, v.quality.pending, v.quality.reviewers_pending, v.quality.reviewers_error], [true, true, true, true, null]);
  assert.deepEqual([v.quality_tools.scorecard.pending, v.quality_tools.scorecard.error, v.quality_tools.analysers.pending], [true, null, true]);
  const again = await refreshQuick(quickOnly, first);
  assert.deepEqual([again.calls.board.pending, again.calls.board.kept_from, lineView(again).meta.heavy_from], [true, undefined, null], 'a quick read while the journal is read keeps it pending, with no moment');
  const views = allViews(again);
  const pane = [...healthLines(views.health), ...toolLines(views.line.meta, null)].map((r) => r.text);
  assert.ok(pane.includes('Health: loading, read with the journal now.') && pane.some((t) => t?.startsWith('Loading: board')) && !pane.some((t) => t?.startsWith('Not read')), pane.join('\n'));
  const counts = [];
  await refreshHeavy(quickOnly, again, { progress: (c) => counts.push(`${c.done}/${c.total}`) });
  assert.deepEqual([counts[0], counts.at(-1), counts.length], ['0/12', '12/12', 13], "the header's tools, counted as each answers");
  failPending(again, 'the journal read failed: down');
  assert.deepEqual([lineView(again).meta.pending, lineView(again).meta.failed.find((f) => f.tool === 'board')?.error], [[], 'the journal read failed: down']);
});

// protects: a ready train held by one unticked box reading `go —` exactly like a draft with none ticked
test("#1407 a train's go on its card: the count, the unticked box by name, a held ready train", () => {
  const r = structuredClone(raw);
  const trains = r.calls.status.data.status.trains;
  const ready = trains.find((t) => t.state === 'ready');
  Object.assign(ready, { go: 'xxxxx-', go_boxes: ['Lanes: 3', 'Plan', 'Authority', 'Gate', 'Sweep', 'Weekly'].map((name) => ({ name, ticked: name !== 'Gate' })) });
  trains.push({ ...structuredClone(ready), train: 9105, version: '0.9.105', state: 'draft', go: '------', go_boxes: null }, { ...structuredClone(ready), train: 9106, version: '0.9.106', go: 'xxxxxx', go_boxes: null });
  const by = Object.fromEntries(lineView(r).next.map((t) => [t.n, [t.go_all, `${t.go_ticked}/${t.go_of}`, t.go_open.join(', '), t.held]]));
  assert.deepEqual(by[ready.train], [false, '4/5', 'Gate', true]);
  assert.deepEqual(by[9105], [false, '0/6', 'box 1, box 2, box 3, box 4, box 5, box 6', false]);
  assert.deepEqual(by[9106], [true, '6/6', '', false]);
  const page = fs.readFileSync(PAGE, 'utf8');
  assert.match(page, /go \$\{t\.go_ticked\}\/\$\{t\.go_of\}/);
  assert.match(page, /t\.held \? .*>held<\/span>/);
});
