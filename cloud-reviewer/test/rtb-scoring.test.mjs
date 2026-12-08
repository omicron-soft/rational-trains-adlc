import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { evaluate, HARNESS, verdictOf } from '../../quality/bench/evaluate.mjs';
import { NONE, readReport } from '../../quality/bench/report.mjs';
import { LEADERBOARD, taskEntry } from '../../quality/bench/rtb-set.mjs';
import { append, query } from '../../quality/journal.mjs';

process.env.RT_GCP_PROJECT = 'none';
const token = 'sqlite';

const PYTHON = `const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(cfg.log, JSON.stringify(args) + '\\n');
if (args[0] === '-c') { process.stdout.write(JSON.stringify({ url: 'https://github.com/SWE-rebench/SWE-bench-fork', vcs_info: { vcs: 'git', commit_id: cfg.commit } })); process.exit(0); }
const opt = (k) => args[args.indexOf(k) + 1];
const dataset = JSON.parse(fs.readFileSync(opt('--dataset_name'), 'utf8'));
fs.writeFileSync(cfg.dataset, JSON.stringify(dataset));
const preds = fs.readFileSync(opt('--predictions_path'), 'utf8').trim().split('\\n').map((l) => JSON.parse(l));
if (preds.some((p) => !dataset.some((d) => d.instance_id === p.instance_id))) { process.stderr.write('ValueError: Some prediction IDs not found in dataset!'); process.exit(1); }
for (const p of preds) {
  const o = cfg.outcomes[p.instance_id];
  if (!o) continue;
  const dir = path.join('logs', 'run_evaluation', opt('--run_id'), p.model_name_or_path, p.instance_id);
  fs.mkdirSync(dir, { recursive: true });
  const resolved = o.FAIL_TO_PASS.failure.length === 0 && o.PASS_TO_PASS.failure.length === 0;
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ [p.instance_id]: { patch_successfully_applied: true, resolved, tests_status: o } }));
}
process.exit(cfg.exit);
`;

const pass = (...s) => ({ success: s, failure: [] });
const OUTCOMES = {
  'org__calc-1': { FAIL_TO_PASS: pass('f2p'), PASS_TO_PASS: pass('p1', 'p2') },
  'org__calc-2': { FAIL_TO_PASS: pass('f2p'), PASS_TO_PASS: { success: ['p1'], failure: ['p2'] } },
};

