import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PR_HEAD_FIELDS, releaseCar } from '../../train/release-queue.mjs';
import { CI_STEP, treeSource } from '../../train/queue-ci.mjs';
import { stopHint, stopStep } from '../../train/queue-stop.mjs';
import { ConfigError, ENV_FILE, PRODUCT_FILE } from '../../lib/settings.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { releaseFiles } from '../../train/release-files.mjs';

// The made-up product's release files are where the fixture's facts name them.
const RF = releaseFiles();
const GENERATOR = RF.generate?.at(-1) ?? '';

const CLOUD_TEST = `${systemPrefix()}ci/cloud-test.sh`;
const SOURCE = Object.freeze({ kind: 'ci', checks: Object.freeze(['test']), timeoutMinutes: 2, host: 'github' });
const CHANGELOG = (entries) => `# Changelog\n\n<!-- new entries go directly below this line -->\n${entries.map((e) => `\n${e}`).join('')}`;
const WHATSNEW = (entries) => `<!--\n  rules\n-->\n${entries.map((e) => `\n${e}`).join('')}`;
const entry = (v, text) => `## ${v} — 2026-10-08\n\n- ${text}\n`;
const wn = (v, text) => `## ${v}\n\n${text}\n`;
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

/** Both sides wrote 0.1.11, as two parallel cars do: the queue's candidate is a merge and a release commit, never the PR's head. */
function race() {
  const dir = tmp('queue-ci-');
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  const side = (v, notes, wnText) => {
    w('VERSION', `${v}.0\n`);
    w(RF.manifest, `{\n  "name": "app",\n  "version": "${v}"\n}\n`);
    w(RF.generated, `["${v}"]\n`);
    w('CHANGELOG.md', CHANGELOG(notes));
    w(RF.client, WHATSNEW(wnText));
  };
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  side('0.1.10', [entry('0.1.10', 'ten')], [wn('0.1.10', 'Ten.')]);
  w(GENERATOR, `import fs from 'node:fs';\nconst v = fs.readFileSync('VERSION', 'utf8').trim().split('.').slice(0, 3).join('.');\nfs.writeFileSync(${JSON.stringify(RF.generated)}, JSON.stringify([v]) + '\\n');\n`);
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  g('checkout', '-qb', 'car');
  w('src/car.js', 'export const car = 1;\n');
  side('0.1.11', [entry('0.1.11', 'ours'), entry('0.1.10', 'ten')], [wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]);
  g('add', '-A');
  g('commit', '-qm', 'car');
  g('checkout', '-q', 'main');
  w('src/other.js', 'export const other = 1;\n');
  side('0.1.11', [entry('0.1.11', 'theirs'), entry('0.1.10', 'ten')], [wn('0.1.11', 'Theirs.'), wn('0.1.10', 'Ten.')]);
  g('add', '-A');
  g('commit', '-qm', 'other car');
  g('push', '-q', 'origin', 'main');
  g('checkout', '-q', 'car');
  return { work, g, carHead: g('rev-parse', 'HEAD').trim() };
}

const checkRun = (name, sha, conclusion, status = 'completed') => ({ name, head_sha: sha, status, conclusion, html_url: `https://ci.example/${name}` });
const COMMIT = /^repos\/\{owner\}\/\{repo\}\/commits\/([0-9a-f]{40})\/(status|check-runs)\?/;
const ACTIONS = /^repos\/\{owner\}\/\{repo\}\/actions\/runs\?head_sha=[0-9a-f]{40}&/;

const VERIFY = [`${systemPrefix()}quality/prod-verify.mjs`, `${systemPrefix()}train/preview-verify.mjs`];
const TITLE = 'v0.1.11.0 feat: ours (#9)';
const headOf = (work) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim();

/** The PR as the queue reads it: its head is what was pushed last. */
function prView(args, work, pushed) {
  if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: 'car', headRefOid: headOf(work), title: TITLE });
  const field = args[1] === 'view' ? ['headRefOid', 'headRefName', 'state', 'title'].find((f) => args.includes(f)) : null;
  return { headRefOid: `${pushed}\n`, headRefName: 'car\n', state: 'MERGED\n', title: `${TITLE}\n` }[field] ?? '';
}

