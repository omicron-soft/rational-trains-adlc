import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, ENV_FILE, isDeployment, loadSettings, RESERVED_DEPLOYMENTS } from '../../lib/settings.mjs';
import { OLD_PRODUCT_LABEL, OLD_WORKTREE_PREFIX } from '../../lib/product.mjs';
import { OLD_CACHES } from '../../lib/files.mjs';
import { agentRan, cacheFileOf, developerRan, developerRuns, entryOf, isForeign, issueOf, laneCar, readAgentLines, sessionUsage, worksIn, worktreePrefix } from '../../quality/sessions.mjs';
import { costRow } from '../../quality/project-fields.mjs';
import { append } from '../../quality/journal.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

// Their transcripts are the first product's, whose prefix its product declares (the 0.8.0 update pins it, #1973).
process.env.RT_WORKTREE_PREFIX = OLD_WORKTREE_PREFIX;

const root = productRoot();
const D = 'rational-delivery';
// The named deployment's own prefix, its RT_WORKTREE_PREFIX unset (the lanes' environment declares the first product's, #1973).
const RD = worktreePrefix(D, null);
const OTHER = 'example-owner/rational-delivery';
const HOME = '/home/dev/solution';
const CHECKOUT = `${HOME}/checkout`;
const LANE_CWD = `${CHECKOUT}/.claude/worktrees/agent-aaa`;
const USAGE = { input_tokens: 2, cache_read_input_tokens: 1000, output_tokens: 100 };
const said = ({ id, cwd = LANE_CWD, tools = [] }) =>
  JSON.stringify({ type: 'assistant', cwd, requestId: id, timestamp: '2026-10-25T10:00:00Z', perTurnEffort: 'high', message: { model: 'claude-opus-5-5', usage: USAGE, content: tools.map(([name, input], i) => ({ type: 'tool_use', id: `t${i}`, name, input })) } });

const OLD = OLD_WORKTREE_PREFIX;
const [RESERVED] = RESERVED_DEPLOYMENTS;
const issueBefore = (cwd) => {
  const m = String(cwd ?? '').match(new RegExp(`/${OLD}(\\d+)[a-z]?(?:/|$)`));
  return m ? Number(m[1]) : null;
};

const RECORDED = [
  `${HOME}/${OLD}564`,
  `${HOME}/${OLD}560b`,
  `${HOME}/${OLD}560b/apps/web`,
  `${HOME}/${OLD}1644/rational-trains/quality/sessions.mjs`,
  `${HOME}/${OLD}0`,
  `${HOME}/${OLD}abc`,
  `${HOME}/${OLD}12ab`,
  `${HOME}/${OLD}1644-copy`,
  `${HOME}/${OLD}groom-2026-10-24`,
  `${HOME}/${OLD}polish-2026-10-20/apps`,
  `${HOME}/${OLD_PRODUCT_LABEL}-marketing`,
  `${HOME}/${OLD_PRODUCT_LABEL}-page-header`,
  CHECKOUT,
  LANE_CWD,
  `${CHECKOUT}/.claude/worktrees/${OLD}1534`,
  `../${OLD}707`,
  `${OLD}708`,
  '/tmp/rt-1644/x.json',
  `/home/dev/.cache/${OLD_CACHES.reviews}/sonnet-1650/checkout`,
  `${HOME}/${OLD}711/x/${OLD}712`,
  '',
  null,
];

