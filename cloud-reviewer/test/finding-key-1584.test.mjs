import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildCar, recordCar } from '../car-report.mjs';
import { anchorOf, claimOf, identityLine, keyRounds, likeness, matchOf, ofModel, statusRows, withSaved } from '../lib/finding-key.mjs';
import { keepAuthors } from '../lib/report-rounds.mjs';
import { roundsFile, saveCache } from '../lib/round-loader.mjs';
import { CAR_ISSUE } from '../../lib/car-issue.mjs';
import { execution, recordAuthor } from '../../lib/execution-identity.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { findingRows } from '../../quality/reviews.mjs';
import { ID_OF, query, statusRefusal, SYSTEM_VERSION_TABLES, writersColumns } from '../../quality/journal.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';
import { LATE_COLUMNS, record, recordLate } from '../../quality/record.mjs';
import { INDEXES, tableSchema } from '../../quality/sqlite-schema.mjs';
import { LATEST_TWINS } from '../../quality/sqlite-views.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const H1 = 'a1'.repeat(20);
const H2 = 'b2'.repeat(20);
const AT = '2026-11-26T09:00:00.000Z';
const DEV = execution('claude-code', '82cb2feb-6802-4866-aa0e-88954db14d38', 'ad288cbf85721a5fc');
const VERIFIER = execution('claude-code', '5e1f0000-0000-4000-8000-000000000001', null, 'claude-sonnet-5-5');
const CODE = Array.from({ length: 30 }, (_, i) => `const line${i + 1} = ${i};`);
CODE[9] = 'const email = user.email.trim();';
const FILES = { [H1]: CODE, [H2]: [...Array.from({ length: 30 }, (_, i) => `// inserted ${i}`), ...CODE] };
const read = (head, file) => (file === 'src/a.mjs' ? (FILES[head] ?? null) : null);
const unread = () => null;
const f = (o) => ({ id: 'S1', model: 'Sonnet', focus: 'general', kind: 'kept', severity: 'P2', title: 'Missing null check before reading user.email', where: 'src/a.mjs:10', verdict: 'pending', note: '', also: [], ...o });
const round = (head, findings, o = {}) => ({ head, sonnet: { ran: true, gate: 'PASS' }, codex: { ran: true, gate: 'PASS' }, places: [], findings, known: [], authors: [DEV], ...o });
const keysOf = (rounds) => rounds.flatMap((r) => r.findings.map((x) => x.key));

