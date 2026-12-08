// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { agentOf, describedCar, isIsolated, laneCar, readAgentLines, sessionUsage, worksIn } from '../../quality/sessions.mjs';
import { carFields, costRow, manualCarValues } from '../../quality/project-fields.mjs';
import { carLiveRows, firstLive, releasedTrain, stampTrainCars, trainCars } from '../../quality/prod-verify.mjs';
import { OLD_WORKTREE_PREFIX, PRODUCTION_MARK } from '../../lib/product.mjs';

// Their transcripts are the first product's, whose prefix its product declares (the 0.8.0 update pins it, #1973).
process.env.RT_WORKTREE_PREFIX = OLD_WORKTREE_PREFIX;

const LANE_CWD = '/home/a/solution/example-repo/.claude/worktrees/agent-aaa';
const USAGE = { input_tokens: 2, cache_read_input_tokens: 1000, output_tokens: 100 };
const said = ({ id, cwd = LANE_CWD, tools = [], usage = USAGE, model = 'claude-opus-5-5' }) =>
  JSON.stringify({ type: 'assistant', cwd, requestId: id, timestamp: '2026-10-09T15:00:00Z', message: { model, usage, content: tools.map(([name, input], i) => ({ type: 'tool_use', id: `t${i}`, name, input })) } });

test("where a lane's tool calls work", () => {
  assert.deepEqual(worksIn('Bash', { command: `cd /home/a/solution/${OLD_WORKTREE_PREFIX}711 && git status` }), [711]);
  assert.deepEqual(worksIn('Bash', { command: `git worktree add -b feat/711-x /home/a/solution/${OLD_WORKTREE_PREFIX}711 origin/train/0.5.2` }), [711]);
  assert.deepEqual(worksIn('Bash', { command: `cd "/home/a/solution/${OLD_WORKTREE_PREFIX}560b/apps/web" && npx vitest run x; cd ../${OLD_WORKTREE_PREFIX}562` }), [560, 562]);
  assert.deepEqual(worksIn('Bash', { command: `git -C /home/a/solution/${OLD_WORKTREE_PREFIX}704 log -1` }), [704]);
  assert.deepEqual(worksIn('Bash', { command: `echo "never touch /home/a/solution/${OLD_WORKTREE_PREFIX}707" && grep -n ${OLD_WORKTREE_PREFIX}707 brief.md` }), []);
  assert.deepEqual(worksIn('Read', { file_path: `/home/a/solution/${OLD_WORKTREE_PREFIX}711/rational-trains/quality/sessions.mjs` }), [711]);
  assert.deepEqual(worksIn('Grep', { pattern: 'x', path: `/home/a/solution/${OLD_WORKTREE_PREFIX}711/tools` }), [711]);
  assert.deepEqual(worksIn('Write', { file_path: '/tmp/scratch/brief.md', content: `cd /home/a/solution/${OLD_WORKTREE_PREFIX}707` }), []);
  assert.deepEqual([agentOf('/p/s/subagents/agent-a94ff.jsonl'), agentOf('/p/s.jsonl')], ['a94ff', null]);
  assert.deepEqual([isIsolated(LANE_CWD), isIsolated(`${LANE_CWD}/apps`), isIsolated(`/home/a/solution/${OLD_WORKTREE_PREFIX}711`)], [true, true, false]);
  assert.deepEqual([describedCar('Lane A: car #711 Train Guard fields'), describedCar('Lane 2: car #548 flaky smoke test'), describedCar('Review cars #711 and #712'), describedCar(null)], [711, 548, null, null]);
});

