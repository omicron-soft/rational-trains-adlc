import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadSettings } from '../../lib/settings.mjs';
import { ghRun, ghText, restFallback } from '../../quality/gh.mjs';

const LIMIT = 'gh: You have exceeded a secondary rate limit. Please wait a few minutes before you try again.';
const limitedError = () => Object.assign(new Error('Command failed'), { stderr: LIMIT });

const PR_MERGED = { number: 12, title: 'A car', body: null, state: 'closed', merged_at: '2026-10-28T10:00:00Z', merge_commit_sha: 'm'.repeat(40), head: { sha: 'h'.repeat(40), ref: 'feat/12-x' }, base: { ref: 'train/0.5.36.2' }, labels: [{ node_id: 'LA_1', name: 'P2', description: null, color: 'FBCA04' }] };
const PR_OPEN = { ...PR_MERGED, state: 'open', merged_at: null };
const ISSUE = { number: 12, title: 'An issue', body: 'the body\n', state: 'open', labels: [] };

// GraphQL calls are rate limited, REST answers come from `rest` by endpoint; the clock moves by `callMs` per call and
// by every sleep.
function standIn({ rest = {}, restLimited = false, callMs = 0, graphqlLeft = Infinity } = {}) {
  const s = { calls: [], sleeps: [], t: 1_000_000 };
  s.now = () => s.t;
  s.sleep = (ms) => {
    s.sleeps.push(ms);
    s.t += ms;
  };
  s.run = (cmd, argv, opts) => {
    s.calls.push({ cmd, argv, opts });
    s.t += callMs;
    const endpoint = argv.find((a) => a.startsWith('repos/'));
    if (argv[0] !== 'api' || !endpoint) {
      if (graphqlLeft-- <= 0) return 'graphql answer\n';
      throw limitedError();
    }
    if (restLimited) throw limitedError();
    if (endpoint.endsWith('/comments')) return `https://github.com/o/r/pull/12#issuecomment-${s.calls.length}\n`;
    if (!(endpoint in rest)) throw Object.assign(new Error('Command failed'), { stderr: 'HTTP 404: Not Found' });
    return JSON.stringify(rest[endpoint]);
  };
  return s;
}

test('a rate-limited view answers over REST, as gh would', () => {
  const s = standIn({ rest: { 'repos/{owner}/{repo}/issues/12': ISSUE, 'repos/{owner}/{repo}/pulls/12': PR_MERGED, 'repos/o/r/pulls/13': PR_OPEN } });
  const o = { run: s.run, sleep: s.sleep, now: s.now };
  assert.equal(ghText(['issue', 'view', '12', '--json', 'body', '--jq', '.body'], undefined, o), 'the body');
  assert.deepEqual(s.calls[1].argv, ['api', 'repos/{owner}/{repo}/issues/12']);
  assert.equal(ghText(['pr', 'view', '12', '--json', 'state', '--jq', '.state'], undefined, o), 'MERGED');
  assert.equal(ghText(['pr', 'view', '12', '--json', 'mergeCommit', '--jq', '.mergeCommit.oid'], undefined, o), 'm'.repeat(40));
  assert.equal(ghText(['pr', 'view', '12', '--json', 'body', '--jq', '.body'], undefined, o), '');
  assert.deepEqual(JSON.parse(ghText(['pr', 'view', '13', '-R', 'o/r', '--json=state,mergeCommit,headRefOid,headRefName,baseRefName,labels,number,title'], undefined, o)), {
    state: 'OPEN',
    mergeCommit: null,
    headRefOid: 'h'.repeat(40),
    headRefName: 'feat/12-x',
    baseRefName: 'train/0.5.36.2',
    labels: [{ color: 'FBCA04', description: '', id: 'LA_1', name: 'P2' }],
    number: 12,
    title: 'A car',
  });
  assert.equal(ghText(['pr', 'view', '13', '--repo', 'o/r', '--json', 'mergeCommit', '--jq', '.mergeCommit.oid'], undefined, o), '');
  assert.equal(ghText(['pr', 'view', '12', '--json', 'state', '--jq', '.title'], undefined, o), '', 'a field not asked for is null, as in gh');
  assert.deepEqual(s.sleeps, []);
});

