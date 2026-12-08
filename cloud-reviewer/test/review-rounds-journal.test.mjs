import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CAR_ISSUE } from '../../lib/car-issue.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { recordCar } from '../car-report.mjs';
import { importCommand, importOnce, recordRounds } from '../lib/rounds-import.mjs';
import { roundRows } from '../lib/report-rounds.mjs';
import { roundsOfRows } from '../lib/round-loader.mjs';
import { ID_OF, query, reviewRoundsSql, ROUNDS_IMPORTED, SYSTEM_VERSION_TABLES, writersColumns } from '../../quality/journal.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';
import { record } from '../../quality/record.mjs';
import { ensureTables, INDEXES, journalFile, SCHEMA_DIR, tableSchema } from '../../quality/sqlite-schema.mjs';
import { LATEST_TWINS } from '../../quality/sqlite-views.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const AT = '2026-11-26T09:00:00.000Z';
const LATER = '2026-11-26T10:00:00.000Z';
const H1 = 'a1'.repeat(20);
const H2 = 'b2'.repeat(20);
const VERIFIER = { host: 'box', session: 'fresh-session-1', model: 'claude-opus-5-5', id: 'box:fresh-session-1' };
const finding = (o) => ({ id: 'S1', model: 'Sonnet', focus: 'general', kind: 'kept', severity: 'P1', title: 'a gate read too late', where: 'train/gate.mjs:10', verdict: 'real', note: 'fixed in c0ffee1', by: VERIFIER, also: [], ...o });
const ROUNDS = [
  { head: H1, recordedAt: '2026-11-25T08:00:00.000Z', sonnet: { ran: true, gate: 'PASS', kept: 2, real: 1, false: 1, pending: 0, realCritical: 1, focus: 'general' }, places: [], findings: [finding({ fixed: { head: H2, at: AT, note: 'gate.mjs reads it first', by: VERIFIER } }), finding({ id: 'S2', severity: 'P2', verdict: 'false', note: 'it is read' })], known: [] },
  { head: H2, recordedAt: '2026-11-25T12:00:00.000Z', sonnet: { ran: true, gate: 'PASS', kept: 1, real: 0, false: 0, pending: 1, realCritical: 0, focus: 'general' }, codex: { ran: true, gate: 'FAIL (no file read)' }, places: [], findings: [finding({ verdict: 'pending', note: '', by: undefined })], known: [] },
];
const SAVED = JSON.parse(JSON.stringify(ROUNDS));
const NOT_YET = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1593-')), 'nothing-here');
const write = (tables) => record(tables, { env: {} });
const asked = (text) => query(text, { token: 'sqlite', from: 'write' });
const rowsOf = async (pr) => (await asked(`SELECT pr, round, head, source, UNIX_MILLIS(recorded_at) AS recorded_ms FROM \`{{project}}.{{dataset}}.review_rounds\` WHERE pr = ${pr} ORDER BY recorded_at, round`)).map((r) => ({ ...r }));
const readBack = async (pr) => {
  const sql = reviewRoundsSql([pr]);
  return roundsOfRows(await asked(sql.rounds), { imported: (await asked(sql.imported)).length > 0 });
};
const saveRounds = (pr, rounds) => {
  fs.mkdirSync(reviewsDir(), { recursive: true });
  fs.writeFileSync(path.join(reviewsDir(), `rounds-${pr}.json`), typeof rounds === 'string' ? rounds : JSON.stringify(rounds, null, 2));
};