function bench(t, { commit = HARNESS.commit, drift = [], exit = 0, cut = 5, selected = 5 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtb-scoring-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rows = [1, 2, 3, 4, 5].map((i) => ({
    instance_id: `org__calc-${i}`, repo: 'org/calc', base_commit: 'abc', created_at: '2026-04-20 10:00:00', docker_image: `swerebench/sweb.eval.x86_64.org_1776_calc-${i}:latest`,
    problem_statement: 'add() subtracts', test_patch: '+++ b/tests/test_calc.py\n', FAIL_TO_PASS: '["tests/test_calc.py::f2p"]', PASS_TO_PASS: ['tests/test_calc.py::p1'], install_config: { test_cmd: 'pytest -rA' },
  }));
  const manifestText = JSON.stringify({ set: 'RTB-1', source: { dataset: LEADERBOARD, revision: 'rev1', splits: ['2026_04'] }, window: { from: '2026-03-01', to: '2026-05-31' }, tasks: rows.map((r, i) => taskEntry(r, `sha256:digest${i + 1}`)) });
  const manifestPath = path.join(dir, 'stand-in-set.json');
  fs.writeFileSync(manifestPath, manifestText);
  const served = rows.map((r) => (drift.includes(r.instance_id) ? { ...r, PASS_TO_PASS: ['tests/test_calc.py::other'] } : r));
  const get = async (url) => (new URL(url).hostname === 'huggingface.co' ? { sha: 'rev1' } : new URL(url).pathname === '/splits' ? { splits: [{ split: '2026_04' }] } : { num_rows_total: served.length, rows: served.map((row) => ({ row })) });
  const out = path.join(dir, 'out');
  fs.mkdirSync(out);
  const runId = 'rtb-1-a-r1-20261109T120000Z';
  const model = 'rt-arm-a__claude-opus-5-5__high';
  const task = (i, status, reason = null) => ({ instance_id: `org__calc-${i}`, status, reason, cost_usd: i === 5 ? null : 0.5, tokens: 100, seconds: 30 });
  const run = {
    schema: 'rtb-run/1', arm: 'A', set: 'RTB-1', set_sha256: crypto.createHash('sha256').update(manifestText).digest('hex'), model: 'claude-opus-5-5', effort: 'high', config: {},
    versions: { rt_version: '0.7.19', methodology_version: 'm-1' }, tasks: rows.slice(0, selected).map((r) => r.instance_id),
    repetitions: [{ repetition: 1, run_id: runId, predictions: 'A.r1.predictions.jsonl', tasks: [task(1, 'predicted'), task(2, 'predicted'), task(3, 'predicted'), task(4, 'abstained', 'the agent left the working tree unchanged'), task(5, 'failed', 'no image')].slice(0, cut) }],
  };
  fs.writeFileSync(path.join(out, 'run.json'), JSON.stringify(run));
  const predictions = path.join(out, 'A.r1.predictions.jsonl');
  fs.writeFileSync(predictions, [1, 2, 3].map((i) => JSON.stringify({ instance_id: `org__calc-${i}`, model_name_or_path: model, model_patch: 'diff' })).join('\n'));
  const log = path.join(dir, 'python.log');
  const dataset = path.join(dir, 'dataset.seen.json');
  const python = path.join(dir, 'python3');
  fs.writeFileSync(python, `#!${process.execPath}\nconst cfg = ${JSON.stringify({ log, dataset, commit, outcomes: OUTCOMES, exit })};\n${PYTHON}`, { mode: 0o755 });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { options: { manifestPath, predictions, runId, python, get, now: () => new Date('2026-11-09T13:00:00.000Z') }, runId, out, calls, seen: () => JSON.parse(fs.readFileSync(dataset, 'utf8')) };
}

const pick = (rows) => rows.map((r) => [r.task, r.status, r.resolved, r.regressions, r.not_evaluated]);

// protects: a regression counted resolved, an abstention or harness error read as a failure, or v_benchmark's run figures drifting from the rows
test('#791 a stand-in harness scores a repetition: the verdicts, the regressions and the not evaluated, written and read back', async (t) => {
  const b = bench(t);
  const rows = await evaluate(b.options);
  assert.deepEqual(pick(rows), [
    ['org__calc-1', 'predicted', true, 0, null],
    ['org__calc-2', 'predicted', false, 1, null],
    ['org__calc-3', 'predicted', null, null, 'the harness wrote no report (exit 0; its log: eval/rtb-1-a-r1-20261109T120000Z/harness.log)'],
    ['org__calc-4', 'abstained', null, null, 'no patch (abstained)'],
    ['org__calc-5', 'failed', null, null, 'no patch (failed)'],
  ]);
  assert.deepEqual([rows[3].reason, rows[0].methodology_version, rows[0].repetition, rows[0].source], ['the agent left the working tree unchanged', 'm-1', 1, 'evaluate']);
  const [pin, harness] = b.calls();
  assert.equal(pin[0], '-c');
  assert.deepEqual(harness.slice(0, 2), ['-m', HARNESS.module]);
  assert.deepEqual(harness.slice(harness.indexOf('--instance_ids') + 1, harness.indexOf('--run_id')), ['org__calc-1', 'org__calc-2', 'org__calc-3']);
  assert.equal(harness[harness.indexOf('--run_id') + 1], b.runId);
  assert.deepEqual(b.seen().map((d) => d.image_name), [1, 2, 3].map((i) => `swerebench/sweb.eval.x86_64.org_1776_calc-${i}@sha256:digest${i}`), 'the harness pulls the frozen digests');
  const raw = await query(`SELECT task, rt_version FROM \`{{project}}.{{dataset}}.benchmark_runs\` WHERE run_id = '${b.runId}' ORDER BY task`, { token });
  assert.deepEqual(raw.map((r) => [r.task, r.rt_version]), [1, 2, 3, 4, 5].map((i) => [`org__calc-${i}`, '0.7.19']), "every task stamped with the run's version");
  const [view] = await query(`SELECT * FROM \`{{project}}.{{dataset}}.v_benchmark\` WHERE run_id = '${b.runId}'`, { token });
  assert.deepEqual(
    [view.tasks, view.evaluated, view.resolved, view.not_evaluated, view.abstained, view.failed, view.regressions, Number(view.resolved_rate)],
    ['5', '2', '1', '3', '1', '1', '1', 0.2],
  );
  assert.equal(view.cost_usd, null, "one task's unknown cost makes the run's unknown");
});

// protects: a harness whose report says resolved beside a broken PASS_TO_PASS test, or says nothing, counted as resolved
test('#791 the verdict: all FAIL_TO_PASS passing with one PASS_TO_PASS failing is never resolved', () => {
  const brokenP2P = { FAIL_TO_PASS: pass('f2p'), PASS_TO_PASS: { success: [], failure: ['p2'] } };
  assert.deepEqual(verdictOf({ resolved: true, tests_status: brokenP2P }), { resolved: false, regressions: 1, not_evaluated: null });
  assert.deepEqual(verdictOf({ resolved: false, patch_successfully_applied: false }), { resolved: false, regressions: null, not_evaluated: null });
  assert.equal(verdictOf({}).resolved, null);
});

// protects: scores from an unpinned harness or a cut-short repetition, or a drifted task sent to the harness, written to the journal
test('#791 an unpinned harness or an unfinished repetition writes nothing; a drifted task is not evaluated and never reaches the harness', async (t) => {
  const written = [];
  const write = async (table, rows) => written.push(...rows);
  await assert.rejects(evaluate({ ...bench(t, { commit: 'f'.repeat(40) }).options, write }), /installed from ffffffffffff.*pip install "git\+https:\/\/github.com\/SWE-rebench\/SWE-bench-fork@e4907b7a/);
  await assert.rejects(evaluate({ ...bench(t, { cut: 3 }).options, write }), /is unfinished: 3 task records for the 5 run\.json selected \(2 missing, org__calc-4 first\)/);
  assert.equal(written.length, 0);
  const b = bench(t, { drift: ['org__calc-1'], exit: 1 });
  const rows = await evaluate({ ...b.options, write });
  assert.deepEqual(rows[0].not_evaluated, 'its hidden lists drifted from the manifest (rtb-set.mjs --verify)');
  assert.deepEqual(b.seen().map((d) => d.instance_id), ['org__calc-2', 'org__calc-3']);
  assert.match(rows[2].not_evaluated, /^the harness wrote no report \(exit 1;/);
});

// protects: a --tasks pilot scored as the set and averaged into its runs by the RTB line
test('#865 a run of part of the set is refused as the set, and scored only under a pilot name of its own', async (t) => {
  const written = [];
  const write = async (table, rows) => written.push(...rows);
  const pilot = () => bench(t, { selected: 3, cut: 3 }).options;
  await assert.rejects(evaluate({ ...pilot(), write }), /ran 3 of RTB-1's 5 tasks: a pilot is scored under a set name of its own \(--pilot RTB-1-PILOT\)/);
  await assert.rejects(evaluate({ ...pilot(), pilot: 'rtb-1', write }), /--pilot rtb-1 is the set's own name/);
  assert.equal(written.length, 0);
  const rows = await evaluate({ ...pilot(), pilot: 'RTB-1-PILOT', write });
  assert.deepEqual(rows.map((r) => [r.task, r.set_name]), [1, 2, 3].map((i) => [`org__calc-${i}`, 'RTB-1-PILOT']));
});

// protects: the weekly report's RTB line misreading the rate, its spread, B−A, or the run it compares with
test('#791 the RTB line: each arm over its runs, B minus A, and the previous measurement beside it', async () => {
  const set = 'RTB-T';
  const row = (arm, run, i, o = {}) => ({
    recorded_at: '2026-11-09T10:00:00.000Z', source: 'evaluate', set_name: set, task: `t-${i}`, arm, run_id: run, repetition: 1, model: 'claude-opus-5-5', effort: 'high',
    reviewers: [], status: 'predicted', reason: null, resolved: false, regressions: 0, not_evaluated: null, cost_usd: arm === 'A' ? 1 : 3, tokens: 1, seconds: 1, methodology_version: 'm-1', ...o,
  });
  const runOf = (arm, run, resolved, extra = {}) => [1, 2, 3, 4].map((i) => row(arm, run, i, { resolved: i <= resolved, ...(extra[i] ?? {}) }));
  assert.equal(await readReport({ set }), NONE);
  await append('benchmark_runs', runOf('A', 'old-a1', 1, { 2: { cost_usd: null } }).map((r) => ({ ...r, recorded_at: '2026-11-01T10:00:00.000Z' })), { token, version: '0.7.20' });
  const abstained = { 4: { status: 'abstained', resolved: null, regressions: null, not_evaluated: 'no patch (abstained)' } };
  const now = [...runOf('A', 'a1', 2, { 3: { regressions: 1 } }), ...runOf('A', 'a2', 1), ...runOf('B', 'b1', 3, abstained), ...runOf('B', 'b2', 3, abstained)];
  await append('benchmark_runs', now, { token, version: '0.7.21' });
  assert.equal(await readReport({ set }), [
    'RTB-T on RT 0.7.21 with claude-opus-5-5 (high): A 37.5% ±17.7 (2 runs), B 75.0% ±0.0 (2 runs) (B−A +37.5 pp); regressions A 1, B 0; abstained A 0, B 2; $ per resolved task A 2.67, B 4.00',
    'previous: RTB-T on RT 0.7.20 with claude-opus-5-5 (high): A 25.0% (1 run); regressions A 0; abstained A 0; $ per resolved task A unknown',
  ].join('\n'));
});
