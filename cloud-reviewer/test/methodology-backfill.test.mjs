// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { METHOD_FILES, METHODOLOGY_VERSION, methodologyVersionAt, TRIAGE } from '../../lib/methodology.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { findingsSql, isoOf, micros, planBackfill, reviewsSql, runBackfill } from '../../quality/backfill/methodology-version.mjs';
import { stamped } from '../../quality/bigquery.mjs';
import { ID_OF, JournalMissing } from '../../quality/journal.mjs';
import { insertRows, query, readOnlyJournal, readyJournal } from '../../quality/sqlite-journal.mjs';

const V = METHODOLOGY_VERSION;
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// A repository whose first commit holds the pinned method, its second a changed prompt (a car that edits the method).
function methodRepo() {
  const cwd = tmp('method-798-repo-');
  git(cwd, 'init', '-q', '-b', 'main');
  for (const name of [...METHOD_FILES, TRIAGE.file]) fs.cpSync(path.join(systemRoot(), name), path.join(cwd, name), { recursive: true });
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'pinned');
  const pinned = git(cwd, 'rev-parse', 'HEAD');
  fs.appendFileSync(path.join(cwd, 'cloud-reviewer/lib/check-quotes.mjs'), '\n// a changed gate\n');
  git(cwd, 'commit', '-qam', 'changed');
  return { cwd, pinned, changed: git(cwd, 'rev-parse', 'HEAD') };
}
const repo = methodRepo();
const versionAt = (commit, triage) => methodologyVersionAt(commit, triage, repo.cwd);

const T0 = '2026-11-01T10:00:00.000Z';
const T1 = '2026-11-01T10:00:20.000Z';
const OLD = '2026-11-01T09:00:00.000Z';
const OTHER = 'other-owner/other-repo';
const review = (o) => ({ pr: 801, head: 'a'.repeat(40), reviewer: 'sonnet', recorded_at: T1, source: 'car-report', round: 1, model: 'claude-sonnet-5-5', gate: 'PASS', kept: 2, verified_real: 1, cost_usd: 0.42, ...o });
const finding = (o) => ({ pr: 801, head: 'a'.repeat(40), reviewer: 'sonnet', recorded_at: T1, source: 'car-report', round: 1, kind: 'kept', severity: 'P2', title: 'A thing', place: 'a.js:3', verdict: 'real', overlap_ids: ['G1'], ...o });

const LEGACY_HEAD = 'c'.repeat(40);
// Every case the backfill meets; `stamps` is each row's [repo, rt_version] as the writer stamped it.
const ROWS = {
  review_runs: [
    [review({ recorded_at: T0, kept: 1, verified_real: 0 }), [null, '0.7.19']],
    [review({}), [null, '0.7.20']],
    [review({ pr: 802, head: 'b'.repeat(40) }), [null, null]],
    [review({ pr: 803, methodology_version: V }), [null, '0.7.20']],
    [review({ pr: 804, source: 'grill', round: null }), [null, '0.7.20']],
    [review({ pr: 805 }), [OTHER, '0.7.20']],
    [review({ pr: 806, head: LEGACY_HEAD, reviewer: 'codex', round: null, source: 'codex-train', train_issue: 700, recorded_at: OLD }), [null, null]],
  ],
  findings: [
    [finding({ finding_id: 'S1', recorded_at: T0 }), [null, '0.7.19']],
    [finding({ finding_id: 'S1' }), [null, '0.7.20']],
    [finding({ finding_id: 'S2', methodology_version: V, verdict: 'false' }), [null, '0.7.20']],
    [finding({ finding_id: 'S9', recorded_at: T0 }), [null, '0.7.19']],
    [finding({ pr: 806, head: LEGACY_HEAD, reviewer: 'codex', round: null, finding_id: 'C1', train_run_at: OLD, recorded_at: OLD, source: 'codex-train' }), [null, null]],
  ],
};
const EVIDENCE = [
  { pr: 801, head: 'a'.repeat(40), reviewer: 'sonnet', commit: repo.pinned, triage_commit: repo.pinned },
  { pr: 802, head: 'b'.repeat(40), reviewer: 'sonnet', commit: repo.changed, triage_commit: repo.pinned },
  { pr: 804, head: 'a'.repeat(40), reviewer: 'sonnet', commit: repo.pinned, triage_commit: repo.pinned },
  { pr: 805, head: 'a'.repeat(40), reviewer: 'sonnet', commit: repo.pinned, triage_commit: repo.pinned },
  { pr: 806, head: LEGACY_HEAD, reviewer: 'codex', run: OLD, commit: repo.pinned, triage_commit: repo.pinned },
];