const ciAnswer = ([, sha, kind], runs, pushed) => {
  const found = kind === 'status' ? [] : runs(sha, pushed);
  return JSON.stringify(kind === 'status' ? { sha, total_count: 0, statuses: [] } : { total_count: found.length, check_runs: found });
};

/** gh and git as the queue calls them; the CI answers by the asked SHA, `runs(sha, pushed)` its check runs. */
function standIn(work, runs, { onRead = () => {} } = {}) {
  const calls = [];
  const reads = [];
  let pushed = null;
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === CLOUD_TEST || (cmd === 'node' && VERIFY.includes(args[0]))) return '';
    if (cmd === 'git' && args[0] === 'push') {
      pushed = headOf(work);
      return '';
    }
    if (cmd !== 'gh') return execFileSync(cmd, args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (args[0] === 'api' && ACTIONS.test(args[1])) return JSON.stringify({ total_count: 0, workflow_runs: [] });
    const commit = args[0] === 'api' ? COMMIT.exec(args[1]) : null;
    if (!commit) return prView(args, work, pushed);
    reads.push(commit[1]);
    onRead();
    return ciAnswer(commit, runs, pushed);
  };
  return { sh, calls, reads, pushed: () => pushed };
}

const clock = () => {
  let t = 0;
  const slept = [];
  return { slept, now: () => t, sleep: async (ms) => slept.push((t += ms)), pollMs: 30_000 };
};
const at = (calls, match) => calls.findIndex(match);
const isPush = (c) => c[0] === 'git' && c[1] === 'push';
const isRead = (c) => c[0] === 'gh' && c[1] === 'api' && COMMIT.test(c[2]);
const merges = (calls) => calls.filter((c) => c[0] === 'gh' && c[2] === 'merge');
const release = (r, t, more = {}) => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh: t.sh, log: () => {}, testSourceImpl: () => SOURCE, ciClock: clock(), ...more });
const inDir = async (dir, fn) => {
  const before = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(before);
  }
};

// protects: #1194 G4 a remote CI that can only test a pushed commit, read on the PR's earlier head instead of the queue's candidate
test('#1194 the CI source: the candidate is published, its CI read on that SHA alone, and the PR merged at it on passed', async () => {
  const r = race();
  const t = standIn(r.work, (sha, pushed) => (sha === pushed ? [checkRun('test', sha, 'success')] : []));
  const said = [];
  const out = await inDir(r.work, () => release(r, t, { log: (l) => said.push(l) }));
  assert.equal(out.version, '0.1.12.0');
  assert.equal(out.head, t.pushed(), 'the published commit is the one merged');
  assert.notEqual(out.head, r.carHead, "the candidate is the queue's merge, not the PR's earlier head");
  assert.deepEqual([...new Set(t.reads)], [out.head], 'read on the candidate only');
  assert.ok(at(t.calls, isPush) < at(t.calls, isRead), 'published before its CI is read');
  assert.equal(t.calls.filter(isPush).length, 1, 'pushed once: push and merge does not push it again');
  assert.deepEqual(merges(t.calls), [['gh', 'pr', 'merge', '9', '--merge', '--match-head-commit', out.head]]);
  assert.ok(at(t.calls, isRead) < at(t.calls, (c) => c[0] === 'gh' && c[2] === 'merge'), 'merged after its CI passed');
  assert.ok(!t.calls.some((c) => c[0] === CLOUD_TEST), 'no cloud run');
  assert.ok(said.includes(`== the candidate ${out.head.slice(0, 8)} is published on car; waiting up to 2 min for the product's CI on it (test)`), said.join('\n'));
  assert.ok(said.includes(`== the product's CI passed on ${out.head.slice(0, 8)}`));
});

