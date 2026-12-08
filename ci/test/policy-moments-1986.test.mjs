import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { installTables } from '../../quality/journal-install.mjs';
import { main, MOMENTS, parseSet, SEED, seedMoments } from '../../quality/policy-moments.mjs';
import { journalTables, tableSchema } from '../../quality/sqlite-schema.mjs';
import { fakeTables, withRows } from './fixtures/bigquery-tables.mjs';

const BACK = { INT64: 'INTEGER', FLOAT64: 'FLOAT', BOOL: 'BOOLEAN' };
const live = (fields) => fields.map(({ mode, ...f }) => ({ ...f, type: BACK[f.type] ?? f.type, ...(mode && mode !== 'NULLABLE' ? { mode } : {}) }));
const dataset = () => Object.fromEntries(journalTables().map((t) => [t, { type: 'TABLE', schema: { fields: live(tableSchema(t)) } }]));
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1986-moments-'));
const on = () => ({ ...process.env, RT_QUALITY_OFF: '0', HOME: home() });

// protects: a new deployment given the first one's rulings, the first one's left without them, or written twice
test("[1986-59a195] the tables step writes the first deployment's rulings once, and never a deployment's whose trains came after them", async () => {
  const first = withRows(fakeTables(dataset()), { trains: [{ train_issue: 9, repo: REPO, recorded_at: '2026-09-01T00:00:00.000Z' }] });
  const run = (journal) => installTables({ env: on(), token: 't', fetchImpl: journal.fetchImpl, deployment: null, log: () => {} });
  const r = await run(first);
  assert.equal(r.ok, true, r.left.join('\n'));
  assert.deepEqual(first.rows.policy_moments.map((m) => [m.moment, m.at, m.source]).sort(), Object.entries(SEED).map(([moment, at]) => [moment, at, 'seed']).sort());
  assert.ok(r.did.some((d) => d.startsWith("the policy moments in `example_dataset`: the first deployment's rulings written")), r.did.join('\n'));
  await run(first);
  assert.equal(first.rows.policy_moments.length, MOMENTS.length, 'a second run writes none');

  const later = withRows(fakeTables(dataset()), { trains: [{ train_issue: 9, repo: REPO, recorded_at: '2026-11-20T00:00:00.000Z' }] });
  assert.equal((await run(later)).ok, true);
  assert.equal(later.rows.policy_moments, undefined, 'a deployment that started after the rulings has none');
  const empty = withRows(fakeTables(dataset()), {});
  await run(empty);
  assert.equal(empty.rows.policy_moments, undefined, 'a deployment with no train has none');
});

// protects: the seed's read failing on SQLite, or reading another repository's train as this one's
test("on SQLite the seed reads this repository's first train and its rulings", async () => {
  const train = (repo, at) => ({ event_id: `${repo}:${at}`, train_issue: 9, repo, recorded_at: at, source: 'fixture' });
  const seeds = async (rows) => {
    const db = fixtureJournal({ rows });
    const written = [];
    try {
      const s = await seedMoments({ token: '', queryImpl: async (sql) => db.query(sql), appendImpl: async (table, list) => (written.push(...list), list.length) });
      return [s.seeded, written.length];
    } finally {
      db.close();
    }
  };
  assert.deepEqual(await seeds({ trains: [train(REPO, '2026-09-01T00:00:00Z')] }), [true, MOMENTS.length]);
  assert.deepEqual(await seeds({ trains: [train('fx-owner/elsewhere', '2026-09-01T00:00:00Z'), train(REPO, '2026-11-20T00:00:00Z')] }), [false, 0]);
  assert.deepEqual(await seeds({ trains: [train(REPO, '2026-09-01T00:00:00Z')], policy_moments: [{ repo: REPO, moment: 'deepseek_from', at: '2026-01-01T00:00:00Z', recorded_at: '2026-12-01T00:00:00Z', source: 'set' }] }), [false, 0]);
});

// protects: the seed read from another repository's rows, or a failed write that fails the tables step's other work
test("seedMoments reads this repository's rows alone, and a refused write is one left line of the tables step", async () => {
  const asked = [];
  const s = await seedMoments({ token: 't', queryImpl: async (sql) => (asked.push(sql), [{ n: '0', first: null }]), appendImpl: async () => assert.fail('no write') });
  assert.deepEqual(s.seeded, false);
  assert.match(asked[0], /policy_moments` WHERE \(repo = '[^']+'/);
  assert.match(asked[0], /trains` WHERE \(repo = '[^']+'/);
  const journal = withRows(fakeTables(dataset()), { trains: [{ train_issue: 9, repo: REPO, recorded_at: '2026-09-01T00:00:00.000Z' }] });
  const refusing = async (input, init) => (String(input).includes('/policy_moments/insertAll') ? new Response(JSON.stringify({ error: { message: 'denied' } }), { status: 403 }) : journal.fetchImpl(input, init));
  const r = await installTables({ env: on(), token: 't', fetchImpl: refusing, deployment: null, log: () => {} });
  assert.equal(r.ok, false);
  assert.equal(r.left.length, 1, r.left.join('\n'));
  assert.match(r.left[0], /^the policy moments in `example_dataset`: the first deployment's rulings not written \(.*403.*\): once it is fixed: node .*journal-install\.mjs --tables/);
});

// protects: a ruling written under a name nothing reads, or at a moment that is not an instant
test('policy-moments.mjs --set writes a named ruling at an ISO instant and refuses anything else', async () => {
  assert.deepEqual(parseSet(['reliability_from=2026-11-01T00:00:00Z']), { moments: { reliability_from: '2026-11-01T00:00:00.000Z' }, problems: [] });
  assert.deepEqual(parseSet(['since=2026-11-01T00:00:00Z', 'deepseek_from=yesterday', 'deepseek_from=2026-11-01']).problems.map((p) => p.split(':')[0]), ['since', 'deepseek_from', 'deepseek_from']);
  const out = [];
  const written = [];
  const code = await main(['--set', 'reliability_from=2026-11-01T00:00:00Z'], {
    out: (l) => out.push(l),
    token: () => 't',
    now: () => '2026-12-01T00:00:00.000Z',
    appendImpl: async (table, rows) => (written.push([table, rows]), rows.length),
    queryImpl: async () => [{ moment: 'reliability_from', at: '1793491200' }],
  });
  assert.equal(code, 0);
  assert.deepEqual(written, [['policy_moments', [{ moment: 'reliability_from', at: '2026-11-01T00:00:00.000Z', recorded_at: '2026-12-01T00:00:00.000Z', source: 'set' }]]]);
  assert.ok(out.includes('reliability_from: 2026-11-01T00:00:00.000Z'), out.join('\n'));
  assert.ok(out.includes('deepseek_from: none: nothing is judged by it'), out.join('\n'));
  assert.equal(await main([], { out: () => {} }), 2);
  assert.equal(await main(['--set', 'nope=2026-11-01T00:00:00Z'], { out: () => {} }), 2);
});
