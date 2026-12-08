import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BASELINE_DIRS, formatBaseline, isCopy, keptDirs, oneLine, verdict } from '../static/ratchet.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function product({ eslint = 5, maxLines = 0, results = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r102-'));
  made.push(root);
  const own = path.join(root, '.rational/baseline');
  const system = path.join(root, 'rational-trains/ci/static/system-baseline');
  const reportDir = path.join(root, 'report');
  for (const dir of [own, system, path.join(reportDir, 'static')]) fs.mkdirSync(dir, { recursive: true });
  const baseline = (dir, tool, rules) => fs.writeFileSync(path.join(dir, `${tool}.json`), formatBaseline({ tool, mode: 'enforce', note: null, rules, reportOnly: {} }));
  const result = (tool, rules) => fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ status: 'ok', rules }));
  baseline(own, 'eslint', { complexity: 5 });
  baseline(system, 'rt-max-lines', { 'max-lines': 1 });
  result('eslint', { complexity: { count: eslint } });
  if (results) result('rt-max-lines', { 'max-lines': { count: maxLines } });
  const dirs = [own, system];
  const judge = (copy) => verdict({ reportDir, baselineDir: dirs, release: true, kept: keptDirs(dirs, { copy, systemBaselineDir: system }), noBaselines: false });
  return { judge, system, tool: (v, name) => v.tools.find((t) => t.tool === name) };
}

// protects: a copy's release, which writes nothing to system-baseline/, is not failed for the slack it cannot take there
test("a copy's release passes a rule below its system baseline, and still fails an increase there", () => {
  const p = product({ maxLines: 0 });
  const v = p.judge(true);
  assert.equal(v.verdict, 'PASSED');
  assert.deepEqual(p.tool(v, 'rt-max-lines').lowerable, []);
  assert.equal(p.tool(v, 'rt-max-lines').rules[0].change, 'decrease');
  assert.ok(!oneLine(v).includes('below the baseline at a release'));
  const up = product({ maxLines: 2 }).judge(true);
  assert.equal(up.verdict, 'FAILED');
  assert.equal(up.counts.increases, 1);
});

test("a copy's release still fails its own folder's slack, a missing system result and an unreadable system baseline", () => {
  const own = product({ eslint: 3 });
  const v = own.judge(true);
  assert.equal(v.verdict, 'FAILED');
  assert.deepEqual(v.tools.flatMap((t) => t.lowerable.map((r) => `${t.tool} ${r.rule}`)), ['eslint complexity']);
  const gone = product({ results: false });
  const g = gone.judge(true);
  assert.equal(g.verdict, 'FAILED');
  assert.equal(gone.tool(g, 'rt-max-lines').state, 'did not run');
  const bad = product();
  fs.writeFileSync(path.join(bad.system, 'rt-max-lines.json'), '{');
  assert.equal(bad.tool(bad.judge(true), 'rt-max-lines').state, 'invalid');
  assert.equal(bad.judge(true).verdict, 'FAILED');
});

test('the system at the root, or a product without a copy, fails a release on the system baseline as before', () => {
  assert.equal(isCopy(), false);
  assert.deepEqual(keptDirs(BASELINE_DIRS), []);
  const p = product({ maxLines: 0 });
  const v = p.judge(false);
  assert.equal(v.verdict, 'FAILED');
  assert.deepEqual(p.tool(v, 'rt-max-lines').lowerable.map((r) => r.rule), ['max-lines']);
  assert.ok(oneLine(v).includes('1 rule below the baseline at a release'));
});