// protects: [2083-05c27a] the first product's old prefix and reserved name read through OLD_WORKTREE_PREFIX and RESERVED_DEPLOYMENTS, never a literal
test("#1644 unset, the first product's prefix declared (#1973): every recorded path is the same car as before, and the names are unchanged", () => {
  assert.equal(worktreePrefix(null), OLD);
  assert.equal(OLD, `${OLD_PRODUCT_LABEL}-wt-`);
  for (const p of RECORDED) {
    assert.equal(issueOf(p), issueBefore(p), String(p));
    assert.equal(issueOf(p, worktreePrefix(null)), issueBefore(p), String(p));
    assert.equal(isForeign(p), false, `${p} is no other deployment's`);
  }
  // And beyond the recorded shapes: 5,000 paths built from the pieces a worktree path is made of, a fixed seed.
  const pieces = [OLD, OLD, 'rational-delivery-wt-', '-wt-', '5', '560', '0', 'b', 'ab', '-', 'x', '.', OLD_PRODUCT_LABEL];
  let seed = 1644;
  const next = (n) => Math.floor((seed = (seed * 1103515245 + 12345) % 2147483648) / 65536) % n;
  let cars = 0;
  for (let k = 0; k < 5000; k += 1) {
    const segments = Array.from({ length: 1 + next(4) }, () => Array.from({ length: 1 + next(3) }, () => pieces[next(pieces.length)]).join(''));
    const p = `${k % 3 ? '/' : ''}${segments.join('/')}`;
    assert.equal(issueOf(p), issueBefore(p), p);
    if (issueBefore(p) != null) cars += 1;
  }
  assert.ok(cars > 100, `the generated paths hold cars (${cars})`);
  assert.equal(path.basename(cacheFileOf(null)), 'session-usage.json');
  assert.equal(path.basename(path.dirname(cacheFileOf(null))), 'rt-quality');
  for (const p of RECORDED.filter((x) => typeof x === 'string' && x)) {
    const before = issueBefore(p) ? [issueBefore(p)] : [];
    assert.deepEqual(worksIn('Bash', { command: `cd ${p} && git status` }), before, p);
    assert.deepEqual(worksIn('Read', { file_path: p }), before, p);
    assert.deepEqual(worksIn('Bash', { command: `git worktree add -b feat/1-x ${p} origin/main` }), before, p);
  }
  const lane = readAgentLines([said({ id: 'r1', tools: [['Bash', { command: `cd ${HOME}/${OLD}711 && ls` }]] })]);
  assert.deepEqual(lane.agent, { isolated: true, works: [711] });
  assert.deepEqual(Object.keys(agentRan([said({ id: 'r1' })])), ['works', 'efforts', 'models']);
});

test('#1644 the prefix follows RT_DEPLOYMENT, and a refused name is never the first deployment', () => {
  const [was, declared] = [process.env.RT_DEPLOYMENT, process.env.RT_WORKTREE_PREFIX];
  try {
    delete process.env.RT_DEPLOYMENT;
    assert.equal(worktreePrefix(), OLD);
    delete process.env.RT_WORKTREE_PREFIX;
    assert.equal(worktreePrefix(), 'first-wt-');
    process.env.RT_DEPLOYMENT = D;
    assert.equal(worktreePrefix(), 'rational-delivery-wt-');
    process.env.RT_DEPLOYMENT = 'Not A Name';
    assert.throws(() => worktreePrefix(), (e) => e instanceof ConfigError && e.variable === 'RT_DEPLOYMENT');
  } finally {
    if (was == null) delete process.env.RT_DEPLOYMENT;
    else process.env.RT_DEPLOYMENT = was;
    process.env.RT_WORKTREE_PREFIX = declared;
  }
  assert.equal(worktreePrefix(D, null), 'rational-delivery-wt-');
  assert.throws(() => worktreePrefix('../x', null), (e) => e instanceof ConfigError && e.variable === 'RT_DEPLOYMENT');
  assert.equal(path.relative(path.dirname(path.dirname(cacheFileOf(D))), cacheFileOf(D)), path.join('rt-quality-rational-delivery', 'session-usage.json'));
});

test('#1674 RT_DEPLOYMENT set to the first product\'s old name is reserved: refused by the loader and by worktreePrefix', () => {
  assert.equal(isDeployment(RESERVED), false);
  assert.equal(isDeployment(`${RESERVED}-two`), true, 'only the bare name is reserved');
  assert.throws(() => worktreePrefix(RESERVED, null), (e) => e instanceof ConfigError && e.variable === 'RT_DEPLOYMENT' && /never a reserved one/.test(e.message));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1674-'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, ENV_FILE), `RT_DEPLOYMENT=${RESERVED}\n`);
  const settings = loadSettings({ env: {}, root: dir, repoRoot: dir, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null } });
  assert.throws(() => settings.get('deployment'), (e) => e instanceof ConfigError && e.variable === 'RT_DEPLOYMENT' && new RegExp(`never ${RESERVED}\\b`).test(e.message));
});