test("a lane's car: the conductor's word and the lane's own work", () => {
  assert.deepEqual(laneCar({ description: 'Lane A: car #711 x', works: [711] }), { issue: 711, candidates: [711] });
  assert.deepEqual(laneCar({ description: 'Lane A: car #711 x', works: [] }), { issue: 711, candidates: [711] });
  assert.deepEqual(laneCar({ description: 'Lane A: car #711 x', works: [711, 707] }), { issue: 711, candidates: [711] });
  assert.deepEqual(laneCar({ description: 'Lane A: car #711 x', works: [704] }), { issue: null, candidates: [711, 704] });
  assert.deepEqual(laneCar({ works: [662] }), { issue: 662, candidates: [662] });
  assert.deepEqual(laneCar({ works: [662, 685] }), { issue: null, candidates: [662, 685] });
  assert.deepEqual(laneCar({ works: [] }), { issue: null, candidates: [] });
});

test("a lane's session cost reaches its car, and an unmapped one leaves it unknown", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanes-'));
  const sub = path.join(dir, 'p', 's1', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(dir, 'p', 's1.jsonl'), [said({ id: 'req_c1', cwd: `/home/a/solution/${OLD_WORKTREE_PREFIX}711` }), said({ id: 'req_c2', cwd: '/home/a/solution/example-repo' })].join('\n'));
  const laneA = [
    said({ id: 'req_a1', tools: [['Bash', { command: `git worktree add -b feat/711-x /home/a/solution/${OLD_WORKTREE_PREFIX}711 origin/train/0.5.2` }]] }),
    said({ id: 'req_a1', tools: [['Read', { file_path: `/home/a/solution/${OLD_WORKTREE_PREFIX}711/x.mjs` }]] }),
    said({ id: 'req_a2' }),
    said({ id: 'req_a3', tools: [['Write', { file_path: '/tmp/t.mjs', content: `cwd: '/home/a/solution/${OLD_WORKTREE_PREFIX}564'` }]] }),
    JSON.stringify({ type: 'user', cwd: LANE_CWD, message: { content: `cd /home/a/solution/${OLD_WORKTREE_PREFIX}707` } }),
    'not json',
  ];
  fs.writeFileSync(path.join(sub, 'agent-aaa.jsonl'), laneA.join('\n'));
  fs.writeFileSync(path.join(sub, 'agent-aaa.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Lane A: car #711 Train Guard fields' }));
  fs.writeFileSync(path.join(sub, 'agent-bbb.jsonl'), said({ id: 'req_b1', cwd: LANE_CWD.replace('aaa', 'bbb'), tools: [['Bash', { command: `cd /home/a/solution/${OLD_WORKTREE_PREFIX}704 && ls` }]] }));
  fs.writeFileSync(path.join(sub, 'agent-bbb.meta.json'), JSON.stringify({ description: 'Lane B: car #705 train signal' }));
  fs.writeFileSync(path.join(sub, 'agent-ccc.jsonl'), said({ id: 'req_x1', cwd: LANE_CWD.replace('aaa', 'ccc'), tools: [['Bash', { command: 'ls /tmp' }]] }));
  fs.writeFileSync(path.join(sub, 'agent-ddd.jsonl'), said({ id: 'req_d1', cwd: LANE_CWD.replace('aaa', 'ddd'), tools: [['Edit', { file_path: `/home/a/solution/${OLD_WORKTREE_PREFIX}662/CLAUDE.md` }]] }));
  fs.writeFileSync(path.join(sub, 'agent-eee.jsonl'), said({ id: 'req_e1', cwd: `/home/a/solution/${OLD_WORKTREE_PREFIX}564` }));
  fs.writeFileSync(path.join(sub, 'agent-fff.jsonl'), [said({ id: 'req_f1', cwd: LANE_CWD.replace('aaa', 'fff') }), said({ id: 'req_f2', cwd: `/home/a/solution/${OLD_WORKTREE_PREFIX}685/apps` })].join('\n'));
  fs.writeFileSync(path.join(sub, 'agent-fff.meta.json'), JSON.stringify({ description: 'Lane A: car #685 flags' }));
  fs.writeFileSync(path.join(sub, 'agent-ggg.jsonl'), [said({ id: 'req_g1', cwd: LANE_CWD.replace('aaa', 'ggg') }), said({ id: 'req_g2', cwd: `/home/a/solution/${OLD_WORKTREE_PREFIX}687` })].join('\n'));
  fs.writeFileSync(path.join(sub, 'agent-ggg.meta.json'), JSON.stringify({ description: 'Lane B: car #686 x' }));
  const cacheFile = path.join(dir, 'cache.json');
  for (const pass of ['read', 'cached']) {
    const by = await sessionUsage({ root: dir, cacheFile });
    const car = by.get(711);
    assert.deepEqual([car.requests, car.agents, car.unmapped], [4, 1, 0], pass);
    assert.ok(car.agentCostUsd > 0 && car.agentCostUsd < car.costUsd, pass);
    assert.equal(Math.round(car.agentCostUsd * 1e6), Math.round((3 * car.costUsd * 1e6) / 4), pass);
    assert.deepEqual([by.get(705).unmapped, by.get(705).requests, by.get(704).unmapped, by.get(704).requests], [1, 0, 1, 0], pass);
    assert.deepEqual([by.get(662).requests, by.get(564).requests, by.get(707), [...by.values()].reduce((s, v) => s + v.requests, 0)], [1, 1, undefined, 8], pass);
    const f = by.get(685);
    assert.deepEqual([f.requests, f.agents, Math.round(f.agentCostUsd * 1e6) === Math.round(f.costUsd * 1e6)], [2, 1, true], pass);
    assert.deepEqual([by.get(686).unmapped, by.get(687).unmapped, by.get(687).requests], [1, 1, 0], pass);
    assert.notEqual(costRow({ pr: 720, car: { car_issue: 711 }, session: car }).api_price_usd, null);
    assert.equal(costRow({ pr: 721, car: { car_issue: 705 }, session: by.get(705) }).api_price_usd, null);
    assert.equal(costRow({ pr: 721, car: { car_issue: 705 }, session: by.get(705) }).session_cost_usd, null);
    assert.equal(manualCarValues({ session: { ...by.get(704), requests: 3 } })['API price (USD)'], null);
  }
  const read = readAgentLines(laneA);
  assert.deepEqual([read.entries.length, read.agent.isolated, read.agent.works], [4, true, [711]]);
});