// protects: one defect two reviewers word differently read as two, or a defect at the place of another joined to it
test('#1584 reviewers: a paraphrased report of one defect shares its key, a different defect at the same place keeps its own', () => {
  const rounds = [round(H1, [f(), f({ id: 'C1', model: 'Codex', title: 'user.email is read without a null check' }), f({ id: 'C2', model: 'Codex', title: 'SQL injection through the name parameter' }), f({ id: 'S2', title: 'Missing null check before reading user.name' })])];
  const said = keyRounds({ pr: 7, rounds, head: H2, at: AT, read });
  const [s1, c1, c2, s2] = keysOf(rounds);
  assert.equal(c1, s1, 'the paraphrase is the same finding');
  assert.notEqual(c2, s1, 'another defect at the same code');
  assert.notEqual(s2, s1, "one review's two reports are never one finding");
  assert.ok(likeness(claimOf(rounds[0].findings[0].title), claimOf(rounds[0].findings[1].title)) >= 0.5);
  assert.deepEqual([said.reports, said.keys, said.pending, said.unread], [4, 3, [], []]);
  assert.match(identityLine(said), /^\*\*Findings by identity\*\* \(#1584\): 4 reports, 3 findings\.$/);
});

// protects: a defect re-reported after lines were inserted above it read as new, or two defects matched by a moved line number
test('#1584 heads: inserted lines move the place, the code at it keeps the key; unread code is matched by its line alone', () => {
  const rounds = [round(H1, [f()]), round(H2, [f({ where: 'src/a.mjs:40' })])];
  keyRounds({ pr: 7, rounds, head: H2, at: AT, read });
  assert.equal(anchorOf('src/a.mjs:40', H2, read), anchorOf('src/a.mjs:10', H1, read));
  assert.equal(new Set(keysOf(rounds)).size, 1, 'the same defect at another head');
  const blind = [round(H1, [f()]), round(H2, [f({ where: 'src/a.mjs:40' })])];
  const said = keyRounds({ pr: 7, rounds: blind, head: H2, at: AT, read: unread });
  assert.equal(new Set(keysOf(blind)).size, 2, 'thirty lines apart, with no code to compare');
  assert.deepEqual(said.unread, ['R1S1', 'S1']);
  assert.match(identityLine(said), /The code at R1S1, S1 was not read here: matched by file and line alone\./);
  assert.equal(matchOf({ where: '(outside a finding)', title: 'x' }, { where: '(outside a finding)', title: 'x' }), 'apart');
});

// protects: an ambiguous match joined by a guess, or a link given by the car's author or lost on the next report
test('#1584 an ambiguous match stays apart until a verifier links it; an author cannot, and the link is kept with its head', () => {
  const rounds = () => [round(H1, [f()]), round(H2, [f({ id: 'C1', model: 'Codex', where: 'src/a.mjs:40', title: 'A crash when the user has no email' })])];
  const first = rounds();
  const said = keyRounds({ pr: 7, rounds: first, head: H2, at: AT, read });
  assert.notEqual(first[0].findings[0].key, first[1].findings[0].key);
  assert.deepEqual(said.pending, [{ label: 'C1', with: ['R1S1'] }]);
  assert.match(identityLine(said), /Kept apart until a verifier links them: C1 ~ R1S1 \(`--verdict C1=same:R1S1`, or `=apart:`\)\./);
  assert.throws(() => keyRounds({ pr: 7, rounds: rounds(), head: H2, at: AT, read, args: ['C1=same:R1S1'], by: DEV, authors: [DEV] }), /C1=same:R1S1: a link is a verifier's/);
  assert.throws(() => keyRounds({ pr: 7, rounds: rounds(), head: H2, at: AT, read, args: ['C9=same:R1S1'], by: VERIFIER }), /C9 is no report of this car's rounds/);
  const linked = rounds();
  const done = keyRounds({ pr: 7, rounds: linked, head: H2, at: AT, read, args: ['C1=same:R1S1'], by: VERIFIER, authors: [DEV] });
  assert.equal(linked[1].findings[0].key, linked[0].findings[0].key);
  assert.deepEqual([done.pending, done.changed, linked[1].links.map((l) => [l.verdict, l.by.id, l.head])], [[], true, [['same', VERIFIER.id, H2]]]);
  const parted = rounds();
  assert.deepEqual(keyRounds({ pr: 7, rounds: parted, head: H2, at: AT, read, args: ['C1=apart:R1S1'], by: VERIFIER }).pending, [], 'a verifier parted them');
  const again = JSON.parse(JSON.stringify(linked));
  keyRounds({ pr: 7, rounds: again, head: H2, at: AT, read: unread });
  assert.deepEqual(keysOf(again), keysOf(linked), 'the link and the keys come back with the rounds');
});

// protects: a key that changes between two reports of the car, so a finding's history splits
test('#1584 the identity is saved with the round and reused: on another host, and by the head\'s rebuilt round', () => {
  const rounds = [round(H1, [f(), f({ id: 'C1', model: 'Codex', title: 'user.email is read without a null check' })])];
  keyRounds({ pr: 7, rounds, head: H1, at: AT, read });
  const saved = JSON.parse(JSON.stringify(rounds));
  assert.match(saved[0].findings[0].key, /^F[0-9a-f]{15}$/);
  const elsewhere = JSON.parse(JSON.stringify(saved));
  assert.equal(keyRounds({ pr: 7, rounds: elsewhere, head: H1, at: AT, read: unread }).changed, false);
  assert.deepEqual(keysOf(elsewhere), keysOf(saved));
  const rebuilt = [round(H1, [f(), f({ id: 'C1', model: 'Codex', title: 'user.email is read without a null check' })])];
  keyRounds({ pr: 7, rounds: rebuilt, own: saved[0], head: H1, at: AT, read: unread });
  assert.deepEqual(keysOf(rebuilt), keysOf(saved), "the head's round, rebuilt from its results, takes its saved keys");
  assert.deepEqual(findingRows({ pr: 7, rounds: saved, recordedAt: AT }).map((r) => [r.finding_id, r.finding_key]), [['S1', saved[0].findings[0].key], ['C1', saved[0].findings[0].key]]);
});

// protects: a status set by the car's author, by a verdict with no verifier, or a fix recorded under the wrong head
test('#1584 a status moves only on a verdict naming its verifier and head: open, fixed, false, known', () => {
  const real = f({ verdict: 'real', by: VERIFIER });
  const rounds = [round(H1, [{ ...real, fixed: { head: H2, at: AT, by: VERIFIER } }, f({ id: 'C1', model: 'Codex', where: 'b.mjs:3', title: 'a stale cache', verdict: 'false', by: VERIFIER }), f({ id: 'C2', model: 'Codex', where: 'c.mjs:9', title: 'an author judged this', verdict: 'false', by: DEV }), f({ id: 'S2', where: 'd.mjs:1', title: 'a small leak', severity: 'P3', verdict: 'real', by: VERIFIER })]), round(H2, [f({ id: 'S1', where: 'e.mjs:4', title: 'a new defect', verdict: 'real', by: VERIFIER })])];
  keyRounds({ pr: 7, rounds, head: H2, at: AT, read: unread });
  const { rows, unverified } = statusRows({ pr: 7, rounds, head: H2, recordedAt: AT });
  assert.deepEqual(rows.map((r) => [r.finding_id, r.status, r.head, r.report_head, r.verifier]), [['S1', 'fixed', H2, H1, VERIFIER.id], ['C1', 'false', H1, H1, VERIFIER.id], ['S2', 'known', H1, H1, VERIFIER.id], ['S1', 'open', H2, H2, VERIFIER.id]]);
  assert.deepEqual(unverified, ['R1C2'], "the author's verdict sets no status");
  assert.deepEqual(Object.keys(rows[0]).sort(), writersColumns(tableSchema('finding_status')).filter((c) => c !== CAR_ISSUE).sort(), 'every column but car_issue, which its direct writer fills from #2000');
  for (const row of rows) assert.equal(statusRefusal(row), null);
  assert.equal(statusRefusal({ ...rows[0], verifier: null }), 'its verdict names no verifier');
  assert.equal(statusRefusal({ ...rows[0], head: '' }), 'its verdict names no head');
  assert.equal(statusRefusal({ ...rows[0], status: 'closed' }), '"closed" is no status (open, fixed, false, known, other, merged)');
});

// protects: a status row with no verifier slipping into the journal by another writer than the car report
test('#1584 the journal refuses a status write that names no verifier, and keeps the newest status per finding', async () => {
  const row = { finding_key: 'Fabc', recorded_at: AT, source: 'car-report', pr: 7, status: 'open', head: H1, report_head: H1, finding_id: 'S1', verifier: VERIFIER.id, verifier_model: null };
  const said = [];
  const refused = await record({ finding_status: [{ ...row, verifier: null }] }, { env: {}, warn: (line) => said.push(line) });
  assert.equal(refused.ok, false);
  assert.match(said.join('\n'), /finding_status: row 0 refused: its verdict names no verifier/);
  assert.equal((await record({ finding_status: [row, { ...row, status: 'fixed', head: H2, recorded_at: '2026-11-26T10:00:00.000Z' }] }, { env: {} })).ok, true);
  const ask = (text) => query(text, { token: 'sqlite', from: 'write' });
  assert.deepEqual((await ask("SELECT status FROM `{{project}}.{{dataset}}.finding_status` WHERE finding_key = 'Fabc' ORDER BY recorded_at")).map((r) => r.status), ['open', 'fixed'], 'the refused row never landed');
  assert.deepEqual((await ask("SELECT status, head FROM `{{project}}.{{dataset}}.finding_status_latest` WHERE finding_key = 'Fabc'")).map((r) => [r.status, r.head]), [['fixed', H2]]);
});

// protects: findings lost on a journal whose findings table has no finding_key yet (BigQuery before setup.sh --tables)
test('#1584 findings still persist against the previous schema, without finding_key, and say so', async () => {
  const rows = {};
  const without = async (tables) => {
    const written = {};
    for (const [table, list] of Object.entries(tables)) {
      if (!list?.length) continue;
      if (table === 'findings' && list.some((r) => 'finding_key' in r)) return { ok: false, error: 'findings: row 0 refused: no such field: finding_key.', written };
      (rows[table] ??= []).push(...list);
      written[table] = list.length;
    }
    return { ok: true, written };
  };
  const rounds = [round(H1, [f({ verdict: 'real', by: VERIFIER })])];
  keyRounds({ pr: 7, rounds, head: H1, at: AT, read: unread });
  await recordCar(7, { rounds, lateRows: [] }, { recordImpl: without, syncImpl: async () => ({ ok: true }), roundsImpl: async () => null, now: new Date(AT) });
  assert.deepEqual(rows.findings.map((r) => [r.finding_id, 'finding_key' in r]), [['S1', false]]);
  assert.deepEqual(rows.finding_status.map((r) => [r.finding_key, r.status]), [[rounds[0].findings[0].key, 'open']]);
  const said = [];
  await recordLate({ findings: findingRows({ pr: 7, rounds, recordedAt: AT }) }, { what: "PR #7's rows", recordImpl: without, warn: (line) => said.push(line) });
  assert.deepEqual(said, ["findings has no finding_key yet (bash rational-trains/quality/setup.sh --tables adds it): PR #7's rows went without it"]);
  assert.ok(LATE_COLUMNS.findings.includes('finding_key'));
});

// protects: a table the setup, the SQLite schema, the stamps, the views or the types do not know, so its first write fails
test('#1584 finding_status is registered: setup.sh, the indexes, the stamps, its latest view and twin, the writer and the types', () => {
  assert.match(fs.readFileSync(path.join(systemRoot(), 'quality', 'setup.sh'), 'utf8'), /^table finding_status recorded_at pr,finding_key "/m);
  assert.deepEqual(INDEXES.finding_status, ['recorded_at', 'pr', 'finding_key']);
  assert.ok(SYSTEM_VERSION_TABLES.includes('finding_status'));
  assert.ok(VIEWS.includes('finding_status_latest'));
  assert.deepEqual([...LATEST_TWINS.finding_status_latest.keys], ['finding_key']);
  assert.notEqual(ID_OF.finding_status({ finding_key: 'F1', status: 'open', head: H1, recorded_at: AT }), ID_OF.finding_status({ finding_key: 'F1', status: 'fixed', head: H1, recorded_at: AT }));
  assert.ok(tableSchema('findings').some((c) => c.name === 'finding_key' && c.mode === 'NULLABLE'));
  assert.match(fs.readFileSync(path.join(systemRoot(), 'types/journal.generated.d.ts'), 'utf8'), /finding_status: \{/);
});

// protects: the car report dropping the keys of its own round, or a link argument refused as an unknown verdict
test('#1584 the car report keys its round, takes a link as a verdict argument, and says the identity in its body', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finding-key-1584-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    fs.mkdirSync(reviewsDir(), { recursive: true });
    recordAuthor(1584, DEV);
    const none = path.join(dir, 'none.json');
    const result = (kind, model, title) => ({ kind, model, head: H1, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title, where: 'a.js:1', text: 'a.js:1' }], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 });
    const sonnet = path.join(dir, 'sonnet.json');
    const codex = path.join(dir, 'codex.json');
    fs.writeFileSync(sonnet, JSON.stringify(result('claude-review', 'claude-sonnet-5-5', 'the guard is gone before the write')));
    fs.writeFileSync(codex, JSON.stringify(result('codex-review', 'gpt-5.5', 'the guard is gone before a write')));
    const view = { headRefName: 'feat/1584-finding-key', headRefOid: H1, title: 'x (#1584)', commits: [{ oid: H1 }] };
    const car = buildCar({ pr: 75, view, a: { sonnet, codex, gemini: none, tests: none, verdict: ['S1=real:the guard is gone'], by: VERIFIER } });
    const [s1, c1] = car.rounds[0].findings;
    assert.equal(c1.key, s1.key);
    assert.match(car.body, /\*\*Findings by identity\*\* \(#1584\): 2 reports, 1 finding\./);
    const linked = buildCar({ pr: 75, view, a: { sonnet, codex, gemini: none, tests: none, verdict: ['C1=apart:S1'], by: VERIFIER } });
    assert.notEqual(linked.rounds[0].findings[1].key, linked.rounds[0].findings[0].key, 'a verifier parts them, and no verdict parser refuses the link');
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const keyed = (rounds, o = {}) => keyRounds({ pr: 7, rounds, head: H2, at: AT, read: unread, by: VERIFIER, authors: [DEV], ...o });

// protects: a `same` link that moves one report and leaves the rest of its key behind, so one defect stays two (round 1's S4, C2)
test('#1584 a same link merges both whole keys, whatever order their reports come in, and closes the key merged away', () => {
  const rounds = [round(H1, [f({ key: 'FA', where: 'x.mjs:1', title: 'one' }), f({ id: 'C1', model: 'Codex', key: 'FB', where: 'y.mjs:1', title: 'two', verdict: 'real', by: VERIFIER })]), round(H2, [f({ key: 'FB', where: 'y.mjs:1', title: 'two' })])];
  keyed(rounds, { args: ['R1S1=same:S1'] });
  assert.deepEqual(keysOf(rounds), ['FA', 'FA', 'FA']);
  const merged = statusRows({ pr: 7, rounds, recordedAt: AT }).rows.filter((r) => r.status === 'merged');
  assert.deepEqual(merged.map((r) => [r.finding_key, r.into_key, r.head, r.verifier]), [['FB', 'FA', H2, VERIFIER.id]]);
  const again = JSON.parse(JSON.stringify(rounds));
  keyed(again);
  assert.deepEqual(keysOf(again), ['FA', 'FA', 'FA'], 'the merge is saved');
});

// protects: an `apart` link that drags the original key's later reports onto the parted report's key (round 1's S3)
test('#1584 an apart link parts the one report, and the key keeps its other reports', () => {
  const rounds = [round(H1, [f({ key: 'FK' }), f({ id: 'C1', model: 'Codex', key: 'FK' })]), round(H2, [f({ key: 'FK' })])];
  keyed(rounds, { args: ['R1C1=apart:R1S1'] });
  const [s1, c1, again] = keysOf(rounds);
  assert.deepEqual([s1, again], ['FK', 'FK']);
  assert.notEqual(c1, 'FK');
});

// protects: a correction given the other way round leaving the first link in force (round 1's C3)
test('#1584 a later link of the same two reports replaces the earlier, either way round and on any round', () => {
  const rounds = [round(H1, [f({ where: 'x.mjs:1', title: 'one' })]), round(H2, [f({ id: 'C1', model: 'Codex', where: 'y.mjs:1', title: 'two' })])];
  keyed(rounds, { args: ['C1=same:R1S1'] });
  assert.equal(new Set(keysOf(rounds)).size, 1);
  keyed(rounds, { args: ['R1S1=apart:C1'] });
  assert.equal(new Set(keysOf(rounds)).size, 2, 'the apart stands');
  assert.deepEqual(rounds.flatMap((r) => r.links ?? []).map((l) => l.verdict), ['apart']);
});

// protects: a rerun's different defect under a reused id inheriting the old key and its status (round 1's S2)
test('#1584 a new key hashes the claim and place with the id; a late rerun takes the keys of the findings it replaces', () => {
  const first = [round(H1, [f()])];
  const other = [round(H1, [f({ title: 'SQL injection through the name parameter' })])];
  keyed(first);
  keyed(other);
  assert.notEqual(other[0].findings[0].key, first[0].findings[0].key);
  const rerun = [f({ key: undefined, id: 'S1', verdict: 'pending' })];
  assert.equal(withSaved(ofModel(first[0], 'Sonnet'), rerun)[0].key, first[0].findings[0].key);
});

// protects: a fix at a commit no round reviewed outranking a later round's verified real (round 1's C1)
test('#1584 a fix at an unreviewed head sits by its time between the rounds', () => {
  const H3 = 'c3'.repeat(20);
  const fixed = { head: H2, at: '2026-11-26T10:00:00.000Z', by: VERIFIER };
  const rounds = [round(H1, [f({ verdict: 'real', by: VERIFIER, fixed })], { recordedAt: '2026-11-26T09:00:00.000Z' }), round(H3, [f({ verdict: 'real', by: VERIFIER })], { recordedAt: '2026-11-26T11:00:00.000Z' })];
  keyRounds({ pr: 7, rounds, head: H3, at: AT, read: unread });
  assert.equal(new Set(keysOf(rounds)).size, 1);
  assert.deepEqual(statusRows({ pr: 7, rounds, recordedAt: AT }).rows.map((r) => [r.status, r.head]), [['open', H3]]);
  const only = [rounds[0]];
  assert.deepEqual(statusRows({ pr: 7, rounds: only, recordedAt: AT }).rows.map((r) => [r.status, r.head]), [['fixed', H2]]);
});

// protects: a real finding re-judged design keeping its open status for ever (round 1's S1), or an author's verdict unflagged on a first post (SK1)
test('#1584 a design, test or unchecked verdict closes the status as other; the authors given count before the rounds carry them', () => {
  const rounds = [round(H1, [f({ verdict: 'design', by: VERIFIER }), f({ id: 'C1', model: 'Codex', where: 'y.mjs:1', title: 'two', verdict: 'false', by: DEV })], { authors: undefined })];
  const said = keyRounds({ pr: 7, rounds, head: H1, at: AT, read: unread, authors: [DEV] });
  assert.deepEqual(said.unverified, ['C1']);
  assert.deepEqual(statusRows({ pr: 7, rounds, recordedAt: AT, authors: [DEV] }).rows.map((r) => [r.finding_id, r.status]), [['S1', 'other']]);
});

// protects: on a host with no authors file the developer's own verdict setting a status, its link joining findings, or the rounds' authors wiped (L4 = L7)
test("#1720 an empty authors list reads the rounds' own: the author's verdict sets no status, its link is refused, the rounds keep their authors", () => {
  const rounds = [round(H1, [f({ verdict: 'false', by: DEV }), f({ id: 'C1', model: 'Codex', where: 'y.mjs:1', title: 'two', verdict: 'real', by: VERIFIER })])];
  const said = keyRounds({ pr: 7, rounds, head: H1, at: AT, read: unread, authors: [] });
  assert.deepEqual([said.unverified, said.statuses.map((r) => [r.finding_id, r.status])], [['S1'], [['C1', 'open']]]);
  assert.throws(() => keyRounds({ pr: 7, rounds, head: H1, at: AT, read: unread, args: ['C1=same:S1'], by: DEV, authors: [] }), /C1=same:S1: a link is a verifier's/);
  assert.equal(keepAuthors(rounds, []), false);
  assert.deepEqual(rounds[0].authors, [DEV]);
  const bare = [round(H1, [f()], { authors: undefined })];
  assert.equal(keepAuthors(bare, []), true, 'a car with no authors anywhere is marked so, and the queue holds it');
  assert.deepEqual(bare[0].authors, []);
});

// protects: a link taken while no author is known, or an author's saved link whose merge outlives its filter (C7)
test('#1720 no link is taken while the authors are unknown, and a merge whose link reads as none goes back to its own key', () => {
  const rounds = () => [round(H1, [f({ where: 'x.mjs:1', title: 'one' })], { authors: undefined }), round(H2, [f({ id: 'C1', model: 'Codex', where: 'y.mjs:1', title: 'two' })], { authors: undefined })];
  const before = rounds();
  keyRounds({ pr: 7, rounds: before, head: H2, at: AT, read: unread });
  const [s1, c1] = keysOf(before);
  const saved = JSON.parse(JSON.stringify(before));
  saved[1].findings[0].key = s1;
  saved[0].links = [{ from: `${H2}:C1`, to: `${H1}:S1`, verdict: 'same', by: DEV, head: H2, at: AT, merged: [c1] }];
  const said = keyRounds({ pr: 7, rounds: saved, head: H2, at: AT, read: unread, authors: [DEV] });
  assert.deepEqual([keysOf(saved), said.keys, said.changed], [[s1, c1], 2, true]);
  assert.deepEqual(statusRows({ pr: 7, rounds: saved, recordedAt: AT }).rows.filter((r) => r.status === 'merged'), []);
  assert.throws(() => keyRounds({ pr: 7, rounds: rounds(), head: H2, at: AT, read: unread, args: ['C1=same:R1S1'], by: VERIFIER, authors: [] }), /C1=same:R1S1: the car's authors are not recorded/);
});

// protects: a key restored by an `apart` link still closed as merged by the older link that once joined it (C6)
test('#1720 join then split: the key an apart link restores gets no merged row', () => {
  const rounds = [round(H2, [f({ where: 'x.mjs:1', title: 'one' }), f({ id: 'C1', model: 'Codex', where: 'y.mjs:1', title: 'two' }), f({ id: 'G1', model: 'Gemini', where: 'z.mjs:1', title: 'three', verdict: 'real', by: VERIFIER })])];
  keyed(rounds, { args: ['S1=same:C1', 'S1=same:G1'] });
  assert.equal(new Set(keysOf(rounds)).size, 1);
  keyed(rounds, { args: ['C1=apart:G1'] });
  const [s1, c1, g1] = keysOf(rounds);
  assert.deepEqual([c1, g1 !== s1], [s1, true]);
  assert.deepEqual(statusRows({ pr: 7, rounds, recordedAt: AT }).rows.filter((r) => r.finding_key === g1).map((r) => r.status), ['open']);
});

// protects: a late rerun's carried key lost for a new one when the merge of its link is undone (round 1's C2)
test("#1720 undoing a merge gives a late report back the key it carried, which its own reference would not make", () => {
  const rounds = [round(H1, [f({ key: 'FA', where: 'x.mjs:1', title: 'one' })], { lateFindings: [f({ id: 'G1', model: 'Gemini', key: 'FB', where: 'y.mjs:1', title: 'two' })] })];
  keyed(rounds, { args: ['R1S1=same:R1G1'] });
  assert.deepEqual([rounds[0].findings[0].key, rounds[0].lateFindings[0].key], ['FA', 'FA']);
  keyed(rounds, { authors: [DEV, VERIFIER] });
  assert.deepEqual([rounds[0].findings[0].key, rounds[0].lateFindings[0].key], ['FA', 'FB']);
});

// protects: on a host with no authors file, the developer's verdict replacing a verifier's (round 1's S1), or its saved verdict read as verified once the head's round is rebuilt (round 1's C1)
test("#1720 the car report on a host with no authors file keeps the rounds' authors: no overwrite of a verifier's verdict, the author's own unverified", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finding-key-1720-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    fs.mkdirSync(reviewsDir(), { recursive: true });
    const none = path.join(dir, 'none.json');
    const result = (kind, model, title, where) => ({ kind, model, head: H1, gate: 'PASS', kept: [{ severity: 'P2', title, where, text: where }], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 });
    const sonnet = path.join(dir, 'sonnet.json');
    const codex = path.join(dir, 'codex.json');
    fs.writeFileSync(sonnet, JSON.stringify(result('claude-review', 'claude-sonnet-5-5', 'the guard is gone before the write', 'a.js:1')));
    fs.writeFileSync(codex, JSON.stringify(result('codex-review', 'gpt-5.5', 'a stale cache entry', 'b.js:9')));
    const view = { headRefName: 'fix/1720-authors', headRefOid: H1, title: 'x (#1720)', commits: [{ oid: H1 }] };
    const a = { sonnet, codex, gemini: none, tests: none };
    const authors = path.join(reviewsDir(), 'authors-1720.json');
    recordAuthor(1720, DEV);
    saveCache(roundsFile(76), buildCar({ pr: 76, view, a: { ...a, verdict: ['S1=real:the guard is gone'], by: VERIFIER } }).rounds);
    saveCache(roundsFile(76), buildCar({ pr: 76, view, a: { ...a, verdict: ['C1=false:the cache is cleared'], by: DEV } }).rounds);
    fs.rmSync(authors);
    assert.throws(() => buildCar({ pr: 76, view, a: { ...a, verdict: ['S1=false:no guard needed'], by: DEV } }), /S1: judged by a session that did not write the car/);
    const car = buildCar({ pr: 76, view, a });
    assert.deepEqual(car.rounds[0].authors.map((x) => x.id), [DEV.id]);
    assert.match(car.body, /A status waits for a verifier: C1 /);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
