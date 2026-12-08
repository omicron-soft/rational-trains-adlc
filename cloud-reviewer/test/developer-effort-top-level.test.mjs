import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { compare, readings } from '../../quality/effort-check.mjs';
import { developerRan, developerRuns, laneSessionFiles } from '../../quality/sessions.mjs';

const PREFIX = 'acme-wt-';
const HOME = '/home/a/solution';
const CONDUCTOR = '2e3a4657-4f78-4da8-900e-11162bb9ec28';
const ENV = { CLAUDE_CODE_SESSION_ID: CONDUCTOR, RT_WORKTREE_PREFIX: PREFIX };
const session = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const turn = ({ id, cwd, effort = 'high', model = 'claude-opus-5-5', command = null }) =>
  JSON.stringify({
    type: 'assistant',
    cwd,
    requestId: id,
    perTurnEffort: effort,
    message: { model, usage: { input_tokens: 1, output_tokens: 1 }, content: command ? [{ type: 'tool_use', name: 'Bash', input: { command } }] : [{ type: 'text', text: 'x' }] },
  });

const folderOf = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

function projects(sessions, lanes = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'effort-2109-'));
  for (const [start, id, lines] of sessions) {
    fs.mkdirSync(path.join(root, folderOf(start)), { recursive: true });
    fs.writeFileSync(path.join(root, folderOf(start), `${id}.jsonl`), `${lines.join('\n')}\n`);
  }
  for (const [agent, lines] of lanes) {
    const dir = path.join(root, folderOf(`${HOME}/acme`), CONDUCTOR, 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `agent-${agent}.jsonl`), `${lines.join('\n')}\n`);
  }
  return root;
}

const wt = (n, sub = '') => `${HOME}/${PREFIX}${n}${sub}`;