const MERGE = 'a'.repeat(40);
const RELEASE = {
  number: 703,
  title: 'v0.5.1.0 train: Watchlist (#504)',
  state: 'MERGED',
  headRefName: 'train/0.5.1',
  baseRefName: 'main',
  createdAt: '2026-10-09T12:44:48Z',
  mergedAt: '2026-10-09T12:55:54Z',
  mergeCommit: { oid: MERGE },
  closingIssuesReferences: { nodes: [] },
  namedIssue: { number: 504, createdAt: '2026-10-05T10:00:00Z' },
};
const cf = (project, completed, extra = {}) => ({ app: { slug: 'cloudflare-workers-and-pages' }, name: `Cloudflare Pages: ${project}`, status: 'completed', conclusion: 'success', completed_at: completed, details_url: `https://dash.cloudflare.com/${project}/${completed}`, ...extra });
// On 99f6f893 the latest acme-app run is a later train branch's preview: the first one is production.
const RUNS = [cf('acme-app', '2026-10-09T14:30:20Z'), cf('acme-site', '2026-10-09T14:29:01Z'), cf('acme-app', null, { status: 'in_progress', conclusion: null }), cf('acme-app', '2026-10-09T12:58:04Z'), cf('acme-site', '2026-10-09T12:56:28Z'), { app: { slug: 'github-actions' }, name: 'x', status: 'completed', conclusion: 'success', completed_at: '2026-10-09T12:00:00Z' }];
const PR = (number, branch, createdAt, closes = []) => ({ number, title: `car ${number}`, headRefName: branch, createdAt, closingIssuesReferences: { nodes: closes.map((n) => ({ number: n, parent: { number: 504 } })) } });
const BRANCH_PRS = [PR(648, 'fix/548-flake', '2026-10-09T03:17:50Z', [548]), PR(650, 'feat/500-data', '2026-10-09T03:31:43Z'), PR(661, 'feat/500-data-fix', '2026-10-09T05:00:00Z', [500]), PR(690, 'chore/merge-main', '2026-10-09T06:00:00Z')];

