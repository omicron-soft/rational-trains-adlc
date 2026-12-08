// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { compare, readings } from '../../quality/effort-check.mjs';
import { agentRan, describedCar, developerRan, developerRuns, isSessionId, onlyValue, subagentFiles, turnsSaid } from '../../quality/sessions.mjs';
import { syncPr } from '../../quality/sync.mjs';

const SESSION = '2e3a4657-4f78-4da8-900e-11162bb9ec28';
const OTHER = '9e7f9f77-c854-45ec-a415-a2ef19074ff8';
const LANE_CWD = '/home/a/solution/repo/.claude/worktrees/agent-a1';

const turn = ({ effort, model = 'claude-opus-5-5', id, cwd = LANE_CWD, tool = null }) =>
  JSON.stringify({
    type: 'assistant',
    cwd,
    sessionId: SESSION,
    requestId: id,
    perTurnEffort: effort,
    message: { id: `msg_${id}`, model, content: tool ? [{ type: 'tool_use', name: 'Bash', input: { command: tool } }] : [{ type: 'text', text: 'x' }], usage: { input_tokens: 1, output_tokens: 1 } },
  });

function projects(lanes) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'effort-1046-'));
  const slug = path.join(root, '-home-a-solution-repo');
  fs.mkdirSync(slug, { recursive: true });
  fs.writeFileSync(path.join(slug, `${SESSION}.jsonl`), [turn({ effort: 'medium', id: 'c1', cwd: '/home/a/solution/repo' }), turn({ effort: 'medium', id: 'c2', cwd: '/home/a/solution/repo' })].join('\n'));
  for (const [session, id, description, lines] of lanes) {
    const dir = path.join(slug, session, 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `agent-${id}.jsonl`), `${lines.join('\n')}\n`);
    fs.writeFileSync(path.join(dir, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description, effort: 'ignored: the turns say what ran' }));
  }
  return root;
}

const CONDUCTOR_ENV = { CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_EFFORT: 'medium', AI_AGENT: 'claude-code_2-1-301_agent', CLAUDE_CODE_SUBAGENT_MODEL: 'claude-opus-5-5' };