// protects: [2109-ad332c] a car built by a top-level session in its own worktree gets that session's effort and model, and the conductor's subagent still wins
test("[2109-ad332c] a top-level session that worked only in car 7's worktree gives car 7 its effort and model", () => {
  const root = projects(
    [
      [wt(7), session(1), [turn({ id: 'w1', cwd: wt(7) }), turn({ id: 'w1', cwd: wt(7) }), turn({ id: 'w2', cwd: wt(7, '/apps/web') })]],
      [`${HOME}/acme`, CONDUCTOR, [turn({ id: 'c1', cwd: `${HOME}/acme`, effort: 'medium' })]],
    ],
    [['l9', [turn({ id: 'a1', cwd: wt(9), effort: 'xhigh' })]]],
  );
  try {
    assert.deepEqual(developerRan({ env: ENV, car: 7, root, describe: () => null }), { developerEffort: 'high', developerModel: 'claude-opus-5-5', effortTurns: 'high 2' });
    assert.deepEqual(developerRan({ env: ENV, car: 9, root, describe: () => null }), { developerEffort: 'xhigh', developerModel: 'claude-opus-5-5', effortTurns: 'xhigh 1' });
    assert.equal(developerRan({ env: { ...ENV, CLAUDE_CODE_SESSION_ID: undefined }, car: 7, root }), null, 'not run in a session');
    assert.deepEqual(laneSessionFiles({ root, car: 7, prefix: PREFIX }).map((f) => path.basename(f)), [`${session(1)}.jsonl`]);
    assert.deepEqual(laneSessionFiles({ root, car: 8, prefix: PREFIX }), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  const both = projects([[wt(7), session(1), [turn({ id: 'w1', cwd: wt(7) })]]], [['l7', [turn({ id: 'a1', cwd: wt(7), effort: 'xhigh', model: 'claude-sonnet-5-5' })]]]);
  try {
    assert.deepEqual(developerRan({ env: ENV, car: 7, root: both, describe: () => null }), { developerEffort: 'xhigh', developerModel: 'claude-sonnet-5-5', effortTurns: 'xhigh 1' }, "the conductor's own lane wins");
  } finally {
    fs.rmSync(both, { recursive: true, force: true });
  }
});

// protects: the car's own top-level session ahead of its helpers, and another session's lane ahead of a top-level session (PR #2151 S1, S2, C1)
test("a car's own top-level session beats its helper subagent, and any session's lane for the car beats a top-level session", () => {
  const root = projects([[wt(7), session(1), [turn({ id: 'w1', cwd: wt(7) }), turn({ id: 'w2', cwd: wt(7) })]]]);
  const helpers = path.join(root, folderOf(wt(7)), session(1), 'subagents');
  fs.mkdirSync(helpers, { recursive: true });
  fs.writeFileSync(path.join(helpers, 'agent-h1.jsonl'), turn({ id: 'h1', cwd: wt(7), effort: 'low', model: 'claude-haiku-5-5' }));
  const earlier = path.join(root, folderOf(`${HOME}/acme`), session(9), 'subagents');
  fs.mkdirSync(earlier, { recursive: true });
  fs.writeFileSync(path.join(earlier, 'agent-e8.jsonl'), turn({ id: 'e1', cwd: wt(8), effort: 'xhigh' }));
  fs.mkdirSync(path.join(root, folderOf(wt(8))), { recursive: true });
  fs.writeFileSync(path.join(root, folderOf(wt(8)), `${session(2)}.jsonl`), turn({ id: 'v1', cwd: wt(8), effort: 'medium' }));
  try {
    const ran = (id, car) => developerRan({ env: { ...ENV, CLAUDE_CODE_SESSION_ID: id }, car, root, describe: () => null });
    assert.deepEqual(ran(session(1), 7), { developerEffort: 'high', developerModel: 'claude-opus-5-5', effortTurns: 'high 2' }, 'the developer syncs its own car');
    assert.deepEqual(ran(CONDUCTOR, 7), { developerEffort: 'high', developerModel: 'claude-opus-5-5', effortTurns: 'high 2' }, 'a conductor syncs it');
    assert.equal(ran(CONDUCTOR, 8), null, "car 8 was an earlier conductor's lane: a later look in its worktree is not its developer");
    assert.deepEqual(ran(session(9), 8).developerEffort, 'xhigh');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: [2109-d73211] a session that left the car's worktree, or ran in another deployment's, credits no car
test('[2109-d73211] a session in two worktrees, in the checkout too, or in another deployment\'s worktree gives no effort', () => {
  const root = projects([
    [wt(7), session(1), [turn({ id: 'x1', cwd: wt(7) }), turn({ id: 'x2', cwd: wt(8) })]],
    [wt(7), session(2), [turn({ id: 'y1', cwd: wt(7), command: `git -C ${wt(8)} status` })]],
    [wt(7), session(3), [turn({ id: 'z1', cwd: wt(7) }), turn({ id: 'z2', cwd: `${HOME}/acme` })]],
    [`${HOME}/x-acme-wt-7`, session(4), [turn({ id: 'f1', cwd: `${HOME}/x-acme-wt-7` })]],
    [`${HOME}/acme`, session(5), [turn({ id: 'p1', cwd: wt(7) })]],
    [wt(7), 'not-a-session', [turn({ id: 'n1', cwd: wt(7) })]],
  ]);
  try {
    for (const car of [7, 8]) assert.equal(developerRan({ env: ENV, car, root, describe: () => null }), null, `car ${car}`);
    assert.deepEqual(laneSessionFiles({ root, prefix: PREFIX }).map((f) => path.basename(f)), [`${session(2)}.jsonl`], 'its turns stayed in 7; its tool call in 8 is laneCar\'s to refuse');
    assert.deepEqual([...developerRuns({ root, prefix: PREFIX, describe: () => null }).keys()], []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: [2109-d0c802] effort-check reads a top-level run beside the subagents
test("[2109-d0c802] effort-check compares a top-level car's served effort with its session's turns", () => {
  const root = projects([[wt(7), session(1), [turn({ id: 'w1', cwd: wt(7) }), turn({ id: 'w2', cwd: wt(7) })]]]);
  try {
    const rows = [{ pr: '70', car_issue: '7', recorded_at: '2026-12-04 10:00:00', merged_at: null, developer_effort: 'high', developer_effort_turns: 'high 2' }];
    const [row] = compare(readings(rows), developerRuns({ root, prefix: PREFIX, describe: () => null }));
    assert.deepEqual([row.car, row.served, row.log, row.verdict], [7, 'high', 'high', 'agrees']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
