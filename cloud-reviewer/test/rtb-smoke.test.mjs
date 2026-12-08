import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { standInReviewer } from '../../ci/test/fixtures/rtb/reviewer.mjs';
import { runArm } from '../../quality/bench/arm-a.mjs';
import { runArmB } from '../../quality/bench/arm-b.mjs';
import { evaluate, HARNESS } from '../../quality/bench/evaluate.mjs';
import { readReport } from '../../quality/bench/report.mjs';
import { imageDigest, LEADERBOARD, taskEntry, verify } from '../../quality/bench/rtb-set.mjs';
import { query } from '../../quality/journal.mjs';
import { reviewLocal } from '../lib/local-review.mjs';

process.env.RT_GCP_PROJECT = 'none';
const FIXTURES = fileURLToPath(new URL('../../ci/test/fixtures/rtb/', import.meta.url));
const HIDDEN = ['test_add', 'test_zero', 'HINT-SECRET', 'HIDDEN-PATCH'];
const MODEL = 'claude-opus-5-5';

globalThis.fetch = async (url) => {
  throw new Error(`the smoke reached the network: ${url}`);
};

const source = (rows) => async (url) => {
  const u = new URL(url);
  if (u.hostname === 'hub.docker.com') return { digest: `sha256:${u.pathname.split('/')[4]}` };
  if (u.hostname === 'huggingface.co') return { sha: 'rev1' };
  if (u.pathname === '/splits') return { splits: [{ split: '2026_04' }] };
  return { num_rows_total: rows.length, rows: rows.map((row) => ({ row })) };
};

async function bench(t, set, ids) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtb-smoke-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'src');
  fs.cpSync(path.join(FIXTURES, 'repo'), src, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', src, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  const rows = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'rows.json'), 'utf8')).filter((r) => ids.includes(r.instance_id)).map((r) => ({ ...r, base_commit: base }));
  const get = source(rows);
  const tasks = [];
  for (const r of rows) tasks.push(taskEntry(r, await imageDigest(r.docker_image, get)));
  const manifest = { set, source: { dataset: LEADERBOARD, revision: 'rev1', splits: ['2026_04'] }, window: { from: '2026-03-01', to: '2026-05-31' }, tasks };
  const manifestPath = path.join(dir, 'stand-in-set.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const log = (name) => path.join(dir, `${name}.log`);
  const stand = (name, cfg) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!${process.execPath}\nglobalThis.cfg = ${JSON.stringify(cfg)};\nrequire(${JSON.stringify(path.join(FIXTURES, `${name}.cjs`))});\n`, { mode: 0o755 });
    return file;
  };
  const scratchRoot = path.join(dir, 'scratch');
  fs.mkdirSync(scratchRoot);
  const docker = stand('docker', { log: log('docker'), src });
  const claude = stand('claude', { log: log('claude') });
  const python = stand('python', { log: log('python'), commit: HARNESS.commit });
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const now = () => new Date('2026-11-09T12:00:00.000Z');
  const arm = (id) => ({ manifestPath, model: MODEL, effort: 'high', runs: 1, out: path.join(dir, id), get, scratchRoot, docker, claude, now });
  const armB = () => runArmB({ ...arm('B'), reviewers: ['sonnet'], review: (o) => reviewLocal({ ...o, run: standInReviewer(o.cwd) }) });
  const score = (run) => evaluate({ manifestPath, predictions: path.join(dir, run.arm, run.repetitions[0].predictions), runId: run.repetitions[0].run_id, python, get, now });
  return { manifest, get, scratchRoot, arm, armB, score, calls: (name) => lines(log(name)) };
}

const view = async (set) =>
  (await query(`SELECT arm, tasks, resolved, abstained, regressions, resolved_rate FROM \`{{project}}.{{dataset}}.v_benchmark\` WHERE set_name = '${set}' ORDER BY arm`, { token: 'sqlite' })).map((r) => [
    r.arm, Number(r.tasks), Number(r.resolved), Number(r.abstained), Number(r.regressions), Number(r.resolved_rate),
  ]);