test('#1046 a parent environment of medium and a child that ran xhigh records xhigh', () => {
  const root = projects([
    [SESSION, 'a1', 'Car #989 developer lane', [turn({ effort: 'xhigh', id: 'r1' }), turn({ effort: 'xhigh', id: 'r1' }), turn({ effort: 'xhigh', id: 'r2', tool: 'git status' })]],
    [SESSION, 'a2', 'Car #1012 developer (lane 2)', [turn({ effort: 'high', id: 'r3' })]],
    [SESSION, 'a3', 'Car 2 #1037 developer', [turn({ effort: 'low', id: 'r4' })]],
    [OTHER, 'a4', 'Car #1013 developer', [turn({ effort: 'high', id: 'r5' })]],
  ]);
  try {
    assert.deepEqual(developerRan({ env: CONDUCTOR_ENV, car: 989, root }), { developerEffort: 'xhigh', developerModel: 'claude-opus-5-5', effortTurns: 'xhigh 2' });
    assert.deepEqual(developerRan({ env: CONDUCTOR_ENV, car: 1012, root }), { developerEffort: 'high', developerModel: 'claude-opus-5-5', effortTurns: 'high 1' }, 'another lane of the same session');
    assert.deepEqual(developerRan({ env: CONDUCTOR_ENV, car: 1037, root }), { developerEffort: 'low', developerModel: 'claude-opus-5-5', effortTurns: 'low 1' }, "cart #1043's \"Car 2 #1037\"");
    assert.equal(developerRan({ env: CONDUCTOR_ENV, car: 1013, root }), null, "another session's lane is not this session's");
    assert.equal(developerRan({ env: CONDUCTOR_ENV, car: 4242, root }), null, 'a car with no transcript');
    assert.equal(developerRan({ env: { ...CONDUCTOR_ENV, CLAUDE_CODE_SESSION_ID: undefined }, car: 989, root }), null, 'not run in a session');
    assert.equal(developerRan({ env: { ...CONDUCTOR_ENV, CLAUDE_CODE_SESSION_ID: '../../etc' }, car: 989, root }), null, 'a session id is a UUID or nothing');
    assert.equal(developerRan({ env: CONDUCTOR_ENV, car: null, root }), null, 'a PR with no car');
    const all = developerRuns({ root });
    assert.deepEqual([...all.keys()].sort((a, b) => a - b), [989, 1012, 1013, 1037]);
    assert.deepEqual(all.get(989).efforts, { xhigh: 2 }, 'one API request logged as two lines is one turn');
    assert.equal(subagentFiles({ root, session: SESSION }).length, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('#1046 turns that disagree record nothing, and a lane is its own car', () => {
  const root = projects([
    [SESSION, 'b1', 'Car #946 developer', [turn({ effort: 'high', id: 's1' }), turn({ effort: 'high', id: 's2', model: '<synthetic>' })]],
    [SESSION, 'b2', 'Fix car #946 developer', [turn({ effort: 'medium', id: 's3' })]],
    [SESSION, 'b3', 'Car #947 developer', [turn({ effort: 'high', id: 's4', tool: 'cd /home/a/solution/acme-wt-948 && git status' })]],
  ]);
  try {
    assert.deepEqual(developerRan({ env: CONDUCTOR_ENV, car: 946, root }), { developerEffort: null, developerModel: 'claude-opus-5-5', effortTurns: 'high 2, medium 1' });
    assert.equal(developerRan({ env: CONDUCTOR_ENV, car: 947, root }), null, 'named #947, worked only in #948: unmapped');
    assert.equal(developerRan({ env: CONDUCTOR_ENV, car: 948, root }), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.deepEqual(agentRan([turn({ effort: 'Max', id: 'x' }), turn({ effort: 'max', id: 'y', model: '<synthetic>' }), 'not json', '']), { works: [], efforts: { max: 1 }, models: { 'claude-opus-5-5': 1 } }, 'Max is no level; <synthetic> is no model');
  assert.deepEqual([onlyValue({}), onlyValue({ high: 3 }), onlyValue({ high: 3, xhigh: 1 }), onlyValue(null)], [null, 'high', null, null]);
  assert.deepEqual([turnsSaid({ medium: 37, xhigh: 120 }), turnsSaid({ low: 1, high: 1 }), turnsSaid({}), turnsSaid(null)], ['xhigh 120, medium 37', 'high 1, low 1', null, null]);
  assert.deepEqual([isSessionId(SESSION), isSessionId(`${SESSION}/..`), isSessionId('')], [true, false, false]);
  assert.deepEqual([describedCar('Car 2 #1037 developer'), describedCar('Fix car #1127 developer'), describedCar('Car #1114 developer (lane 1)'), describedCar('car 2 of train #1093'), describedCar('Review cars #711 and #712')], [1037, 1127, 1114, null, null]);
});

const gh = (state) => (args) => {
  if (args[0] === 'repo') return { owner: { login: 'example-owner' }, name: 'example-repo' };
  if (args[0] === 'api' && args[1] === 'graphql') {
    return {
      data: {
        repository: {
          pullRequest: {
            number: 1028,
            title: 'feat: settings on the issue (#989)',
            state,
            url: 'https://github.com/example-owner/example-repo/pull/1028',
            createdAt: '2026-10-15T05:00:00Z',
            mergedAt: state === 'MERGED' ? '2026-10-15T06:28:51Z' : null,
            headRefName: 'feat/989-settings-on-the-issue',
            headRefOid: '1a70377b0123456789abcdef0123456789abcdef',
            mergeCommit: null,
            closingIssuesReferences: { nodes: [{ number: 989, url: 'https://github.com/example-owner/example-repo/issues/989', createdAt: '2026-10-14T20:00:00Z', body: '**Developer effort:** xhigh', parent: { number: 988, body: '' } }] },
            commits: { nodes: [] },
          },
        },
      },
    };
  }
  return { check_runs: [] };
};

test("#1046 sync.mjs writes the developer's level from its transcript, never the environment", async () => {
  const asked = [];
  const written = [];
  const recordImpl = async (rows) => (written.push(rows.cars[0]), { ok: true });
  const ranImpl = ({ env, car }) => (asked.push([env.CLAUDE_CODE_SESSION_ID, car]), { developerEffort: 'xhigh', developerModel: 'claude-opus-5-5', effortTurns: 'xhigh 237' });
  const merged = await syncPr(1028, { gh: gh('MERGED'), recordImpl, env: CONDUCTOR_ENV, defaultsImpl: async () => null, ranImpl });
  assert.equal(merged.ok, true);
  assert.deepEqual(asked, [[SESSION, 989]]);
  assert.deepEqual([written[0].developer_effort, written[0].developer_model, written[0].developer_effort_turns, written[0].set_developer_effort], ['xhigh', 'claude-opus-5-5', 'xhigh 237', 'xhigh']);
  const failing = await syncPr(1028, { gh: gh('OPEN'), recordImpl, env: CONDUCTOR_ENV, defaultsImpl: async () => null, ranImpl: () => { throw new Error('EACCES'); } });
  assert.equal(failing.ok, true, 'the row is written all the same');
  assert.deepEqual([written[1].developer_effort, written[1].developer_model, written[1].developer_effort_turns], [null, null, null]);
  await syncPr(1028, { gh: gh('OPEN'), recordImpl, env: { CLAUDE_EFFORT: 'medium' }, defaultsImpl: async () => null });
  assert.deepEqual([written[2].developer_effort, written[2].developer_model], [null, null]);
});

test("#1046 #988's rows: the value written while the PR was open, checked against the logs", () => {
  const row = (pr, car, at, merged, effort, turns = null) => ({ pr: String(pr), car_issue: String(car), recorded_at: at, merged_at: merged, developer_effort: effort, developer_effort_turns: turns });
  const rows = [
    row(1028, 989, '2026-10-15 06:31:12', '2026-10-15 06:28:51', 'medium'),
    row(1028, 989, '2026-10-15 06:17:32', null, 'xhigh'),
    row(1030, 1012, '2026-10-15 07:09:04', null, 'high'),
    row(1030, 1012, '2026-10-15 07:18:10', '2026-10-15 07:15:48', 'medium'),
    row(1035, 1033, '2026-10-15 09:35:54', null, 'medium'),
    row(1035, 1033, '2026-10-15 09:43:47', '2026-10-15 09:41:50', 'medium'),
    row(1045, 988, '2026-10-15 11:12:21', '2026-10-15 11:10:28', 'medium'),
    row(1050, 945, '2026-10-15 13:53:35', null, 'high'),
    row(1051, 1049, '2026-10-15 14:48:14', null, 'medium'),
  ];
  const list = readings(rows);
  assert.deepEqual(list.map((p) => [p.pr, p.served, p.before]), [[1028, 'xhigh', 'medium'], [1030, 'high', 'medium'], [1035, 'medium', 'medium'], [1045, null, 'medium'], [1050, 'high', 'high'], [1051, 'medium', 'medium']]);
  const runs = new Map([
    [989, { efforts: { xhigh: 237 } }],
    [1012, { efforts: { high: 141 } }],
    [1033, { efforts: { medium: 37 } }],
    [988, { efforts: { high: 36 } }],
    [945, { efforts: { high: 10, medium: 2 } }],
  ]);
  assert.deepEqual(compare(list, runs).map((r) => [r.pr, r.verdict]), [[1028, 'agrees'], [1030, 'agrees'], [1035, 'agrees'], [1045, 'not served'], [1050, 'mixed log'], [1051, 'no log']]);
  assert.equal(compare(readings([row(1, 2, 'a', null, 'high')]), new Map([[2, { efforts: { xhigh: 1 } }]]))[0].verdict, 'differs');
  // As the warehouse's REST answer gives them: epoch seconds in E-notation, trailing zeros cut. As text,
  // 1.76000000123E9 sorts before the earlier 1.7600000012E9; in time it is after it.
  const rest = readings([row(7, 8, '1.76000000123E9', null, 'xhigh'), row(7, 8, '1.7600000012E9', null, 'medium'), row(7, 8, '1.7600001E9', '', 'low')]);
  assert.deepEqual([rest[0].served, rest[0].before], ['low', 'low'], 'an empty merged_at is an open PR\'s');
  assert.deepEqual(readings([row(7, 8, '1.76000000123E9', null, 'xhigh'), row(7, 8, '1.7600000012E9', null, 'medium')])[0].served, 'xhigh');
  const fixLane = readings([row(9, 10, '1.7600000E9', null, 'xhigh', 'xhigh 10'), row(9, 10, '1.7600001E9', null, null, 'xhigh 10, medium 3'), row(9, 10, '1.7600002E9', null, null), row(9, 10, '1.7600003E9', '1.7600002E9', 'xhigh', 'xhigh 10')]);
  assert.deepEqual([fixLane[0].served, fixLane[0].before], [null, 'xhigh']);
  assert.equal(readings([row(9, 10, '1.7600000E9', null, 'medium'), row(9, 10, '1.7600001E9', null, 'high', 'high 5')])[0].served, 'high', 'a reading over a value from before #1046');
});
