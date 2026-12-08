import { test } from 'node:test';
import assert from 'node:assert/strict';

import { eligible, select, seededOrder, setFile, testRecipe, verify, LEADERBOARD, FULL_SET } from '../../quality/bench/rtb-set.mjs';

const day = (i) => `2026-0${3 + (i % 3)}-${String(10 + (i % 15)).padStart(2, '0')} 09:00:00`;
const row = (i, over = {}) => ({
  instance_id: `org__repo-${i}`,
  repo: 'org/repo',
  base_commit: `c${i}`,
  created_at: day(i),
  docker_image: `swerebench/sweb.eval.x86_64.org_1776_repo-${i}:latest`,
  FAIL_TO_PASS: JSON.stringify([`tests/test_a.py::test_new_${i}`]),
  PASS_TO_PASS: ['tests/test_a.py::test_old'],
  test_patch: `diff --git a/tests/test_a.py b/tests/test_a.py\n--- a/tests/test_a.py\n+++ b/tests/test_a.py\n@@ -1 +1 @@\n`,
  install_config: JSON.stringify({ test_cmd: 'pytest --no-header -rA -p no:cacheprovider tests/test_a.py', env_vars: { CI: '1' } }),
  ...over,
});

function standIn({ leaderboard, full = [], digests = {}, splits = ['2026_03', '2026_04', '2026_05'], splitOf = (r) => r.created_at.slice(0, 7).replace('-', '_') }) {
  const data = { [LEADERBOARD]: { sha: 'rev1', splits: Object.fromEntries(splits.map((s) => [s, []])) }, [FULL_SET]: { sha: 'full1', splits: { test: full } } };
  for (const r of leaderboard) data[LEADERBOARD].splits[splitOf(r)].push(r);
  const calls = [];
  const get = async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.hostname === 'hub.docker.com') {
      const repo = u.pathname.split('/')[4];
      return repo in digests ? (digests[repo] && { digest: digests[repo] }) : { digest: `sha256:${repo}` };
    }
    if (u.hostname === 'huggingface.co') return { sha: data[u.pathname.replace('/api/datasets/', '')].sha };
    const ds = data[u.searchParams.get('dataset')];
    if (u.pathname === '/splits') return { splits: Object.keys(ds.splits).map((split) => ({ split })) };
    const rows = ds.splits[u.searchParams.get('split')];
    const offset = Number(u.searchParams.get('offset'));
    return { num_rows_total: rows.length, rows: rows.slice(offset, offset + Number(u.searchParams.get('length'))).map((r) => ({ row: r })) };
  };
  return { get, calls };
}

const window = { from: '2026-03-01', to: '2026-05-31' };
const rows = Array.from({ length: 120 }, (_, i) => row(i));

// protects: a task created on or before the model's release, outside the window, or not under swerebench/ never enters
test('the date filter keeps only tasks after the release, inside the window, with a swerebench image', () => {
  const kept = eligible([...rows, row(900, { docker_image: 'other/x:latest' }), row(901, { created_at: '2026-06-02 00:00:00' })], { window, modelRelease: '2026-04-10' });
  assert.ok(kept.length > 0);
  for (const r of kept) assert.ok(r.created_at.slice(0, 10) > '2026-04-10' && r.created_at <= '2026-05-31~');
  assert.ok(!kept.some((r) => r.instance_id.endsWith('-900') || r.instance_id.endsWith('-901')));
});

// protects: the same seed picks the same set, another seed another
test('the sample is a function of the seed', async () => {
  const a = await select({ window, modelRelease: '2026-03-01', count: 30, seed: 'RTB-1', get: standIn({ leaderboard: rows }).get });
  const b = await select({ window, modelRelease: '2026-03-01', count: 30, seed: 'RTB-1', get: standIn({ leaderboard: [...rows].reverse() }).get });
  const c = await select({ window, modelRelease: '2026-03-01', count: 30, seed: 'other', get: standIn({ leaderboard: rows }).get });
  const ids = (m) => m.tasks.map((t) => t.instance_id);
  assert.deepEqual(ids(a), ids(b));
  assert.notDeepEqual(ids(a), ids(c));
  assert.equal(a.seed, 'RTB-1');
  assert.deepEqual(a.source, { dataset: LEADERBOARD, revision: 'rev1', splits: ['2026_03', '2026_04', '2026_05'] });
  assert.ok(!JSON.stringify(a).includes('test_new_'), 'the hidden lists are hashed, never written');
});

// protects: a split labelled before the window holding in-window tasks (2026_03 holds tasks to 2026-05-12) silently skipped
test('#865 every split labelled up to the window end is read; a later one is not', async () => {
  const stand = standIn({ leaderboard: rows, splits: ['2026_01', '2026_03', '2026_07'], splitOf: (r) => (r.created_at < '2026-04' ? '2026_01' : '2026_03') });
  const m = await select({ window: { from: '2026-04-01', to: '2026-05-31' }, modelRelease: '2026-03-31', count: 30, seed: 'RTB-1', get: stand.get });
  assert.deepEqual(m.source.splits, ['2026_01', '2026_03']);
  assert.equal(m.tasks.length, 30);
  assert.ok(m.tasks.every((t) => t.created_at >= '2026-04-01'));
  assert.ok(!stand.calls.some((u) => u.includes('split=2026_07')));
});