// protects: the set, both arms, the harness, the journal rows, v_benchmark and the RTB line no longer fitting together
test('#792 RTB end to end with stand-ins: arm A resolves 1 of 2, arm B 2 of 2 after one verified P2 is fixed', async (t) => {
  const set = 'RTB-SMOKE';
  const b = await bench(t, set, ['org__calc-1', 'org__calc-2']);
  assert.deepEqual(await verify(b.manifest, b.get), { ok: true, drift: [], notes: [] });

  const a = await runArm(b.arm('A'));
  assert.deepEqual(a.repetitions[0].tasks.map((x) => x.status), ['predicted', 'predicted']);
  const runB = await b.armB();
  const [clean, fixed] = runB.repetitions[0].tasks;
  assert.deepEqual([clean.status, fixed.status], ['predicted', 'predicted']);
  assert.deepEqual(clean.rounds.map((r) => r.findings.length), [0]);
  assert.deepEqual(fixed.rounds[0].findings.map((f) => [f.severity, f.verdict]), [['P2', 'real']]);
  assert.deepEqual(fixed.rounds[1].findings, []);
  assert.ok(fixed.steps.some((s) => s.step === 'fix:r1'), 'the verified P2 is fixed by the developer');
  assert.deepEqual(fs.readdirSync(b.scratchRoot), []);

  const scoredA = await b.score(a);
  const scoredB = await b.score(runB);
  const pick = (rows) => rows.map((r) => [r.task, r.arm, r.status, r.resolved, r.not_evaluated]);
  assert.deepEqual(pick(scoredA), [['org__calc-1', 'A', 'predicted', true, null], ['org__calc-2', 'A', 'predicted', false, null]]);
  assert.deepEqual(pick(scoredB), [['org__calc-1', 'B', 'predicted', true, null], ['org__calc-2', 'B', 'predicted', true, null]]);
  assert.deepEqual(scoredB[0].reviewers, ['sonnet']);

  assert.deepEqual(await view(set), [['A', 2, 1, 0, 0, 0.5], ['B', 2, 2, 0, 0, 1]]);
  const version = a.versions.rt_version;
  assert.equal(await readReport({ set }), [
    `${set} on RT ${version} with ${MODEL} (high): A 50.0% (1 run), B 100.0% (1 run) (B−A +50.0 pp); regressions A 0, B 0; abstained A 0, B 0; $ per resolved task A 0.50, B 0.65`,
    'previous: none',
  ].join('\n'));

  const prompts = [...b.calls('claude').map((c) => c.prompt)];
  for (const secret of HIDDEN) assert.ok(!prompts.some((p) => p.includes(secret)), `a prompt carries ${secret}`);
  assert.ok(b.calls('docker').filter((c) => c[0] === 'run').every((c) => c[c.indexOf('--network') + 1] === 'none'));
});

// protects: an abstention scored as a failure or a resolution, or the harness run for a task with no patch
test('#792 an abstention rides to the RTB line as abstained, and the harness never runs for it', async (t) => {
  const set = 'RTB-SMOKE-ABSTAIN';
  const b = await bench(t, set, ['org__calc-3']);
  const run = await b.armB();
  const [task] = run.repetitions[0].tasks;
  assert.equal(task.status, 'abstained');
  assert.match(task.reason, /^round 2, the last, still blocks: /);
  const scored = await b.score(run);
  assert.deepEqual(scored.map((r) => [r.status, r.resolved, r.regressions, r.not_evaluated]), [['abstained', null, null, 'no patch (abstained)']]);
  assert.deepEqual(b.calls('python'), []);
  assert.deepEqual(await view(set), [['B', 1, 0, 1, 0, 0]]);
  // #846: the abstained row's NULL regressions read 0, and the line has no not-evaluated count
  assert.equal((await readReport({ set })).split('\n')[0], `${set} on RT ${run.versions.rt_version} with ${MODEL} (high): B 0.0% (1 run); regressions B 0; abstained B 1; $ per resolved task B unknown`);
});