test("#1644 set: a deployment's worktree is its car, never the first product's", () => {
  const prefix = worktreePrefix(D, null);
  const theirs = `${HOME}/rational-delivery-wt-5/apps`;
  const ours = `${HOME}/${OLD}5`;
  assert.deepEqual([issueOf(theirs, prefix), issueOf(theirs), issueOf(ours, prefix), issueOf(ours)], [5, null, null, 5]);
  assert.deepEqual([isForeign(theirs), isForeign(theirs, prefix), isForeign(ours), isForeign(ours, prefix)], [true, false, false, true]);
  // A name that ends in the first product's prefix is still another deployment's (the prefix is a whole path segment's start).
  assert.deepEqual([issueOf(`${HOME}/x-${OLD}5`), isForeign(`${HOME}/x-${OLD}5`)], [null, true]);
  assert.deepEqual(worksIn('Bash', { command: `git worktree add -b feat/5-x ${HOME}/rational-delivery-wt-5 origin/main` }, prefix), [5]);
  assert.deepEqual(worksIn('Bash', { command: `git worktree add -b feat/5-x ${HOME}/rational-delivery-wt-5 origin/main` }), []);
  const line = said({ id: 'r1', cwd: `${HOME}/rational-delivery-wt-5` });
  assert.equal(entryOf(line), null);
  assert.equal(entryOf(line, prefix).i, 5);
  assert.equal(entryOf(said({ id: 'r2', cwd: ours }), prefix), null);
  assert.deepEqual(laneCar({ description: 'Lane 1: car #5 x', works: [], foreign: true }), { issue: null, candidates: [] });
  assert.deepEqual(laneCar({ works: [], foreign: true }), { issue: null, candidates: [] });
  assert.deepEqual(laneCar({ description: 'Lane 1: car #5 x', works: [5], foreign: true }), { issue: 5, candidates: [5] });
});

function machine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-1644-'));
  const sub = path.join(dir, 'p', 's1', 'subagents');
  const subD = path.join(dir, 'q', 's2', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.mkdirSync(subD, { recursive: true });
  fs.writeFileSync(path.join(dir, 'p', 's1.jsonl'), [said({ id: 'first_c1', cwd: `${HOME}/${OLD}5` }), said({ id: 'first_c2', cwd: CHECKOUT })].join('\n'));
  fs.writeFileSync(path.join(sub, 'agent-r5.jsonl'), [said({ id: 'first_l1', tools: [['Bash', { command: `git fetch -q origin && git worktree add -b feat/5-x ${HOME}/${OLD}5 origin/train/0.5.34` }]] }), said({ id: 'first_l2' })].join('\n'));
  fs.writeFileSync(path.join(sub, 'agent-r5.meta.json'), JSON.stringify({ description: 'Lane 1: car #5 developer' }));
  const laneD = `${HOME}/rd-checkout/.claude/worktrees/agent-d5`;
  fs.writeFileSync(path.join(dir, 'q', 's2.jsonl'), said({ id: 'rd_c1', cwd: `${HOME}/rational-delivery-wt-5` }));
  fs.writeFileSync(path.join(subD, 'agent-d5.jsonl'), [said({ id: 'rd_l1', cwd: laneD, tools: [['Bash', { command: `git fetch -q origin && git worktree add -b feat/5-y ${HOME}/rational-delivery-wt-5 origin/main` }]] }), said({ id: 'rd_l2', cwd: laneD }), said({ id: 'rd_l3', cwd: laneD })].join('\n'));
  fs.writeFileSync(path.join(subD, 'agent-d5.meta.json'), JSON.stringify({ description: 'Lane 1: car #5 developer' }));
  fs.writeFileSync(path.join(subD, 'agent-d6.jsonl'), said({ id: 'rd_l4', cwd: laneD.replace('d5', 'd6'), tools: [['Edit', { file_path: `${HOME}/rational-delivery-wt-6/README.md` }]] }));
  fs.writeFileSync(path.join(subD, 'agent-d6.meta.json'), JSON.stringify({ description: 'Lane 2: car #6 developer' }));
  return dir;
}

test("#1644 one machine, two deployments: each car's cost is its own deployment's", async () => {
  const dir = machine();
  const cacheFile = path.join(dir, 'cache.json');
  const shared = path.join(dir, 'shared.json');
  for (const pass of ['read', 'cached']) {
    const first = await sessionUsage({ deployment: null, root: dir, cacheFile });
    assert.deepEqual([...first.keys()], [5], pass);
    assert.deepEqual([first.get(5).requests, first.get(5).agents, first.get(5).unmapped], [3, 1, 0], pass);
    const rd = await sessionUsage({ deployment: D, prefix: RD, root: dir, cacheFile: cacheFile.replace('cache', 'cache-rd') });
    assert.deepEqual([...rd.keys()].sort(), [5, 6], pass);
    assert.deepEqual([rd.get(5).requests, rd.get(5).agents, rd.get(5).unmapped, rd.get(6).requests], [4, 1, 0, 1], pass);
    assert.equal((await sessionUsage({ deployment: null, root: dir, cacheFile: shared })).get(5).requests, 3, pass);
    assert.equal((await sessionUsage({ deployment: D, prefix: RD, root: dir, cacheFile: shared })).get(5).requests, 4, pass);
  }
  const firstRuns = developerRuns({ root: dir, deployment: null });
  const rdRuns = developerRuns({ root: dir, deployment: D, prefix: RD });
  assert.deepEqual([...firstRuns.keys()], [5]);
  assert.deepEqual(firstRuns.get(5).files.map((f) => path.basename(f)), ['agent-r5.jsonl']);
  assert.deepEqual(rdRuns.get(5).files.map((f) => path.basename(f)), ['agent-d5.jsonl']);
  assert.deepEqual([rdRuns.get(5).efforts, rdRuns.get(6).efforts], [{ high: 3 }, { high: 1 }]);
});