// protects: an existing journal that loses its rows, or never gets the table, when the schema adds review_rounds
test('an existing SQLite journal upgraded to review_rounds keeps its rows, and takes the rounds written after', async () => {
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1593-schema-'));
  fs.cpSync(SCHEMA_DIR, old, { recursive: true });
  fs.rmSync(path.join(old, 'review_rounds.json'));
  fs.mkdirSync(path.dirname(journalFile()), { recursive: true });
  const before = openDatabase(journalFile());
  assert.ok(!ensureTables(before, { dir: old }).created.includes('review_rounds'));
  before.prepare('INSERT INTO review_runs (pr, head, reviewer, recorded_at, source, round, gate) VALUES (?, ?, ?, ?, ?, ?, ?)').run(70, H1, 'sonnet', Date.parse(AT) / 1000, 'car-report', 1, 'PASS');
  const done = await recordRounds(70, ROUNDS, { recordedAt: AT, importImpl: async () => null, env: {} });
  assert.equal(done.own.ok, true);
  assert.deepEqual((await asked('SELECT pr, head, reviewer, round, gate FROM `{{project}}.{{dataset}}.review_runs`')).map((r) => ({ ...r })), [{ pr: '70', head: H1, reviewer: 'sonnet', round: '1', gate: 'PASS' }]);
  assert.deepEqual((await rowsOf(70)).map((r) => [r.round, r.head, r.source]), [['1', H1, 'car-report'], ['2', H2, 'car-report']]);
});