const ghStub = (calls, { runs = RUNS } = {}) => (args) => {
  calls.push(args);
  if (args[1] === 'graphql' && args.includes('base=train/0.5.1')) return { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: BRANCH_PRS } } } };
  if (/\/commits\/a+\/check-runs\?per_page=100&filter=all$/.test(args[1])) return { check_runs: runs };
  throw new Error(`unexpected gh ${args.join(' ')}`);
};
const opened = { 648: '2026-10-09T03:17:50Z', 650: '2026-10-09T03:31:43Z', 661: '2026-10-09T05:00:00Z' };
const readCarStub = async (n) => ({ car: { pr: n, car_issue: n === 648 ? 548 : 500, opened_at: opened[n] }, events: [{ event_id: `${n}:pr_opened`, stage: 'pr_opened', ts: opened[n] }], reviews: [], tests: [] });

test('a train release is a PR from a train branch, naming its train', () => {
  assert.equal(releasedTrain({ branch: 'train/0.5.1', car_issue: 504 }), 504);
  assert.equal(releasedTrain({ branch: 'feat/548-flake', car_issue: 548 }), null);
  assert.equal(releasedTrain({ branch: 'train/0.5.1', car_issue: null }), null);
  assert.equal(releasedTrain(undefined), null);
  // The first successful run per project, not GitHub's latest (a later preview of the same commit).
  assert.deepEqual(firstLive(RUNS, MERGE).map((l) => [l.project, l.ts, l.head]), [
    ['acme-app', '2026-10-09T12:58:04Z', MERGE],
    ['acme-site', '2026-10-09T12:56:28Z', MERGE],
  ]);
  const { prs, newest, others } = trainCars([{ pr: 648, issue: 548, opened: '2026-10-09T03:00:00Z' }, { pr: 650, issue: 500, opened: '2026-10-09T03:30:00Z' }, { pr: 661, issue: 500, opened: '2026-10-09T05:00:00Z' }, { pr: 690, issue: null }], [548, 500]);
  assert.deepEqual([prs.map((p) => p.pr), newest.map((p) => p.pr), others.map((p) => p.pr)], [[648, 650, 661], [648, 661], [690]]);
  const rows = carLiveRows({ prs: [{ pr: 648, branch: 'fix/548-flake' }], live: firstLive(RUNS, MERGE), recordedAt: '2026-10-09T16:00:00.000Z' });
  assert.deepEqual(rows.map((r) => [r.event_id, r.stage, r.pr, r.detail, r.ts, r.head]), [
    ['648:live:acme-app', 'live', 648, `acme-app${PRODUCTION_MARK}`, '2026-10-09T12:58:04.000Z', MERGE],
    ['648:live:acme-site', 'live', 648, 'acme-site', '2026-10-09T12:56:28.000Z', MERGE],
  ]);
  const values = carFields({ car: { pr: 648, opened_at: '2026-10-09T03:17:50Z' }, events: [{ stage: 'pr_opened', ts: '2026-10-09T03:17:50Z' }, ...rows] });
  assert.deepEqual([values['PR to live (min)'], values.Live], [580, '2026-10-09']);
});