const writeTo = (db) => async (table, rows, { repo: r, version }) => insertRows(table, rows.map((row) => stamped(row, r, version)), { idOf: ID_OF[table], db });

function journal(file = ':memory:') {
  const db = readyJournal(openDatabase(file));
  for (const [table, list] of Object.entries(ROWS)) for (const [row, [r, version]] of list) insertRows(table, [stamped(row, r, version)], { idOf: () => `${Math.random()}`, db });
  return db;
}

const figures = (db) => ({
  runs: query('SELECT pr, head, reviewer, train_run_at, cost_usd, kept, verified_real, round FROM review_runs_latest ORDER BY pr, reviewer', { db }),
  facts: query('SELECT pr, reviewer, day, dated_by, verified_real, unique_real, unique_unknown, cost_usd, train_run_at FROM review_runs_facts ORDER BY pr, reviewer', { db }),
  findings: query("SELECT pr, finding_id, verdict, severity, overlap_ids, train_run_at FROM findings_latest WHERE kind = 'kept' ORDER BY pr, finding_id", { db }),
});
const silent = () => {};
const runOn = (db, apply, out = silent) => runBackfill({ apply, evidence: EVIDENCE, versionAt, read: async (sql) => query(sql, { db }), write: writeTo(db), out });

// protects: a reviewed tree's method taken for the method that executed the review
test('the version comes from the commits the reviewer and its triage ran from, never from the reviewed head', () => {
  assert.equal(versionAt(repo.pinned, repo.pinned), V);
  assert.equal(versionAt(repo.changed, repo.pinned), null);
  assert.equal(versionAt(repo.pinned, 'f'.repeat(40)), null);
  assert.equal(versionAt('HEAD~1', repo.pinned), null);
  const plan = planBackfill({ reviews: [review({ head: repo.changed, repo_key: REPO })], findings: [], evidence: [{ pr: 801, head: repo.changed, reviewer: 'sonnet', commit: repo.pinned, triage_commit: repo.pinned }], versionAt });
  assert.deepEqual(plan.stamped.map((s) => s.version), [V]);
  const reverse = planBackfill({ reviews: [review({ head: repo.pinned, repo_key: REPO })], findings: [], evidence: [{ pr: 801, head: repo.pinned, reviewer: 'sonnet', commit: repo.changed, triage_commit: repo.changed }], versionAt });
  assert.deepEqual([reverse.stamped.length, reverse.left[0].why.startsWith('the method at')], [0, true]);
  const partial = planBackfill({ reviews: [review({ repo_key: REPO })], findings: [], evidence: [{ pr: 801, head: 'a'.repeat(40), reviewer: 'sonnet', commit: repo.pinned }], versionAt });
  assert.match(partial.left[0].why, /incomplete provenance/);
});