test('a plain path jq cannot follow takes no answer', () => {
  const view = restFallback(['issue', 'view', '12', '--json', 'labels,title', '--jq', '.labels.name']);
  assert.equal(view?.answer(JSON.stringify({ ...ISSUE, labels: [{ name: 'P2' }] })), null);
  const title = restFallback(['issue', 'view', '12', '--json', 'title', '--jq', '.title.length']);
  assert.equal(title?.answer(JSON.stringify(ISSUE)), null);
});

test('a rate-limited comment posts once over REST', () => {
  const s = standIn();
  const url = ghRun(['pr', 'comment', '12', '--body-file', '-'], { input: 'the **report**', run: s.run, sleep: s.sleep, now: s.now });
  assert.match(url, /^https:\/\/github\.com\/o\/r\/pull\/12#issuecomment-\d+$/);
  const posts = s.calls.filter((c) => c.argv[0] === 'api');
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].argv, ['api', '--method', 'POST', 'repos/{owner}/{repo}/issues/12/comments', '--input', '-', '--jq', '.html_url']);
  assert.deepEqual(JSON.parse(posts[0].opts.input), { body: 'the **report**' });
  assert.deepEqual(s.sleeps, []);

  const t = standIn();
  const run = (cmd, argv, opts) => {
    if (argv[0] !== 'api') return t.run(cmd, argv, opts);
    t.calls.push({ argv });
    throw Object.assign(new Error('spawnSync gh ETIMEDOUT'), { stderr: '' });
  };
  assert.throws(() => ghRun(['issue', 'comment', '12', '--body', 'b'], { run, sleep: t.sleep, now: t.now }), /ETIMEDOUT/);
  assert.equal(t.calls.filter((c) => c.argv[0] === 'api').length, 1);
  assert.deepEqual(t.sleeps, []);
});

test('a call with no fallback waits on the schedule, up to GH_LIMIT_WAIT_MIN', () => {
  assert.equal(loadSettings({ env: {}, root: null, localDir: null }).get('ghLimitWaitMinutes'), '35', 'the system default');
  const s = standIn();
  const at35 = { ...process.env, GH_LIMIT_WAIT_MIN: '35' };
  assert.throws(() => ghRun(['api', 'graphql', '-f', 'query=query { viewer { login } }'], { env: at35, run: s.run, sleep: s.sleep, now: s.now }), /Command failed/);
  assert.deepEqual(s.sleeps, [30, 60, 120, 240, 480, 960, 210].map((x) => x * 1000), '35 minutes in all');
  assert.equal(s.calls.length, 8);

  const t = standIn({ callMs: 10_000 });
  const env = { ...process.env, GH_LIMIT_WAIT_MIN: '5' };
  assert.throws(() => ghRun(['issue', 'view', '12', '--json', 'labels', '--jq', '[.labels[].name]'], { env, run: t.run, sleep: t.sleep, now: t.now }), /Command failed/);
  assert.deepEqual(t.sleeps, [30_000, 60_000, 120_000, 50_000], 'the calls count against the 5 minutes');
  assert.ok(t.calls.every((c) => c.argv[0] !== 'api'), 'a --jq that is not a plain path takes no fallback');

  const u = standIn({ graphqlLeft: 2 });
  assert.equal(ghRun(['api', 'graphql', '-f', 'query=x'], { run: u.run, sleep: u.sleep, now: u.now }), 'graphql answer');
  assert.deepEqual(u.sleeps, [30_000, 60_000]);
});

test('the fallback is tried once, and a REST answer it cannot map is not used', () => {
  const s = standIn({ restLimited: true, graphqlLeft: 2 });
  assert.equal(ghRun(['pr', 'view', '12', '--json', 'state'], { run: s.run, sleep: s.sleep, now: s.now }), 'graphql answer');
  assert.equal(s.calls.filter((c) => c.argv[0] === 'api').length, 1);
  assert.deepEqual(s.sleeps, [30_000, 60_000]);

  const t = standIn({ rest: { 'repos/{owner}/{repo}/issues/12': { ...ISSUE, pull_request: {} } } });
  assert.throws(() => ghRun(['issue', 'view', '12', '--json', 'state'], { waits: [10], run: t.run, sleep: t.sleep, now: t.now }), /Command failed/);
  assert.equal(t.calls.filter((c) => c.argv[0] === 'api').length, 1);
  assert.deepEqual(t.sleeps, [10]);
});

