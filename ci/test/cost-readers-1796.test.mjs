import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { authorCost, authorSql, projectFields, readAuthorRuns } from '../../quality/project-fields.mjs';

const CAR = 9796;
const T = (hm) => `2026-11-28T${hm}:00.000Z`;
const car = { pr: 9801, car_issue: CAR, train_issue: null, branch: `fix/${CAR}-a`, merge_commit: null, opened_at: T('08:00') };
const gh = (args) => (args[0] === 'pr' ? JSON.stringify({ files: [], headRefName: car.branch, mergeCommit: null }) : args[0] === 'project' ? JSON.stringify({ fields: [] }) : JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [] } } } } }));
const UNMADE_TURNS = 'Not found: Table example-project:example_dataset.turn_usage_latest was not found in location US';

async function fields({ live = null, saved = null, turnsImpl = async () => [], authorImpl = async () => [] }) {
  const written = [];
  const said = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (said.push(String(s)), true);
  try {
    const result = await projectFields(9801, {
      post: true,
      gh,
      readCarImpl: async () => ({ car, events: [], reviews: [{ round: '1', source: 'car-report', cost_usd: '1' }], tests: [] }),
      queryImpl: async (sql) => (sql.includes('car_costs_latest') && sql.includes('pr = 9801') && saved ? [saved] : []),
      sessionsImpl: async () => new Map(live ? [[CAR, live]] : []),
      turnsImpl,
      authorImpl,
      recordImpl: async (t) => (written.push(...(t.car_costs ?? [])), { ok: true }),
      diffImpl: () => [],
      token: 't',
      startImpl: async () => null,
    });
    return { result, row: written[0], said };
  } finally {
    process.stderr.write = write;
  }
}

// protects: an unmade turn_usage_latest throwing away a car's whole cost row and board fields, or its unread turns read as $0
test("a car whose turns cannot be read keeps its cost row and board fields, its live session's cost unknown, said once", async () => {
  const live = { requests: 3, costUsd: 4, unpriced: 0, unmapped: 0, tokens: [1, 0, 0, 2, 3] };
  const turnsImpl = async () => {
    throw new Error(UNMADE_TURNS);
  };
  const { result, row, said } = await fields({ live, turnsImpl });
  assert.equal(result.ok, true);
  assert.deepEqual([row.review_cost_usd, row.session_requests, row.session_cost_usd, row.api_price_usd], ['1.000', 3, null, null]);
  assert.deepEqual([row.session_input_tokens, row.session_output_tokens], [1, 3], "the Claude session's own tokens stay");
  const lines = said.filter((l) => l.includes('turns not read'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`#${CAR}'s turns not read \\(Not found: Table [^)]*\\); its session cost unknown`));
  assert.ok(!said.some((l) => /not written/.test(l)));

  const kept = await fields({ saved: { pr: 9801, car_issue: CAR, session_requests: 2, session_cost_usd: '3.000' }, turnsImpl });
  assert.deepEqual([kept.result.ok, kept.row.session_cost_usd, kept.row.api_price_usd], [true, '3.000', '4.000'], 'with no transcript, the session its row saved, its turns in it');
  assert.match(kept.said.join(''), /turns not read \([^)]*\); the session its rows saved kept/);
});

// protects: two none answers at revision 1 charged once (the view keeps one row per revision's file), or a locked answer charged once per file
test('each author run is counted once by its own write, from the raw table: two none answers at revision 1 are two charges', async () => {
  assert.match(authorSql(CAR), new RegExp(`recorded_at, cost_usd, billing FROM \`\\{\\{project\\}\\}\\.\\{\\{dataset\\}\\}\\.locked_tests\` WHERE car_issue = ${CAR} AND `));
  const run = (o) => ({ car_issue: CAR, revision: 1, path: null, state: 'none', source: 'locked-test', train_issue: null, cost_usd: '0.500', billing: 'subscription', author: 'codex:a', ...o });
  const lock = (file) => run({ path: file, state: 'locked', commit: 'c'.repeat(40), blob: 'b'.repeat(40), cost_usd: '2.000', recorded_at: T('10:00') });
  const db = fixtureJournal({ rows: { locked_tests: [run({ recorded_at: T('08:00'), reason: 'first' }), run({ recorded_at: T('09:00'), reason: 'retried' }), lock('ci/test/a.test.mjs'), lock('ci/test/b.test.mjs')] } });
  try {
    const queryImpl = async (sql) => db.query(sql);
    const rows = await readAuthorRuns(CAR, { token: 'sqlite', queryImpl });
    assert.equal(rows.length, 4);
    assert.equal(authorCost(rows), 0.5 + 0.5 + 2);
    const { result, row } = await fields({ live: { requests: 1, costUsd: 1, unpriced: 0, unmapped: 0, tokens: null }, authorImpl: (issue, o) => readAuthorRuns(issue, { ...o, queryImpl }) });
    assert.equal(result.ok, true);
    assert.deepEqual([row.test_author_cost_usd, row.api_price_usd], ['3.000', '5.000']);
  } finally {
    db.close();
  }
  const resent = [{ revision: 1, path: null, state: 'none', author: null, commit: null, recorded_at: T('08:00'), cost_usd: '0.5', billing: 'subscription' }];
  assert.equal(authorCost([...resent, ...resent]), 0.5, 'the same write read twice is one run');
});
