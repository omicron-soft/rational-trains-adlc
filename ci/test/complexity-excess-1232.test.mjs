import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { excessFindings, run } from '../static/eslint.mjs';
import { tally } from '../static/run.mjs';
import { logLines, raisesOf, readBaseline, releaseLowering, update, verdict } from '../static/ratchet.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { staticRows } from '../../quality/testRuns.mjs';

const CYC = 'complexity';
const COG = 'sonarjs/cognitive-complexity';
const [CYC_X, COG_X] = [`${CYC}:excess`, `${COG}:excess`];
const cyc = (value, max = 20) => ({ ruleId: CYC, line: value, message: `Function 'f${value}' has a complexity of ${value}. Maximum allowed is ${max}.` });
const cog = (value, max = 15) => ({ ruleId: COG, line: value, message: `Refactor this function to reduce its Cognitive Complexity from ${value} to the ${max} allowed.` });
const BOTH = [{ rule: CYC, severity: 'warning' }, { rule: COG, severity: 'warning' }];
const COG_ONLY = [{ rule: COG, severity: 'warning' }];

const made = [];
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function writeResult(reportDir, messages, rules) {
  const counted = messages.map((m) => ({ rule: m.ruleId, severity: 'warning', file: 'src/a.js', line: m.line }));
  const { findings, reason } = excessFindings([{ filePath: 'src/a.js', messages }], rules);
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  const shaped = tally([...counted, ...rules.map((r) => ({ ...r, count: 0 })), ...findings], { root: '/' });
  fs.writeFileSync(path.join(reportDir, 'static', 'eslint.json'), JSON.stringify({ tool: 'eslint', status: 'ok', version: '10', seconds: 1, ...shaped, metrics: {}, reason: reason ?? null }));
}

function fixture(rules, messages, ruleSet = BOTH, reportOnly = {}) {
  const dir = scratch('rt-1232-');
  const baselineDir = path.join(dir, 'baseline');
  const reportDir = path.join(dir, 'report');
  fs.mkdirSync(baselineDir);
  fs.writeFileSync(path.join(baselineDir, 'eslint.json'), `${JSON.stringify({ tool: 'eslint', mode: 'enforce', rules, reportOnly })}\n`);
  writeResult(reportDir, messages, ruleSet);
  const options = { reportDir, baselineDir: [baselineDir] };
  return {
    measure: (next, set = ruleSet) => writeResult(reportDir, next, set),
    judge: (release = false) => verdict({ ...options, release }),
    update: (more = {}) => update({ ...options, ...more }),
    lowerAtRelease: () => releaseLowering(options),
    held: () => JSON.parse(fs.readFileSync(path.join(baselineDir, 'eslint.json'), 'utf8')).rules,
    read: () => readBaseline([baselineDir], 'eslint'),
  };
}
const eslintOf = (v) => v.tools.find((t) => t.tool === 'eslint');
const rowOf = (v, rule) => eslintOf(v).rules.find((r) => r.rule === rule);

// protects: the excess is (value - threshold) per function, each message's own threshold, from the lint's messages alone
test('#1232 the excess sums each function above its own threshold, and a rule with none is 0', () => {
  const { rules } = tally(excessFindings([{ filePath: 'src/a.js', messages: [cyc(25), cyc(21), cyc(30, 10), { ruleId: 'no-unused-vars', message: 'x' }] }], BOTH).findings);
  assert.equal(rules[CYC_X].count, 26);
  assert.deepEqual(rules[CYC_X].places, ['src/a.js:21', 'src/a.js:25', 'src/a.js:30']);
  assert.equal(rules[COG_X].count, 0);
});

// protects: cognitive excess never waits on the cyclomatic rule, which a product may turn off
test('#1232 cognitive only: its excess is measured and held with no cyclomatic rule on', () => {
  const { findings } = excessFindings([{ filePath: 'src/a.js', messages: [cog(16)] }], COG_ONLY);
  assert.deepEqual([...new Set(findings.map((f) => f.rule))], [COG_X]);
  const f = fixture({ [COG]: 1, [COG_X]: 1 }, [cog(16)], COG_ONLY);
  assert.equal(f.judge().verdict, 'PASSED');
  f.measure([cog(20)]);
  assert.deepEqual([f.judge().verdict, rowOf(f.judge(), COG).change, rowOf(f.judge(), COG_X).change], ['FAILED', 'same', 'increase']);
});