test('a real error throws at once, and waits: [] neither waits nor falls back', () => {
  const s = standIn();
  const notFound = () => {
    throw Object.assign(new Error('Command failed'), { stderr: 'GraphQL: Could not resolve to an issue (repository.issue)' });
  };
  assert.throws(() => ghRun(['issue', 'view', '12', '--json', 'body'], { run: notFound, sleep: s.sleep, now: s.now }), /Command failed/);
  assert.deepEqual(s.sleeps, []);
  assert.throws(() => ghText(['issue', 'view', '12', '--json', 'body'], undefined, { waits: [], run: s.run, sleep: s.sleep, now: s.now }), /Command failed/);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.sleeps, []);
});

test('ghRun passes its timeout, kill signal and environment through', () => {
  const rest = { 'repos/{owner}/{repo}/issues/12': ISSUE };
  const timed = standIn({ rest });
  ghRun(['issue', 'view', '12', '--json', 'title'], { timeout: 7_000, run: timed.run, sleep: timed.sleep, now: timed.now });
  assert.deepEqual(timed.calls.map((c) => c.opts.timeout), [7_000, 7_000]);

  const killed = standIn({ rest });
  ghRun(['issue', 'view', '12', '--json', 'title'], { killSignal: 'SIGKILL', run: killed.run, sleep: killed.sleep, now: killed.now });
  assert.deepEqual(killed.calls.map((c) => c.opts.killSignal), ['SIGKILL', 'SIGKILL']);

  const env = { PATH: process.env.PATH, GH_CONFIG_DIR: '/tmp/car-identity' };
  const own = standIn({ rest });
  ghRun(['issue', 'view', '12', '--json', 'title'], { env, run: own.run, sleep: own.sleep, now: own.now });
  assert.ok(own.calls.every((c) => c.opts.env === env));

  const plain = standIn({ rest });
  ghRun(['issue', 'view', '12', '--json', 'title'], { run: plain.run, sleep: plain.sleep, now: plain.now });
  assert.ok(plain.calls.every((c) => c.opts.timeout === 60_000 && !('killSignal' in c.opts) && !('env' in c.opts)));
});

test('restFallback covers exactly the shapes it can answer', () => {
  for (const args of [
    ['pr', 'view', 'feat/12-x', '--json', 'state'],
    ['pr', 'view', '12', '--json', 'files,headRefName'],
    ['issue', 'view', '12', '--json', 'comments'],
    ['issue', 'view', '12'],
    ['issue', 'view', '12', '--json', 'body', '--jq', '.labels[0]'],
    ['issue', 'view', '12', '--json', 'body', '--jq', '.'],
    ['issue', 'view', '12', '--json', 'body', '--jq', '.body..x'],
    ['issue', 'view', '12', '--json', 'body', '--repo', 'not a repo'],
    ['issue', 'view', '12', '--json', 'body', '--comments'],
    ['issue', 'comment', '12', '--body-file', 'notes.md'],
    ['issue', 'comment', '12', '--body', 'a', '--body-file', '-'],
    ['issue', 'comment', '12', '--body'],
    ['issue', 'edit', '12', '--body', 'a'],
    ['api', 'repos/{owner}/{repo}/issues/12'],
  ]) {
    assert.equal(restFallback(args, 'stdin'), null, args.join(' '));
  }
  assert.equal(restFallback(['pr', 'comment', '12', '--body-file', '-'], undefined), null, 'no stdin to post');
  assert.deepEqual(restFallback(['issue', 'view', '12', '-R', 'o/r', '--json', 'body,title'])?.args, ['api', 'repos/o/r/issues/12']);
  assert.equal(restFallback(['issue', 'comment', '12', '--repo=o/r', '--body', 'b'])?.input, '{"body":"b"}');
});
