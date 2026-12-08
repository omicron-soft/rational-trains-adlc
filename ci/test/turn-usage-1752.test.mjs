import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openDatabase } from '../../lib/sqlite.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { ID_OF, query, SYSTEM_VERSION_TABLES, writersColumns } from '../../quality/journal.mjs';
import { installTables, installViews, tableDescriptions, VIEWS } from '../../quality/journal-install.mjs';
import { record } from '../../quality/record.mjs';
import { ensureTables, INDEXES, journalFile, SCHEMA_DIR, tableSchema } from '../../quality/sqlite-schema.mjs';
import { LATEST_TWINS } from '../../quality/sqlite-views.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const ON = { ...process.env, RT_QUALITY_OFF: '0' };
const CAR = 1735;
const RUN = 'codex:0b7c1e52-4f0d-4a39-9d3e-6a1f2b8c9d10';
const AGAIN = 'codex:5e9a2c11-7d4b-4c6e-8f0a-1b2c3d4e5f60';
const AT = '2026-11-27T10:00:00.000Z';
const usage = (input, cached, output, cost) => ({ tokens_input: input, tokens_cached: cached, tokens_output: output, cost_usd: cost });
const turn = (n, outcome, o = {}) => ({ car_issue: CAR, execution: RUN, turn: n, recorded_at: AT, source: 'lane-exec', executor: 'codex', outcome, train_issue: 1751, model: 'gpt-5.5-codex', effort: 'high', billing: 'subscription', ...o });
const write = (rows) => record({ turn_usage: rows }, { env: {} });
const asked = async (sql) => (await query(sql, { token: 'sqlite', from: 'write' })).map((r) => ({ ...r }));
const latest = () => asked('SELECT execution, turn, outcome, pr, tokens_input, tokens_cached, tokens_output, cost_usd, detail, UNIX_MILLIS(recorded_at) AS recorded_ms FROM `{{project}}.{{dataset}}.turn_usage_latest` ORDER BY execution, turn');
const rawRows = async (n) => (await asked(`SELECT COUNT(*) AS n FROM \`{{project}}.{{dataset}}.turn_usage\` WHERE execution = '${RUN}' AND turn = ${n}`))[0].n;

// protects: a release whose journal has no turn_usage until someone runs setup.sh by hand, or an older journal that loses its rows to it
test('[1752-a48497] an existing SQLite journal takes turn_usage and turn_usage_latest from the activation step, its rows kept', async () => {
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1752-schema-'));
  fs.cpSync(SCHEMA_DIR, old, { recursive: true });
  fs.rmSync(path.join(old, 'turn_usage.json'));
  fs.mkdirSync(path.dirname(journalFile()), { recursive: true });
  const before = openDatabase(journalFile());
  assert.ok(!ensureTables(before, { dir: old }).created.includes('turn_usage'));
  before.prepare('INSERT INTO car_costs (pr, recorded_at, source, car_issue) VALUES (?, ?, ?, ?)').run(1790, Date.parse(AT) / 1000, 'project-fields', CAR);

  const tables = await installTables({ env: ON, log: () => {} });
  assert.equal(tables.ok, true, tables.left.join('\n'));
  assert.ok(tables.plan.changes.includes('turn_usage: created'), tables.plan.changes.join('\n'));
  const views = await installViews({ env: ON, log: () => {} });
  assert.equal(views.ok, true, views.left.join('\n'));
  const made = openDatabase(journalFile());
  const kinds = Object.fromEntries(made.prepare("SELECT name, type FROM sqlite_master WHERE name IN ('turn_usage', 'turn_usage_latest')").all().map((r) => [r.name, r.type]));
  assert.deepEqual(kinds, { turn_usage: 'table', turn_usage_latest: 'view' });
  assert.deepEqual(made.prepare('PRAGMA table_info(turn_usage)').all().map((c) => c.name), tableSchema('turn_usage').map((f) => f.name));
  assert.deepEqual(await asked('SELECT pr, car_issue FROM `{{project}}.{{dataset}}.car_costs`'), [{ pr: '1790', car_issue: String(CAR) }]);
  assert.deepEqual(await latest(), []);
});