test("a train's release stamps every car live, and fills their fields", async () => {
  for (const post of [false, true]) {
    const calls = [];
    const wrote = [];
    const filled = [];
    const statuses = [];
    const logs = [];
    const r = await stampTrainCars(703, {
      post,
      gh: ghStub(calls),
      fetchImpl: () => ({ node: RELEASE, checkRuns: [] }),
      subsImpl: (train) => (assert.equal(train, 504), { issues: [{ number: 548 }, { number: 500 }, { number: 502 }] }),
      recordImpl: async (t) => (wrote.push(t), { ok: true }),
      readCarImpl: readCarStub,
      fieldsImpl: async (pr, opts) => {
        const d = await opts.readCarImpl(pr, { token: opts.token });
        filled.push({ pr, post: opts.post });
        return { ok: true, values: carFields(d), issue: d.car.car_issue };
      },
      sessionsImpl: async () => new Map([[548, { requests: 3, costUsd: 4.93, agentCostUsd: 4.87, agents: 1, unmapped: 0, unpriced: 0 }]]),
      statusImpl: async (train, o) => statuses.push([train, o.post]),
      token: 't',
      sleep: () => {},
      log: (l) => logs.push(l),
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.train, 504);
    assert.deepEqual([...new Set(r.rows.map((x) => x.pr))], [648, 650, 661]);
    assert.equal(r.rows.length, 6);
    assert.deepEqual(r.others.map((o) => o.pr), [690]);
    assert.deepEqual(filled.map((f) => f.pr), [648, 661]);
    assert.deepEqual(r.cars.map((c) => [c.issue, c.values['PR to live (min)'], c.values.Live, c.values.Version]), [
      [548, 580, '2026-10-09', '0.5.1.0'],
      [500, 478, '2026-10-09', '0.5.1.0'],
    ]);
    assert.ok(logs.some((l) => /#548 \(PR #648\): 2026-10-09, version 0\.5\.1\.0, PR to live 580 min; session \$4\.93 \(lanes 1, \$4\.87\)/.test(l)), logs.join('\n'));
    assert.deepEqual(wrote.length, post ? 1 : 0);
    if (post) assert.equal(wrote[0].car_events.length, 6);
    assert.deepEqual(statuses, post ? [[504, true]] : []);
  }
});

test('nothing is stamped before the release is live, or for any other PR', async () => {
  const quiet = { recordImpl: async () => assert.fail('no write'), statusImpl: async () => assert.fail('no status'), sleep: () => {}, log: () => {}, token: 't' };
  const car = await stampTrainCars(648, { ...quiet, fetchImpl: () => ({ node: { ...RELEASE, number: 648, title: 'car (#548)', headRefName: 'fix/548-flake', namedIssue: { number: 548 } } }), gh: () => assert.fail('no gh') });
  assert.deepEqual([car.ok, car.train, car.rows.length], [true, null, 0]);
  const calls = [];
  const early = await stampTrainCars(703, { ...quiet, gh: ghStub(calls, { runs: [] }), fetchImpl: () => ({ node: RELEASE }), subsImpl: () => assert.fail('not read') });
  assert.equal(early.ok, false);
  assert.match(early.error, /not gone live/);
  const seen = [];
  const verified = await stampTrainCars(703, {
    ...quiet,
    recordImpl: async (t) => (seen.push(...t.car_events), { ok: true }),
    statusImpl: async () => {},
    post: true,
    fallbackTs: '2026-10-09T13:00:00.000Z',
    gh: ghStub([], { runs: [] }),
    fetchImpl: () => ({ node: RELEASE }),
    subsImpl: () => ({ issues: [{ number: 548 }] }),
    readCarImpl: readCarStub,
    fieldsImpl: async () => ({ ok: true, values: {} }),
    sessionsImpl: async () => new Map(),
  });
  assert.equal(verified.ok, true);
  assert.deepEqual(seen.map((e) => [e.event_id, e.ts]), [['648:live:acme-app', '2026-10-09T13:00:00.000Z']]);
  const broken = await stampTrainCars(703, { ...quiet, fetchImpl: () => assert.fail('GitHub down') });
  assert.equal(broken.ok, false);
});