// protects: a message with no value is unavailable, never a 0 that would pass, initialize or lower the baseline
test('#1232 an unreadable excess fails where it is held, and is never written', () => {
  const secret = 'Function has a complexity of many';
  const read = excessFindings([{ filePath: 'src/a.js', messages: [{ ruleId: CYC, message: secret }, cog(17)] }], BOTH);
  assert.deepEqual(read.findings.map((f) => f.rule), [COG_X, COG_X]);
  assert.ok(read.reason.includes(CYC_X) && !read.reason.includes(secret));

  const held = fixture({ [CYC]: 1, [CYC_X]: 5 }, [{ ruleId: CYC, message: secret }]);
  const v = held.judge();
  assert.deepEqual([v.verdict, rowOf(v, CYC_X).change, rowOf(v, CYC_X).count], ['FAILED', 'unavailable', null]);
  assert.match(logLines(v).join('\n'), /!! eslint · complexity:excess: not measured in this run, and the baseline holds 5/);
  assert.equal(held.update().ok, true);
  assert.equal(held.held()[CYC_X], 5);

  const unnamed = fixture({ [CYC]: 1 }, [{ ruleId: CYC, message: secret }]);
  assert.equal(unnamed.judge().verdict, 'PASSED');
  unnamed.update();
  assert.equal(CYC_X in unnamed.held(), false);
});

// protects: [1810-2b3299] a held excess this run did not measure failing the tool, stored as a rule row with failed: false
test('[1810-2b3299] the stored row of a held excess left unmeasured says failed, as its tool does', () => {
  const held = fixture({ [CYC]: 1, [CYC_X]: 5 }, [{ ruleId: CYC, message: 'Function has a complexity of many' }]);
  const rows = staticRows(held.judge(), { runId: '2026-11-30T00-00-00Z_x' });
  const ruleOf = (rule) => rows.find((r) => r.kind === 'rule' && r.rule === rule);
  assert.deepEqual([ruleOf(CYC_X).change, ruleOf(CYC_X).failed, ruleOf(CYC).failed, rows.find((r) => r.kind === 'tool').failed], ['unavailable', true, false, true]);
});

// protects: a function already above the threshold that grows is held, though the count does not move
test('#1232 growth above the threshold is refused; a function lowered below it lowers the excess, to an explicit 0', () => {
  const f = fixture({ [CYC]: 1, [CYC_X]: 5 }, [cyc(25)]);
  assert.equal(f.judge().verdict, 'PASSED');
  f.measure([cyc(30)]);
  const grown = f.judge();
  assert.deepEqual([grown.verdict, eslintOf(grown).increases.map((r) => [r.rule, r.baseline, r.count])], ['FAILED', [[CYC_X, 5, 10]]]);
  assert.match(logLines(grown).join('\n'), /!! eslint · complexity:excess: 10 above the threshold in all, the baseline allows 5 \(\+5\)/);
  assert.equal(f.update().ok, false);
  assert.equal(f.held()[CYC_X], 5);

  f.measure([cyc(22)]);
  assert.deepEqual([f.judge().verdict, f.judge(true).verdict], ['PASSED', 'FAILED']);
  f.update();
  assert.equal(f.held()[CYC_X], 2);

  f.measure([]);
  f.update();
  assert.deepEqual(f.held(), { [COG_X]: 0, [CYC_X]: 0 });
  assert.deepEqual(f.lowerAtRelease().lowered, []);
  assert.deepEqual(f.held(), { [COG_X]: 0, [CYC_X]: 0 });
  f.measure([cyc(21)]);
  assert.deepEqual(eslintOf(f.judge()).increases.map((r) => r.rule), [CYC, CYC_X]);
});

// protects: a deployment whose baseline does not name the excess is not made red by it, and --update writes it
test('#1232 a baseline without the excess reports it; --update writes it, at 0 too, and a release does not', () => {
  const f = fixture({ [CYC]: 1 }, [cyc(25)]);
  const v = f.judge();
  assert.deepEqual([v.verdict, rowOf(v, CYC_X).change, rowOf(v, CYC_X).held, eslintOf(v).total], ['PASSED', 'unnamed', false, 1]);
  assert.match(logLines(v).join('\n'), /== eslint · complexity:excess 5, sonarjs\/cognitive-complexity:excess 0: not in the baseline yet, reported, not held; node \S*ci\/static\/ratchet\.mjs --update eslint writes it/);
  assert.deepEqual(f.lowerAtRelease().lowered, []);
  assert.equal(CYC_X in f.held(), false);
  const done = f.update();
  assert.equal(done.ok, true);
  assert.deepEqual(f.held(), { [CYC]: 1, [COG_X]: 0, [CYC_X]: 5 });

  const zero = fixture({}, []);
  zero.update();
  assert.deepEqual(zero.held(), { [COG_X]: 0, [CYC_X]: 0 });
});

