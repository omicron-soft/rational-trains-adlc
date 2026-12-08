// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DESCRIPTION_MAX, MAX_DESCRIPTIONS, runStage, tally } from '../static/run.mjs';
import { verdict, withoutPlaces } from '../static/ratchet.mjs';
import { renderReport, summarise } from '../report.mjs';
import { staticRows } from '../../quality/testRuns.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const STANDIN = path.join(here, 'fixtures/static-standin.mjs');
const RUN = '2026-11-09T10-00-00Z_feat-751-x_abc1234_0a1b2c';
const LONG = `${'x'.repeat(DESCRIPTION_MAX)}tail`;
const FINDINGS = [
  { rule: 'survived', severity: 'warning', file: 'lib/maintainability.ts', line: 31, description: '+ -> -' },
  { rule: 'survived', severity: 'warning', file: 'lib/a.mjs', line: 7, description: `<b>${LONG}</b>` },
  { rule: 'survived', severity: 'warning', file: 'lib/b.mjs', line: 2 },
  { rule: 'drifted', drift: true, note: 'left-pad@1.0.0 GHSA-1234', file: 'package.json', description: 'a new advisory' },
];

const made = [];
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

async function staged(mode) {
  const dir = scratch('rt-751-');
  const staticDir = path.join(dir, 'static');
  const baselineDir = path.join(staticDir, 'baseline');
  const reportDir = path.join(dir, 'report');
  fs.mkdirSync(baselineDir, { recursive: true });
  fs.mkdirSync(reportDir);
  fs.copyFileSync(STANDIN, path.join(staticDir, 'mutant.mjs'));
  fs.writeFileSync(path.join(staticDir, 'mutant.behaviour.json'), JSON.stringify({ version: '1.0.0', findings: FINDINGS }));
  fs.writeFileSync(path.join(baselineDir, 'mutant.json'), JSON.stringify({ tool: 'mutant', mode, rules: { survived: 1, drifted: 1 } }));
  await runStage({ root: dir, staticDir, baselineDir, reportDir, log: () => {} });
  const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [] };
  fs.writeFileSync(path.join(reportDir, 'vitest.json'), JSON.stringify(vitest));
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(reportDir, `${name}.txt`), '');
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '1', RUN_BRANCH: 'feat/x', RUN_COMMIT: 'abc1234', RUN_DIR: RUN };
  return { summary: summarise(reportDir, env, { baselineDir, changed: { files: ['lib/a.mjs'] } }), v: verdict({ reportDir, baselineDir }), reportDir };
}

for (const mode of ['report', 'enforce']) {
  test(`a finding's file, line and description read together in the rendered report, in ${mode} mode`, async () => {
    // protects: a per-place description reaching the page a person reads (#751)
    const { summary } = await staged(mode);
    const html = renderReport(summary);
    assert.match(html, /lib\/maintainability\.ts:31: \+ -&gt; -/);
    assert.match(html, new RegExp(`lib/a\\.mjs:7: &lt;b&gt;x{${DESCRIPTION_MAX - ' [cut]'.length - 3}} \\[cut\\]`));
    assert.doesNotMatch(html, /xtail|<b>x/);
    if (mode === 'enforce') assert.match(html, /Above the baseline[\s\S]*<code>mutant · survived<\/code>[\s\S]*lib\/maintainability\.ts:31: \+ -&gt; -/);
  });
}

test('drift notes read as before, and the journal keeps counts only', async () => {
  // protects: descriptions kept apart from drift's notes and out of static_findings (#751)
  const { v, summary } = await staged('enforce');
  const rules = Object.fromEntries(v.tools[0].rules.map((r) => [r.rule, r]));
  assert.deepEqual(rules.drifted.notes, ['left-pad@1.0.0 GHSA-1234']);
  assert.deepEqual(rules.drifted.descriptions, [{ place: 'package.json', text: 'a new advisory' }]);
  const stored = withoutPlaces(summary.staticAnalysis);
  assert.doesNotMatch(JSON.stringify(stored), /description|maintainability/);
  const rows = staticRows(stored, { runId: RUN, commit: 'abc1234', branch: 'feat/x' }, { recordedAt: '2026-11-09T10:00:00.000Z' });
  assert.ok(rows.length > 0);
  assert.doesNotMatch(JSON.stringify(rows), /description|\+ -> -/);
});

test("descriptions past the tool's cap are left out and said", () => {
  // protects: a bounded result, with the cut said, never quiet (#751)
  const many = Array.from({ length: MAX_DESCRIPTIONS + 3 }, (_, i) => ({ rule: i % 2 ? 'b' : 'a', file: `f${String(i).padStart(4, '0')}.js`, line: 1, description: ` d\n${i}\t` }));
  const { rules } = tally(many, { root: '/' });
  assert.equal(rules.a.descriptions.length + rules.b.descriptions.length, MAX_DESCRIPTIONS);
  assert.equal(rules.b.descriptionsCut, 3);
  assert.equal(rules.a.descriptions[0].text, 'd 0');
  assert.equal(tally([{ rule: 'r', description: 'no place' }]).rules.r.descriptions[0].place, null);
});