// protects: #1194 a CI that is red, unreported or green only elsewhere letting the queue merge, or a stop that undoes the published candidate unnamed
test('#1194 a failed or missing CI result stops the queue: nothing merged, the candidate kept and named', async () => {
  const late = 'not settled after 2 min, ';
  for (const [why, runs, state, reason, waited] of [
    ['a required check failed', () => (sha) => [checkRun('test', sha, 'failure')], 'failed', 'test failure', 0],
    ["green only on the PR's earlier head", (r) => () => [checkRun('test', r.carHead, 'success')], 'missing', 'test not reported', 120_000],
    ['an informational green beside the required one still running', () => (sha) => [checkRun('size', sha, 'success'), checkRun('test', sha, null, 'in_progress')], 'missing', 'test in_progress', 120_000],
    ['nothing reported within the timeout', () => () => [], 'missing', 'test not reported', 120_000],
  ]) {
    const r = race();
    const t = standIn(r.work, runs(r));
    const time = clock();
    const err = await inDir(r.work, () => release(r, t, { ciClock: time })).catch((e) => e);
    const candidate = t.pushed();
    assert.equal(err?.step, CI_STEP, `${why}: ${err?.stack}`);
    assert.equal(err.message, `${CI_STEP}: the candidate ${candidate.slice(0, 12)}, published on car, reads ${state} in the product's CI: ${waited ? late : ''}on ${candidate.slice(0, 7)}: ${reason}`, why);
    assert.equal(err.merged, false, why);
    assert.deepEqual(err.candidate, { sha: candidate, ref: 'car' }, why);
    assert.deepEqual(merges(t.calls), [], why);
    assert.equal(r.g('rev-parse', 'HEAD').trim(), candidate, `${why}: the branch stays at the published candidate`);
    assert.equal(time.slept.at(-1) ?? 0, waited, `${why}: waited the declared minutes, no longer`);
    assert.equal(stopHint({ error: err, pr: 9, target: 'main' }), `The car stays at Ready for Deployment; nothing was merged. Its candidate ${candidate.slice(0, 12)} stays published on car, the PR's head now: a fix goes on top of it, and the queue starts from it when run again.`);
  }
});

