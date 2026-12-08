import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { product } from '../../lib/product.mjs';
import { read, run } from '../static/jscpd.mjs';
import { BASELINE_DIRS, judgeTool, readBaseline } from '../static/ratchet.mjs';

const made = [];
function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function report() {
  return {
    duplicates: [
      { lines: 7, tokens: 60, firstFile: { name: 'src/a.js', start: 3 }, secondFile: { name: 'src/b.js', start: 40 } },
      { lines: 5, tokens: 52, firstFile: { name: 'src/b.js', start: 40 }, secondFile: { name: 'src/c.js', start: 9 } },
    ],
    statistics: { total: { sources: 3, lines: 300, clones: 2, duplicatedLines: 12, duplicatedTokens: 112, percentage: 4 } },
  };
}

const of = (found, rule) => found.findings.filter((f) => f.rule === rule).map((f) => [`${f.file}:${f.line}`, f.count]);

test('a whole report yields duplicated-lines, duplicated-tokens and clones per place', () => {
  const found = read(report(), { config: 'x/.jscpd.json' });
  assert.deepEqual(of(found, 'duplicated-lines'), [['src/a.js:3', 7], ['src/b.js:40', 5], ['src/c.js:9', 0]]);
  assert.deepEqual(of(found, 'duplicated-tokens'), [['src/a.js:3', 60], ['src/b.js:40', 52], ['src/c.js:9', 0]]);
  assert.deepEqual(of(found, 'clones'), [['src/a.js:3', 1], ['src/b.js:40', 1], ['src/c.js:9', 0]]);
  const sum = (rule) => found.findings.filter((f) => f.rule === rule).reduce((a, f) => a + f.count, 0);
  assert.deepEqual([sum('duplicated-lines'), sum('duplicated-tokens'), sum('clones')], [12, 112, 2]);
  assert.deepEqual(found.metrics, { percentage: 4 });
});

test('a report whose tokens disagree with its totals, or that has none, throws', () => {
  const short = report();
  short.statistics.total.duplicatedTokens = 113;
  assert.throws(() => read(short), /disagrees with itself: .*113 duplicated tokens, its list has 2, 12 and 112/);

  const none = report();
  delete none.statistics.total.duplicatedTokens;
  assert.throws(() => read(none), /no whole number of duplicatedTokens/);
  const fraction = report();
  fraction.statistics.total.duplicatedTokens = 112.5;
  assert.throws(() => read(fraction), /no whole number of duplicatedTokens/);

  const clone = report();
  delete clone.duplicates[1].tokens;
  assert.throws(() => read(clone), /no whole number of tokens for clone 2/);

  const empty = { duplicates: [], statistics: { total: { sources: 0, lines: 0, clones: 0, duplicatedLines: 0, percentage: 0 } } };
  assert.throws(() => read(empty, { config: 'x/.jscpd.json' }), /jscpd scanned no file: check the scope in x\/\.jscpd\.json/, 'an empty scan is named as one, tokens or not');
});

function writeResult(reportDir, tool, counts) {
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  const rules = Object.fromEntries(Object.entries(counts).map(([rule, count]) => [rule, { count, severity: null, places: [`src/${rule}.js:1`] }]));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ tool, mode: 'enforce', status: 'ok', reason: null, version: '1', seconds: 1, total, rules, metrics: {} }));
}

test('each jscpd baseline holds one of lines and tokens, and counts the other at any count', () => {
  const shapes = [{ tool: 'jscpd', held: 'duplicated-lines', counted: 'duplicated-tokens' }];
  for (const { tool, held, counted } of shapes) {
    const baseline = readBaseline(BASELINE_DIRS, tool);
    assert.ok(Object.hasOwn(baseline.reportOnly, counted), `${tool} does not name ${counted} under reportOnly`);
    const allowed = baseline.rules[held];
    assert.ok(allowed > 0, `${tool} holds no ${held}`);

    const reportDir = scratch('jscpd-tokens-');
    writeResult(reportDir, tool, { [held]: allowed, [counted]: 1_000_000, clones: 999 });
    const t = judgeTool(tool, { reportDir, baselineDir: BASELINE_DIRS });
    assert.equal(t.failed, false, `${tool} fails on its ${counted}: ${t.reason ?? ''}`);
    const row = t.rules.find((r) => r.rule === counted);
    assert.deepEqual([row.count, row.baseline], [1_000_000, null], 'counted and not held');

    const more = scratch('jscpd-tokens-');
    writeResult(more, tool, { [held]: allowed + 1, [counted]: 0 });
    assert.equal(judgeTool(tool, { reportDir: more, baselineDir: BASELINE_DIRS }).failed, true, `${tool}: one more of ${held} still fails`);
  }

  const dir = scratch('jscpd-unnamed-');
  fs.writeFileSync(path.join(dir, 'standin.json'), `${JSON.stringify({ tool: 'standin', mode: 'enforce', rules: { 'duplicated-lines': 10 }, reportOnly: {} }, null, 2)}\n`);
  const reportDir = scratch('jscpd-tokens-');
  writeResult(reportDir, 'standin', { 'duplicated-lines': 10, 'duplicated-tokens': 1 });
  const unnamed = judgeTool('standin', { reportDir, baselineDir: dir });
  assert.equal(unnamed.failed, true, 'an unnamed rule is held at 0');
  assert.deepEqual(unnamed.increases.map((r) => r.rule), ['duplicated-tokens']);
});

// protects: jscpd started through a package manager the image lacks (pnpm on an npm product's), or one a lockfile must name
test("#1936 jscpd starts the app's own binary, with no lockfile and no package manager asked", async () => {
  const dir = scratch('jscpd-bin-');
  const app = path.join(dir, product().appDir);
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, '.jscpd.json'), JSON.stringify({ path: ['src'] }));
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push(cmd);
    const out = args[args.indexOf('--output') + 1];
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'jscpd-report.json'), JSON.stringify({ duplicates: [], statistics: { total: { sources: 1, lines: 10, clones: 0, duplicatedLines: 0, duplicatedTokens: 0, percentage: 0 } } }));
    return { code: 0, signal: null };
  };
  const ctx = { root: dir, tmp: scratch('jscpd-tmp-'), exec, rel: (f) => path.relative(dir, f), npmVersion: () => '5.3.3', appBin: (name) => path.join(app, 'node_modules', '.bin', name) };
  const got = await run(ctx, { copy: null });
  assert.deepEqual(calls, [path.join(app, 'node_modules', '.bin', 'jscpd')]);
  assert.equal(got.version, '5.3.3');
});