// protects: [1819-9cd16a] a second evidence entry for one review silently taking the place of the first (#846)
test('[1819-9cd16a] two evidence entries for one review leave it NULL and say so; the run prints the line', async () => {
  const [first] = EVIDENCE;
  const twice = [first, { ...first, commit: repo.changed }];
  const plan = planBackfill({ reviews: [review({ repo_key: REPO })], findings: [finding({ repo_key: REPO, finding_id: 'S1' })], evidence: twice, versionAt });
  assert.deepEqual([plan.stamped.length, plan.writes.review_runs.length, plan.writes.findings.length], [0, 0, 0]);
  assert.deepEqual(plan.left.map((l) => l.why), ['2 evidence entries name it, and one review has one provenance: none is taken']);
  assert.equal(planBackfill({ reviews: [review({ repo_key: REPO })], findings: [], evidence: [first, { ...first }], versionAt }).stamped.length, 0, 'even two that agree');
  const lines = [];
  await runBackfill({ evidence: twice, versionAt, read: async (sql) => (sql.includes('.review_runs`') ? [review({ repo_key: REPO })] : []), write: () => assert.fail('a dry run writes'), out: (l) => lines.push(l) });
  assert.match(lines.join('\n'), /^leave NULL PR #801 a{12} sonnet round 1: 2 evidence entries name it/m);
});

// protects: a stored moment rewritten a microsecond off, which would split a train-level run in two
test('moments round-trip exactly from either store', () => {
  assert.equal(micros('1.7627E9'), 1_762_700_000_000_000n);
  assert.equal(micros('1762700000.123'), 1_762_700_000_123_000n);
  assert.equal(micros('1.762700000123456E9'), 1_762_700_000_123_456n);
  assert.equal(isoOf(micros('2026-11-01T10:00:20.123Z')), '2026-11-01T10:00:20.123000Z');
});

// protects: an apply that moves a run's counts, cost, date or findings, or stamps what it cannot prove
test('apply stamps only the provable runs and leaves every figure where it was; a second apply writes nothing', async () => {
  const db = journal();
  const before = figures(db);
  const lines = [];
  assert.equal(await runOn(db, true, (l) => lines.push(l)), 0);
  assert.deepEqual(figures(db), before);

  const latest = (table, where) => query(`SELECT * FROM ${table}_latest WHERE ${where}`, { db });
  const stamp = Object.fromEntries(latest('review_runs', '1 = 1').map((r) => [r.pr, r.methodology_version]));
  assert.deepEqual(stamp, { 801: V, 802: null, 803: V, 804: null, 805: null, 806: V });
  const findings = Object.fromEntries(latest('findings', 'pr = 801').map((f) => [f.finding_id, f.methodology_version]));
  assert.deepEqual(findings, { S1: V, S2: V, S9: null }, 'the inactive S9 stays as it was');

  const ms = (v) => Math.round(Number(v) * 1000);
  const legacy = query('SELECT recorded_at, train_run_at, repo, rt_version, source, methodology_version FROM review_runs WHERE pr = 806 ORDER BY recorded_at', { db });
  assert.deepEqual(
    legacy.map((r) => [ms(r.recorded_at), r.train_run_at == null ? null : ms(r.train_run_at), r.repo, r.rt_version, r.source, r.methodology_version]),
    [
      [Date.parse(OLD), null, null, null, 'codex-train', null],
      [Date.parse(OLD) + 1, Date.parse(OLD), null, null, 'codex-train', V],
    ],
    'the legacy run keeps its recorded_at as its run, its stamps NULL as they were',
  );
  const rows801 = query('SELECT recorded_at, rt_version FROM review_runs WHERE pr = 801 AND methodology_version IS NOT NULL', { db });
  assert.deepEqual(rows801.map((r) => [ms(r.recorded_at), r.rt_version]), [[Date.parse(T1) + 1, '0.7.20']], 'one replacement, of the newest row only');
  assert.ok(lines.some((l) => /leave NULL PR #802 .*no pinned version/.test(l)));
  assert.ok(lines.some((l) => /leave NULL PR #804 .*planning review/.test(l)));
  assert.ok(!lines.some((l) => /PR #805/.test(l)), "another installation's row is not read");

  const count = (table) => Number(query(`SELECT COUNT(*) AS n FROM ${table}`, { db })[0].n);
  const sizes = [count('review_runs'), count('findings')];
  const again = [];
  await runOn(db, true, (l) => again.push(l));
  assert.deepEqual([count('review_runs'), count('findings')], sizes);
  assert.match(again.at(-1), /0 row\(s\) appended/);
  db.close();
});

/** @param {string} dir */
const snapshot = (dir) =>
  fs.existsSync(dir) ? fs.readdirSync(dir).sort().map((f) => {
    const st = fs.statSync(path.join(dir, f));
    return [f, st.size, st.mtimeMs, createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex')];
  }) : null;

// protects: [1810-dd2865] L3: the methodology backfill stamping its own Node and settings digest on the rows it rewrites
test("[1810-dd2865] a rewritten review and its findings keep each row's own provenance, never the backfill process's", async () => {
  const own = { plugin_version: '0.7.1', node_version: '22.1.0', settings_digest: 'abcdef0123456789' };
  const reviews = [review({ repo_key: REPO, ...own })];
  const findings = [finding({ repo_key: REPO, finding_id: 'S1', ...own, node_version: '20.5.0' })];
  const plan = planBackfill({ reviews, findings, evidence: EVIDENCE, versionAt });
  const columns = (w) => ['plugin_version', 'node_version', 'settings_digest'].filter((c) => c in w.row);
  assert.deepEqual(plan.writes.review_runs.map((w) => [w.provenance, columns(w)]), [[own, []]]);
  assert.deepEqual(plan.writes.findings.map((w) => [w.provenance, columns(w)]), [[{ ...own, node_version: '20.5.0' }, []]]);
  const sent = [];
  const read = async (sql) => (sql.includes('.review_runs`') ? reviews : findings);
  await runBackfill({ apply: true, evidence: EVIDENCE, versionAt, read, write: async (table, rows, stamps) => (sent.push([table, stamps.provenance]), rows.length), out: silent });
  assert.deepEqual(sent, [['findings', { ...own, node_version: '20.5.0' }], ['review_runs', own]]);
});

// protects: a dry run that makes, upgrades or touches the journal it only reads
test('a dry run of an existing journal reads it read-only and leaves the file and its folder as they were', async () => {
  const dir = tmp('method-798-db-');
  const file = path.join(dir, 'journal.db');
  journal(file).close();
  const before = snapshot(dir);
  const db = readOnlyJournal(file);
  assert.throws(() => db.exec('CREATE TABLE x (a)'), /readonly/);
  const lines = [];
  assert.equal(await runBackfill({ evidence: EVIDENCE, versionAt, read: async (sql) => query(sql, { db }), write: () => assert.fail('a dry run writes'), out: (l) => lines.push(l) }), 0);
  db.close();
  assert.match(lines.at(-1), /4 unstamped review\(s\); 2 provable, 2 left NULL.*a dry run: nothing written/);
  assert.deepEqual(snapshot(dir), before);
});

test('an older journal or none: the dry run says what is missing and repairs nothing', async () => {
  const dir = tmp('method-798-old-');
  const file = path.join(dir, 'journal.db');
  const old = openDatabase(file);
  old.exec('CREATE TABLE review_runs (pr INTEGER, head TEXT, reviewer TEXT, recorded_at TIMESTAMP, round INTEGER, train_run_at TIMESTAMP, repo TEXT, source TEXT); CREATE TABLE findings (pr INTEGER, head TEXT, finding_id TEXT, recorded_at TIMESTAMP, train_run_at TIMESTAMP, repo TEXT)');
  old.close();
  const before = snapshot(dir);
  const db = readOnlyJournal(file);
  const lines = [];
  assert.equal(await runBackfill({ read: async (sql) => query(sql, { db }), write: () => assert.fail('writes'), out: (l) => lines.push(l) }), 1);
  db.close();
  assert.match(lines.join('\n'), /no methodology_version column yet: the schema step/);
  assert.deepEqual(snapshot(dir), before);

  const none = path.join(tmp('method-798-none-'), 'state', 'journal.db');
  assert.equal(readOnlyJournal(none), null);
  assert.equal(fs.existsSync(path.dirname(none)), false);
  const said = [];
  const missing = async () => {
    throw new JournalMissing('there is no SQLite journal here yet');
  };
  assert.equal(await runBackfill({ read: missing, write: () => assert.fail('writes'), out: (l) => said.push(l) }), 1);
  assert.match(said[0], /no SQLite journal/);
});

test("the reads fold rows as review_runs_latest and findings_latest do, this installation's only", () => {
  assert.match(reviewsSql(), /PARTITION BY COALESCE\(repo, '\{\{repo\}\}'\), pr, head, reviewer, IF\(round IS NULL, COALESCE\(train_run_at, recorded_at\), NULL\)/);
  assert.match(findingsSql(), /PARTITION BY COALESCE\(repo, '\{\{repo\}\}'\), pr, head, finding_id, train_run_at ORDER BY recorded_at DESC/);
  assert.match(reviewsSql(), /methodology_version IS NULL/);
});