test('#1644 developerRan reads the deployment from the env it is given', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-1644-env-'));
  const session = '11111111-2222-3333-4444-555555555555';
  const sub = path.join(dir, 'p', session, 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-r5.jsonl'), said({ id: 'r1', tools: [['Bash', { command: `cd ${HOME}/${OLD}5 && ls` }]] }));
  fs.writeFileSync(path.join(sub, 'agent-d5.jsonl'), [said({ id: 'd1', tools: [['Bash', { command: `cd ${HOME}/rational-delivery-wt-5 && ls` }]] }), said({ id: 'd2' })].join('\n'));
  const was = process.env.RT_DEPLOYMENT;
  try {
    process.env.RT_DEPLOYMENT = D;
    const ran = (env) => developerRan({ env: { CLAUDE_CODE_SESSION_ID: session, ...env }, car: 5, root: dir, describe: () => null });
    assert.equal(ran({ RT_WORKTREE_PREFIX: OLD_WORKTREE_PREFIX }).effortTurns, 'high 1', "no RT_DEPLOYMENT in the env given, the first product's prefix declared: its lane");
    assert.equal(ran({ RT_DEPLOYMENT: D }).effortTurns, 'high 2', "the deployment's own lane");
  } finally {
    if (was == null) delete process.env.RT_DEPLOYMENT;
    else process.env.RT_DEPLOYMENT = was;
  }
});

function warehouse() {
  const inserts = [];
  const fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'POST') {
      inserts.push(JSON.parse(init.body));
      return new Response('{}', { status: 200 });
    }
    return new Response(JSON.stringify({ schema: { fields: [{ name: 'repo', type: 'STRING', mode: 'NULLABLE' }] } }), { status: 200 });
  };
  return { inserts, fetchImpl };
}

test("#1644 a deployment's car_costs row carries its repository, stamped by the journal's writer", async () => {
  const dir = machine();
  const session = (await sessionUsage({ deployment: D, prefix: RD, root: dir, cacheFile: path.join(dir, 'c.json') })).get(5);
  const row = costRow({ pr: 12, car: { car_issue: 5 }, session, recordedAt: '2026-10-25T12:00:00.000Z' });
  assert.equal(Object.hasOwn(row, 'repo'), false);
  assert.equal(row.session_requests, 4);
  const set = warehouse();
  await append('car_costs', [row], { token: 't', fetchImpl: set.fetchImpl, project: 'example-project', dataset: 'example_dataset', repo: OTHER });
  assert.equal(set.inserts[0].rows[0].json.repo, OTHER);
  assert.equal(set.inserts[0].rows[0].json.session_requests, 4);
  const unset = warehouse();
  await append('car_costs', [row], { token: 't', fetchImpl: unset.fetchImpl, project: 'example-project', dataset: 'example_dataset', repo: null });
  assert.equal(Object.hasOwn(unset.inserts[0].rows[0].json, 'repo'), false);
});

const RULES = [`${systemPrefix()}instructions/trains.md`, `${systemPrefix()}instructions/release.md`, '.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md', 'docs/designs/train-lanes.md', 'docs/designs/quality-metrics.md'];

// protects: every rule names the deployment's prefix, and the installed texts never the first product's (#468)
test("#1644 every rule names the deployment's prefix, and an installed one never the first product's", () => {
  for (const file of RULES) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.ok(text.includes('<deployment>-wt-'), `${file} names the deployment's prefix`);
    if (!file.startsWith('docs/')) assert.ok(!text.includes(OLD), `${file} is installed, and names no product's worktree`);
  }
});