// protects: C13, --update leaves a report-only excess under reportOnly alone, never also under rules
test('#1313 --update on a baseline that reports an excess only writes a baseline that reads', () => {
  const f = fixture({ [CYC]: 1, [COG_X]: 0 }, [cyc(25)], BOTH, { [CYC_X]: 'measured, not held yet' });
  assert.deepEqual([rowOf(f.judge(), CYC_X).change, rowOf(f.judge(), CYC_X).count], ['reported', 5]);
  assert.equal(f.update().ok, true);
  assert.deepEqual([f.held(), { ...f.read().reportOnly }], [{ [CYC]: 1, [COG_X]: 0 }, { [CYC_X]: 'measured, not held yet' }]);
  assert.equal(eslintOf(f.judge()).state, 'ok');
});

// protects: writing the excess first is no raise; growing it or dropping it once held needs the CEO's approval
test('#1232 raise detection: first write and lowering pass, growth and removal are raises', () => {
  const repo = scratch('rt-1232-raise-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init', '-q', '-b', 'main']);
  const file = path.join(repo, 'b', 'eslint.json');
  const write = (rules) => fs.writeFileSync(file, `${JSON.stringify({ tool: 'eslint', mode: 'enforce', rules })}\n`);
  fs.mkdirSync(path.dirname(file));
  const raises = (before, after) => {
    write(before);
    git(['add', '-A']);
    git(['commit', '-q', '--allow-empty', '-m', 'base']);
    const mergeBase = git(['rev-parse', 'HEAD']).trim();
    write(after);
    return raisesOf({ mergeBase, git, files: ['b/eslint.json'], root: repo, baselineDirs: [path.join(repo, 'b')], copy: null }).map((r) => [r.rule, r.before, r.after, r.unheld ?? null, r.approved]);
  };
  assert.deepEqual(raises({ [CYC]: 1 }, { [CYC]: 1, [CYC_X]: 5 }), []);
  assert.deepEqual(raises({ [CYC]: 1 }, { [CYC]: 1, [CYC_X]: 0 }), []);
  assert.deepEqual(raises({ [CYC_X]: 5 }, { [CYC_X]: 0 }), []);
  assert.deepEqual(raises({ [CYC_X]: 0 }, { [CYC_X]: 3 }), [[CYC_X, 0, 3, null, false]]);
  assert.deepEqual(raises({ [CYC_X]: 3 }, {}), [[CYC_X, 3, null, 'removed', false]]);
});

const ownRoot = systemPrefix() === '' ? false : 'only where the system is the repository';

// protects: the distribution pass failing or running out of time drops its figures, never the excess
test('#1232 the adapter reports the excess when the optional pass fails or times out', { skip: ownRoot }, async () => {
  const root = productRoot();
  const tmp = scratch('rt-1232-run-');
  const results = [{ filePath: path.join(root, 'lib/product.mjs'), messages: [cyc(25), cog(18)], suppressedMessages: [] }];
  const ctx = {
    root,
    tmp,
    rel: (file) => path.relative(root, file),
    appBin: () => 'eslint',
    npmVersion: () => '0',
    exec: async (_cmd, args) => {
      fs.writeFileSync(args[args.indexOf('--output-file') + 1], JSON.stringify(results));
      return { code: 0, signal: null };
    },
  };
  const was = process.env.RT_STATIC_LIMIT_MS;
  process.env.RT_STATIC_LIMIT_MS = '1000';
  try {
    for (const pass of [() => Promise.reject(new Error('broke')), () => new Promise(() => {})]) {
      const out = await run(ctx, pass);
      const { rules } = tally(out.findings, { root });
      assert.deepEqual([rules[CYC_X].count, rules[COG_X].count, 'complexity-max' in out.metrics], [5, 3, false]);
    }
  } finally {
    if (was === undefined) delete process.env.RT_STATIC_LIMIT_MS;
    else process.env.RT_STATIC_LIMIT_MS = was;
  }
});