// protects: a turn's usage lost because the car has no PR yet, because the turn failed or blocked, or counted twice when its write is retried
test('[1752-9014a4] a turn needs no PR, a failed, unreadable or blocked turn keeps its usage, and a retried write of a turn is one row', async () => {
  const turns = [
    turn(1, 'unreadable', { ...usage(41_000, 30_000, 2_100, '0.061'), detail: 'no JSON block in the answer' }),
    turn(2, 'failed', { ...usage(null, null, null, null), detail: 'killed by SIGTERM at the step ceiling' }),
    turn(3, 'blocked', { ...usage(52_000, 40_000, 3_300, '0.079'), detail: 'the fragment folder is another car' }),
    turn(1, 'done', { ...usage(60_000, 51_000, 4_000, '0.084'), execution: AGAIN, pr: 1790 }),
  ];
  assert.deepEqual(await write(turns), { ok: true, written: { turn_usage: 4 } });
  const want = [
    [RUN, '1', 'unreadable', null, '41000', '30000', '2100', '0.061', 'no JSON block in the answer'],
    [RUN, '2', 'failed', null, null, null, null, null, 'killed by SIGTERM at the step ceiling'],
    [RUN, '3', 'blocked', null, '52000', '40000', '3300', '0.079', 'the fragment folder is another car'],
    [AGAIN, '1', 'done', '1790', '60000', '51000', '4000', '0.084', null],
  ];
  const cells = (rows) => rows.map((r) => [r.execution, r.turn, r.outcome, r.pr, r.tokens_input, r.tokens_cached, r.tokens_output, r.cost_usd == null ? null : Number(r.cost_usd).toFixed(3), r.detail]);
  assert.deepEqual(cells(await latest()), want);

  assert.deepEqual(await write([{ ...turns[2], recorded_at: '2026-11-27T10:00:30.000Z' }]), { ok: true, written: { turn_usage: 1 } });
  assert.equal(await rawRows(3), '1', 'retried within the dedupe minute: the same turn, not a second row');
  openDatabase(journalFile()).prepare("UPDATE _inserts SET at = at - 120 WHERE tbl = 'turn_usage'").run();
  const later = '2026-11-27T10:05:00.000Z';
  assert.equal((await write([{ ...turns[2], recorded_at: later }])).ok, true);
  assert.equal(await rawRows(3), '2', 'past the minute the rewrite is a row of its own');
  const now = await latest();
  assert.deepEqual(cells(now), want, 'and the view still holds the turn once');
  assert.equal(Number(now[2].recorded_ms), Date.parse(later), 'its newest write');
  const [sum] = await asked(`SELECT COUNT(*) AS turns, SUM(tokens_output) AS output FROM \`{{project}}.{{dataset}}.turn_usage_latest\` WHERE car_issue = ${CAR}`);
  assert.deepEqual(sum, { turns: '4', output: '9400' }, "the car's usage, each turn once");
});

// protects: a turn_usage write refused as no table, stamped by its caller, or given a key that loses a part of the turn
test('[1752-f849fd] the journal writer takes turn_usage rows as every table is registered, stamping them itself, and refuses a row with no turn', async () => {
  const [partition, ...clustering] = INDEXES.turn_usage;
  assert.deepEqual([partition, clustering], ['recorded_at', ['car_issue', 'execution']]);
  assert.match(tableDescriptions().get('turn_usage'), /#1752/);
  assert.ok(SYSTEM_VERSION_TABLES.includes('turn_usage'));
  assert.ok(VIEWS.includes('turn_usage_latest') && VIEWS.indexOf('car_costs_latest') < VIEWS.indexOf('turn_usage_latest'));
  assert.deepEqual(LATEST_TWINS.turn_usage_latest.keys, ['car_issue', 'execution', 'turn']);
  assert.deepEqual(tableSchema('turn_usage').filter((f) => f.mode === 'REQUIRED').map((f) => f.name), ['car_issue', 'execution', 'turn', 'recorded_at', 'source', 'executor', 'outcome']);
  assert.ok(!writersColumns(tableSchema('turn_usage')).includes('repo'));

  const row = turn(9, 'done', { ...usage(1, 0, 1, '0.000'), execution: 'command:stand-in-1752', executor: 'command', billing: 'none' });
  assert.equal(ID_OF.turn_usage({ ...row, recorded_at: '2026-11-28T00:00:00.000Z' }), ID_OF.turn_usage(row), 'the id is the turn, never its write moment');
  assert.notEqual(ID_OF.turn_usage({ ...row, turn: 10 }), ID_OF.turn_usage(row));
  assert.notEqual(ID_OF.turn_usage({ ...row, repo: 'other/repo' }), ID_OF.turn_usage(row));
  assert.deepEqual(await write([row]), { ok: true, written: { turn_usage: 1 } });
  const [back] = await asked("SELECT repo, rt_version, executor, billing FROM `{{project}}.{{dataset}}.turn_usage` WHERE execution = 'command:stand-in-1752'");
  assert.deepEqual(back, { repo: REPO, rt_version: rtVersion(), executor: 'command', billing: 'none' });

  const warned = [];
  const { turn: _none, ...noTurn } = row;
  const refused = await record({ turn_usage: [noTurn] }, { env: {}, warn: (l) => warned.push(l) });
  assert.equal(refused.ok, false);
  assert.match(warned[0], /turn_usage: row 0 refused: turn is REQUIRED and has no value/);
});