// protects: #1194 a queue run again from the kept candidate that takes a second version or places its notes twice
test('#1194 run again after a CI stop, the queue starts from the kept candidate: one version, its notes once, merged at it', async () => {
  const r = race();
  let green = false;
  const t = standIn(r.work, (sha) => [checkRun('test', sha, green ? 'success' : 'failure')]);
  const err = await inDir(r.work, () => release(r, t)).catch((e) => e);
  const candidate = t.pushed();
  assert.equal(err?.step, CI_STEP, err?.stack);
  green = true;
  const out = await inDir(r.work, () => release(r, t));
  assert.deepEqual([out.version, out.head], ['0.1.12.0', candidate], 'nothing new on top of the candidate');
  const read = (f) => fs.readFileSync(path.join(r.work, f), 'utf8');
  assert.deepEqual([read('CHANGELOG.md').match(/^## 0\.1\.1[12] /gm), read(RF.client).match(/^## 0\.1\.1[12]$/gm)], [['## 0.1.12 ', '## 0.1.11 '], ['## 0.1.12', '## 0.1.11']]);
  assert.deepEqual(merges(t.calls), [['gh', 'pr', 'merge', '9', '--merge', '--match-head-commit', candidate]]);
});

// protects: #1194 a target that moved while the CI ran, merged as tested when it was not
test('#1194 a target that moves while the CI runs stops the merge, as on the cloud path', async () => {
  const r = race();
  let moved = false;
  const t = standIn(r.work, (sha) => [checkRun('test', sha, 'success')], { onRead: () => (moved = true) });
  const sh = (cmd, args) => (moved && cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'origin/main' ? `${'f'.repeat(40)}\n` : t.sh(cmd, args));
  const err = await inDir(r.work, () => release(r, { sh })).catch((e) => e);
  assert.equal(err?.message, 'push and merge: origin/main moved during the release: run the queue again');
  assert.deepEqual([err.merged, err.candidate], [false, { sha: t.pushed(), ref: 'car' }]);
  assert.deepEqual(merges(t.calls), []);
  assert.equal(t.calls.filter(isPush).length, 1);
});

// protects: #1194 a declaration that cannot be read, a dry run that publishes, or a cloud product that waits for a CI
test("#1194 the tree's own source: cloud keeps the cloud run, a broken declaration stops before any push, a dry run publishes nothing", async () => {
  const cloud = race();
  const c = standIn(cloud.work, () => assert.fail('a cloud product reads no CI'));
  await inDir(cloud.work, () => release(cloud, c, { testSourceImpl: () => ({ kind: 'cloud' }), localTests: false }));
  assert.deepEqual(c.calls.filter((x) => x[0] === CLOUD_TEST), [[CLOUD_TEST, '--release', 'release-queue']]);
  assert.deepEqual(c.reads, []);

  const broken = race();
  const b = standIn(broken.work, () => []);
  const refused = () => {
    throw new ConfigError("ci/checks.json (RT_TEST_SOURCE) breaks the tests seam's ci table:\n$.checks: missing\n$.host: \"gitea\", not one of \"github\"");
  };
  const err = await inDir(broken.work, () => release(broken, b, { testSourceImpl: refused })).catch((e) => e);
  assert.deepEqual([err?.step, err.message], [CI_STEP, `${CI_STEP}: ci/checks.json (RT_TEST_SOURCE) breaks the tests seam's ci table: $.checks: missing $.host: "gitea", not one of "github"`]);
  assert.deepEqual([b.calls.filter(isPush), err.candidate, broken.g('rev-parse', 'HEAD').trim()], [[], undefined, broken.carHead], 'nothing published, the branch back at the PR head');

  const dry = race();
  const d = standIn(dry.work, () => assert.fail('a dry run reads no CI'));
  const out = await inDir(dry.work, () => release(dry, d, { dryRun: true }));
  assert.deepEqual([out.dryRun, d.calls.filter(isPush), dry.g('rev-parse', 'HEAD').trim()], [true, [], dry.carHead]);
  assert.equal(stopStep(CI_STEP), 'tests');
});

// protects: #1194 an enforced crapper skipped into main because the product's CI, not a cloud run, tested the tree
test('#1194 into main an enforced crapper still takes its coverage build after the CI passed, and holds the release', async () => {
  const cache = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = tmp('queue-ci-cache-');
  try {
    const r = race();
    const t = standIn(r.work, (sha) => [checkRun('test', sha, 'success')]);
    const err = await inDir(r.work, () => release(r, t, { crapHeldImpl: () => true })).catch((e) => e);
    assert.equal(err?.step, 'crapper on a coverage build of the tree being merged', err?.stack);
    assert.match(err.message, /the coverage build left no record of its own/);
    assert.deepEqual(t.calls.filter((c) => c[0] === CLOUD_TEST), [[CLOUD_TEST, '--coverage', 'release-queue']], 'its own coverage build, no test run');
    assert.deepEqual([merges(t.calls), err.candidate], [[], { sha: t.pushed(), ref: 'car' }]);
  } finally {
    if (cache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = cache;
  }
});

// protects: #1194 the queue reading another tree's test source than the one being merged
test('#1194 treeSource reads the declaration of the tree it is given', () => {
  const tree = (line) => {
    const dir = tmp('queue-ci-tree-');
    fs.mkdirSync(path.join(dir, '.git'));
    fs.mkdirSync(path.join(dir, 'ci'));
    fs.writeFileSync(path.join(dir, PRODUCT_FILE), line);
    fs.writeFileSync(path.join(dir, ENV_FILE), '');
    fs.writeFileSync(path.join(dir, 'ci', 'checks.json'), JSON.stringify({ checks: ['test', 'build'], timeoutMinutes: 5 }));
    return dir;
  };
  assert.deepEqual(treeSource(tree('RT_TEST_SOURCE=ci:ci/checks.json\n')), { kind: 'ci', checks: ['test', 'build'], timeoutMinutes: 5, host: 'github' });
  assert.deepEqual(treeSource(tree('')), { kind: 'cloud' });
});