// protects: a table the setup, the SQLite schema, the stamps, the views or the types do not know, so its first write fails
test('review_rounds is registered: setup.sh, the SQLite indexes, the stamps, its latest view and twin, the writer and the types', () => {
  assert.match(fs.readFileSync(path.join(systemRoot(), 'quality', 'setup.sh'), 'utf8'), /^table review_rounds recorded_at pr,round "/m);
  assert.deepEqual(INDEXES.review_rounds, ['recorded_at', 'pr', 'round']);
  assert.ok(SYSTEM_VERSION_TABLES.includes('review_rounds'));
  assert.ok(VIEWS.includes('review_rounds_latest'));
  assert.deepEqual({ ...LATEST_TWINS.review_rounds_latest, keys: [...LATEST_TWINS.review_rounds_latest.keys] }, { table: 'review_rounds', keys: ['pr', 'round'], order: 'recorded_at DESC' });
  assert.deepEqual(Object.keys(roundRows({ pr: 1, rounds: ROUNDS, recordedAt: AT, source: 'car-report' })[0]).sort(), writersColumns(tableSchema('review_rounds')).filter((c) => c !== CAR_ISSUE).sort(), 'every column but car_issue, which its direct writer fills from #2000');
  assert.notEqual(ID_OF.review_rounds({ pr: 1, round: 1, head: H1, recorded_at: AT }), ID_OF.review_rounds({ pr: 1, round: 1, head: H1, recorded_at: LATER }));
  assert.match(fs.readFileSync(path.join(systemRoot(), 'types/journal.generated.d.ts'), 'utf8'), /review_rounds: \{/);
});

// protects: a round read back from the journal that lost its verifier, its fix evidence or its focus, or a summary that disagrees with it
test('a round is its row: the summary columns, and the round read back whole from the newest write', async () => {
  const [first, second] = roundRows({ pr: 70, rounds: ROUNDS, recordedAt: AT, source: 'car-report' });
  assert.deepEqual({ ...first, body: undefined }, { pr: 70, round: 1, rounds: 2, head: H1, recorded_at: AT, source: 'car-report', round_at: '2026-11-25T08:00:00.000Z', reviewers: ['sonnet'], gate: 'PASS', on_ladder: true, kept: 2, verified_real: 1, verified_false: 1, pending: 0, real_critical: 1, body: undefined });
  assert.deepEqual([second.reviewers, second.pending, second.verified_real], [['sonnet', 'codex'], 1, 0]);
  const legacy = { head: H1, sonnet: { ran: true, gate: 'PASS', kept: 2, real: 1 } };
  assert.deepEqual(roundRows({ pr: 70, rounds: [legacy], recordedAt: AT, source: 'import' }).map((r) => [r.kept, r.pending, r.verified_real, r.real_critical]), [[null, null, null, null]], 'a round with no findings saved has no counts');
  const back = await readBack(70);
  assert.equal(back.state, 'journal');
  assert.deepEqual(back.rounds, SAVED);
  assert.deepEqual(back.rounds[0].findings[0].fixed, { head: H2, at: AT, note: 'gate.mjs reads it first', by: VERIFIER });
  assert.equal(back.rounds[0].findings[0].focus, 'general');
  assert.deepEqual((await asked('SELECT round, head FROM `{{project}}.{{dataset}}.review_rounds_latest` WHERE pr = 70 ORDER BY round')).map((r) => [r.round, r.head]), [['1', H1], ['2', H2]]);
});

// protects: [1819-8a79a5] a dropped or stray claim counted among a round's verified, pending or critical findings (#1707)
test("[1819-8a79a5] review_rounds' verified_real, verified_false, pending and real_critical count the kept findings only", () => {
  const claims = [finding({ id: 'SD1', kind: 'dropped', verdict: 'real' }), finding({ id: 'SS1', kind: 'stray', verdict: 'false' }), finding({ id: 'SS2', kind: 'stray', verdict: 'pending', note: '', by: undefined })];
  const [row] = roundRows({ pr: 70, rounds: [{ ...ROUNDS[0], findings: [...ROUNDS[0].findings, ...claims] }], recordedAt: AT, source: 'import' });
  assert.deepEqual([row.kept, row.verified_real, row.verified_false, row.pending, row.real_critical], [2, 1, 1, 0, 1]);
  assert.equal(JSON.parse(row.body).findings.length, 5, 'the body keeps every row');
});

// protects: a credential in a finding's title, note, fix note or a gate line copied into the journal, which every other writer redacts
test('the body and the gate go through scrubPosted, the heads and ids left as they are', () => {
  const token = `ghp_${'A1b2C3d4'.repeat(5)}`;
  const leaky = { ...ROUNDS[0], sonnet: { ...ROUNDS[0].sonnet, gate: `FAIL (${token})` }, findings: [finding({ title: `a ${token} in a title`, note: `real: ${token}`, fixed: { head: H2, at: AT, note: token, by: VERIFIER } })], known: [finding({ id: 'SK1', title: token })] };
  const [row] = roundRows({ pr: 5, rounds: [leaky], recordedAt: AT, source: 'car-report' });
  assert.ok(!row.body.includes(token) && !row.gate.includes(token), row.body);
  const back = JSON.parse(row.body);
  assert.deepEqual([back.head, back.findings[0].fixed.head, back.findings[0].id, back.findings[0].title, back.findings[0].fixed.note], [H1, H2, 'S1', 'a [redacted] in a title', '[redacted]']);
});

// protects: a later write's set mixed with an earlier one's, or a write with a place missing read as fewer rounds
test('the newest write alone is the rounds, and a write with a place missing is incomplete, never fewer rounds', () => {
  const rows = (rounds, at, o = {}) => roundRows({ pr: 9, rounds, recordedAt: at, source: 'car-report' }).map((r) => ({ ...r, recorded_ms: Date.parse(at), ...o }));
  const three = [ROUNDS[0], { ...ROUNDS[1], head: 'c3'.repeat(20) }, ROUNDS[1]];
  assert.deepEqual(roundsOfRows([...rows(ROUNDS, AT), ...rows(three, LATER)], { imported: false }).rounds.map((r) => r.head), three.map((r) => r.head));
  assert.deepEqual(roundsOfRows(rows(three, LATER).filter((r) => r.round !== 2), { imported: true }), { state: 'incomplete', rounds: null });
  assert.deepEqual(roundsOfRows(rows(three, LATER).slice(0, 2), { imported: true }), { state: 'incomplete', rounds: null });
});

// protects: an empty new table read as "no rounds" while a car's history sits unimported in its rounds file, which grants it another round
test('the import: a populated rounds file into an empty table, twice, one set of rows; unimported history is never "no rounds"', async () => {
  saveRounds(81, ROUNDS);
  assert.deepEqual(await readBack(81), { state: 'unimported', rounds: null });
  const first = await importOnce({ recordedAt: AT, recordImpl: write, env: {}, warn: () => {} });
  assert.deepEqual([first.done, first.imported, first.failed], [true, [81], []]);
  assert.deepEqual(await readBack(81), { state: 'journal', rounds: SAVED });
  const second = await importOnce({ recordedAt: LATER, always: true, recordImpl: write, env: {}, warn: () => {} });
  assert.deepEqual([second.done, second.imported, second.kept], [true, [], [81]]);
  assert.deepEqual((await rowsOf(81)).map((r) => [r.round, r.head, r.source, r.recorded_ms]), [['1', H1, 'import', String(Date.parse(AT))], ['2', H2, 'import', String(Date.parse(AT))]]);
  assert.deepEqual(await importOnce({ recordedAt: LATER, recordImpl: () => assert.fail('no write once the import is recorded'), env: {} }), { done: true });
  assert.deepEqual(await readBack(82), { state: 'none', rounds: [] }, 'an empty table is "no rounds" only once the import is recorded');
  const elsewhere = await importOnce({ recordedAt: '2026-11-26T11:00:00.000Z', host: 'another-box', recordImpl: write, env: {}, warn: () => {} });
  assert.deepEqual([elsewhere.done, elsewhere.kept], [true, [81]], "another host's mark is no import of this one's files");
  const marks = (await asked(`SELECT value FROM \`{{project}}.{{dataset}}.journal_identity\` WHERE key = '${ROUNDS_IMPORTED}'`)).map((r) => r.value);
  assert.deepEqual([marks.filter((v) => v === os.hostname()).length, marks.filter((v) => v === 'another-box').length], [2, 1]);
  const said = [];
  assert.equal(await importCommand({ write: (line) => said.push(line), recordImpl: write, env: {} }), 0);
  assert.deepEqual(said, ['OK  review rounds: 0 PRs imported (none), 1 already in the journal or empty, 0 not imported']);
});

// protects: a mark recorded over a rounds file that could not be read, or over the post's own failed write
test('a rounds file that cannot be read, or a failed write, records no import: the history stays unknown', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1593-reviews-'));
  fs.writeFileSync(path.join(dir, 'rounds-90.json'), '{ cut short');
  fs.writeFileSync(path.join(dir, 'rounds-91.json'), JSON.stringify(ROUNDS));
  const said = [];
  const written = [];
  const recordImpl = async (tables) => (written.push(Object.keys(tables)[0]), { ok: true });
  const out = await importOnce({ dir, recordedAt: AT, recordImpl, queryImpl: async () => [], token: () => 'sqlite', env: {}, warn: (line) => said.push(line) });
  assert.deepEqual([out.done, out.imported, out.failed, written], [false, [91], [90], ['review_rounds']]);
  assert.match(said.join('\n'), /PR #90's rounds file not imported: no import is recorded/);
  const refused = await importOnce({ dir: NOT_YET, recordedAt: AT, recordImpl: async () => ({ ok: false }), queryImpl: async () => [], token: () => 'sqlite', env: {}, warn: () => {} });
  assert.deepEqual([refused.done, refused.failed], [false, ['the mark']]);
  const broken = await importOnce({ recordedAt: AT, recordImpl, queryImpl: async () => { throw new Error('Not found: Table review_rounds'); }, token: () => 'sqlite', env: {}, warn: (line) => said.push(line) });
  assert.equal(broken.done, false);
  assert.match(said.at(-1), /not imported \(Not found: Table review_rounds\); they stay the cache/);
  let imported = false;
  const failed = await recordRounds(92, ROUNDS, { recordedAt: AT, recordImpl: async () => ({ ok: false }), importImpl: async () => (imported = true), env: {} });
  assert.deepEqual([failed.imported, imported], [null, false]);
});

// protects: the car report's post that writes no round rows, or writes the post's PR again in its own import
test("the car report's post writes its rounds, one row per round, and imports every other PR's file", async () => {
  const calls = [];
  const roundsImpl = async (pr, rounds, o) => (calls.push([pr, rounds.length, o.recordedAt, o.source]), { own: { ok: true } });
  const done = await recordCar(83, { rounds: ROUNDS, lateRows: [] }, { recordImpl: async () => ({ ok: true }), syncImpl: async () => ({ ok: true }), roundsImpl, now: new Date(AT) });
  assert.deepEqual([calls, done.rounds], [[[83, 2, AT, 'car-report']], { own: { ok: true } }]);
  const skipped = [];
  await recordRounds(83, ROUNDS, { recordedAt: AT, importImpl: async (o) => skipped.push(o.skip), env: {} });
  assert.deepEqual(skipped, [[83]]);
  assert.equal(await recordRounds(84, ROUNDS, { env: { RT_QUALITY_OFF: '1' } }), null);
});