// protects: a second set filed under RTB-1's runs and set_name, or written to a file another name points at
test("#865 the set's name comes from --set or the file's, and the two must agree", async () => {
  assert.deepEqual(setFile({}), { name: 'RTB-1', out: setFile({ set: 'RTB-1' }).out });
  assert.match(setFile({}).out, /quality\/bench\/rtb-1\.json$/);
  assert.match(setFile({ set: 'RTB-2' }).out, /quality\/bench\/rtb-2\.json$/);
  assert.deepEqual(setFile({ out: '/x/rtb-pro.json' }), { name: 'RTB-PRO', out: '/x/rtb-pro.json' });
  assert.equal(setFile({ set: 'rtb-2', out: '/x/rtb-2.json' }).name, 'RTB-2');
  assert.throws(() => setFile({ set: 'RTB-2', out: '/x/rtb-1.json' }), /--set RTB-2 is written to rtb-2\.json, not rtb-1\.json/);
  assert.throws(() => setFile({ out: '/x/rtb-2.txt' }), /<name>\.json/);
  assert.throws(() => setFile({ set: '../RTB' }), /a set's name/);
  const m = await select({ window, modelRelease: '2026-03-01', count: 30, seed: 'RTB-1', set: 'RTB-2', get: standIn({ leaderboard: rows }).get });
  assert.equal(m.set, 'RTB-2');
});

// protects: a task without a published digest is dropped and named, never frozen without one
test('a task with no image digest is dropped', async () => {
  const first = seededOrder(rows, 'RTB-1')[0];
  const repo = first.docker_image.split('/')[1].split(':')[0];
  const m = await select({ window, modelRelease: '2026-03-01', count: 30, seed: 'RTB-1', get: standIn({ leaderboard: rows, digests: { [repo]: null } }).get });
  assert.equal(m.tasks.length, 30);
  assert.deepEqual(m.dropped, [{ instance_id: first.instance_id, reason: 'no published image digest' }]);
  assert.ok(m.tasks.every((t) => t.digest.startsWith('sha256:')));
});

// protects: too few tasks after the release reads the full set, and still too few refuses with the newest date read
test('a window with too few tasks falls back to the full set, then refuses', async () => {
  const stand = standIn({ leaderboard: rows.slice(0, 10) });
  await assert.rejects(select({ window, modelRelease: '2026-03-01', count: 30, seed: 'RTB-1', get: stand.get }), /0 of 30 tasks: 0 created after 2026-03-01/);
  assert.ok(stand.calls.some((u) => u.includes(encodeURIComponent(FULL_SET)) && u.includes('split=test')));
  await assert.rejects(select({ window, modelRelease: '2026-03-01', count: 29, seed: 'x', get: stand.get }), /30 to 50/);
});

// protects: --verify passes on an unchanged source and fails on a changed digest or a task gone
test('verify reads drift: a changed digest, a task gone', async () => {
  const manifest = await select({ window, modelRelease: '2026-03-01', count: 30, seed: 'RTB-1', get: standIn({ leaderboard: rows }).get });
  assert.deepEqual(await verify(manifest, standIn({ leaderboard: rows }).get), { ok: true, drift: [], notes: [] });
  const [t0, t1] = manifest.tasks;
  const repo = t0.image.split('/')[1].split(':')[0];
  const red = await verify(manifest, standIn({ leaderboard: rows.filter((r) => r.instance_id !== t1.instance_id), digests: { [repo]: 'sha256:changed' } }).get);
  assert.equal(red.ok, false);
  assert.deepEqual(red.drift, [`${t0.instance_id}: digest sha256:${repo} -> sha256:changed`, `${t1.instance_id}: gone from ${LEADERBOARD}`]);
});

// protects: the frozen recipe never carries a hidden selector, and an unusable one is an abstention
test('the test recipe keeps the runner and drops the hidden selectors', () => {
  const { recipe, abstain } = testRecipe(row(1));
  assert.equal(abstain, null);
  assert.equal(recipe.command, 'pytest --no-header -rA -p no:cacheprovider');
  assert.deepEqual(recipe.env, { CI: '1' });
  assert.equal(recipe.cwd, '/testbed');
  assert.equal(testRecipe(row(2, { install_config: '{}' })).abstain, 'no public test command in install_config');
  const leaky = testRecipe(row(3, { FAIL_TO_PASS: ['test_new'], install_config: { test_cmd: 'pytest -k test_new' } }));
  assert.equal(leaky.recipe, null);
  assert.match(leaky.abstain, /hidden selector: test_new/);
});

// protects: a stripped selector takes its option with it, and a value that is no selector stays
test('an option whose value was a selector goes with it, never left dangling', () => {
  const cmd = 'pytest -W ignore::DeprecationWarning --deselect tests/test_a.py::test_old -rA --rootdir /testbed tests/test_a.py';
  assert.equal(testRecipe(row(4, { install_config: { test_cmd: cmd } })).recipe.command, 'pytest -W ignore::DeprecationWarning -rA');
  assert.equal(testRecipe(row(5, { install_config: { test_cmd: 'pytest -c' } })).abstain, 'the command ends in -c with no value');
});
