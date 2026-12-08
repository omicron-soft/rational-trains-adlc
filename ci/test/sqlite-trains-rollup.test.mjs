import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { config } from '../../lib/config.mjs';
import { SYSTEM_VERSIONS_CASE, SYSTEM_VERSIONS_COLUMNS, SYSTEM_VERSIONS_WANT, rtVersionsRow } from '../../quality/check-views/rt-versions.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { SCOPE_BASE, SCOPE_COUNTS, SCOPE_WITH_AFFECTED } from '../../quality/check-views/scope.mjs';
import { TRAIN_COLUMNS, TRAIN_RECORDED_COLUMNS, TRAINS_CASE, TRAINS_RECORDED_CASE, trainRecordedRow, trainRow, trainsRecordedWant, trainsWant } from '../../quality/check-views/trains.mjs';
import { tableSchema } from '../../quality/sqlite-schema.mjs';

const REPO = config().repo;
const epoch = (iso) => (iso == null ? null : Date.parse(iso) / 1000);
const mine = (rows) => rows.map((r) => ({ repo: REPO, ...r }));
// v_cars' live_at has no declared type on SQLite: as an ISO string it would be a TEXT column.
const asCars = (cars) => mine(cars).map((r) => ({ ...r, live_at: epoch(r.live_at) }));
const sourced = (rows) => Object.fromEntries(Object.entries(rows).map(([table, list]) => [table, tableSchema(table).some((f) => f.name === 'source') ? list.map((r) => ({ source: 'fixture', ...r })) : list]));

function trainsJournal(c) {
  return fixtureJournal({
    rows: { trains: c.recorded ?? [] },
    asRows: { v_cars: asCars(c.cars), car_events_latest: mine(c.events), review_runs_latest: mine(c.whole ?? []), findings_latest: mine(c.findings ?? []) },
  });
}

// protects: a train's cars, versions, release, Dev Time or Release Time reading otherwise on SQLite than trains.mjs's BigQuery case
test("v_trains gives trainsWant() on TRAINS_CASE: the release PR is the train's own row, and the board's Dev and Release Time", () => {
  const db = trainsJournal(TRAINS_CASE);
  const got = db.query(`SELECT ${TRAIN_COLUMNS.join(', ')} FROM v_trains ORDER BY train_issue`);
  assert.deepEqual(got.map(trainRow), trainsWant());
  db.close();
});

// protects: the recorded state, the derived one, or a whole-train review's cost counted otherwise on SQLite
test('v_trains gives trainsRecordedWant() on TRAINS_RECORDED_CASE: the recorded row first, a whole-train review counted once', () => {
  const db = trainsJournal(TRAINS_RECORDED_CASE);
  const got = db.query(`SELECT ${TRAIN_RECORDED_COLUMNS.join(', ')} FROM v_trains ORDER BY train_issue`);
  assert.deepEqual(got.map(trainRecordedRow), trainsRecordedWant());
  db.close();
});

// protects: [1819-a88855] findings_unknown reading 0 on the rows quality/reviews.mjs really writes (#1409), or a judged round unknown for its unjudged stray claim (#1397)
test('[1819-a88855] v_trains.findings_unknown counts a partly judged round, a pending one and a verdictless one; a judged design round, and one whose kept findings are judged beside a stray claim, are known', () => {
  const db = trainsJournal(TRAINS_RECORDED_CASE);
  const got = db.query('SELECT train_issue, findings_unknown FROM v_trains ORDER BY train_issue');
  assert.deepEqual(got.map((r) => [Number(r.train_issue), Number(r.findings_unknown)]), [[9001, 4], [9002, 0], [9003, 0]]);
  assert.deepEqual(trainsRecordedWant().map((t) => [t.train_issue, t.findings_unknown]), [[9001, 4], [9002, 0], [9003, 0]], 'the check reads it so');
  db.close();
});

// protects: a round that two models left unjudged counted twice in findings_unknown (#1397)
test('[1824-621fd6] v_trains.findings_unknown counts a round once, however many of its reviewers left findings unjudged', () => {
  const both = TRAINS_RECORDED_CASE.whole.filter((w) => w.pr === 9205 && w.round === 1);
  assert.equal(both.length, 2, "two reviewers' rows of 9205's round 1, both unjudged");
  const unknown = (c) => {
    const db = trainsJournal(c);
    const [row] = db.query('SELECT findings_unknown FROM v_trains WHERE train_issue = 9001');
    db.close();
    return Number(row.findings_unknown);
  };
  assert.deepEqual([unknown(TRAINS_RECORDED_CASE), unknown({ ...TRAINS_RECORDED_CASE, whole: TRAINS_RECORDED_CASE.whole.filter((w) => w !== both[1]) })], [4, 4]);
  assert.match(fs.readFileSync(new URL('../../quality/views/v_trains.sql', import.meta.url), 'utf8'), /SELECT r\.repo, r\.pr, COUNT\(DISTINCT r\.round\) AS unverified_rounds\n/);
});

// protects: SQLite's integer division or a truncation moving Dev Time or the lead time off BigQuery's ROUND and FLOAT64
test("v_trains: 91 s of Dev Time is 2 minutes, 89 s is 1, and a 22-minute lead is 0.3667 hours", () => {
  const T = (hms) => `2026-11-03T${hms}Z`;
  const car = (pr, train, o) => ({ pr, car_issue: pr - 100, train_issue: train, state: 'MERGED', branch: `feat/${pr - 100}-car`, opened_at: T('10:00:00'), merged_at: T('10:05:00'), ...o });
  const status = (issue, stage, hms) => ({ event_id: `#${issue}:${stage}:${hms}`, pr: null, stage, ts: T(hms), detail: `#${issue}` });
  const db = trainsJournal({
    cars: [car(9511, 9401), car(9512, 9402), car(9513, 9403, { live_at: T('10:22:00') })],
    events: [status(9411, 'status_in_progress', '10:00:00'), status(9411, 'status_ready', '10:01:31'), status(9412, 'status_in_progress', '10:00:00'), status(9412, 'status_ready', '10:01:29')],
  });
  const got = db.query('SELECT train_issue, dev_time_min, lead_time_hours FROM v_trains ORDER BY train_issue');
  assert.deepEqual(got.map((r) => [Number(r.train_issue), r.dev_time_min == null ? null : Number(r.dev_time_min), r.lead_time_hours == null ? null : Math.round(Number(r.lead_time_hours) * 1e4) / 1e4]), [[9401, 2, null], [9402, 1, null], [9403, null, 0.3667]]);
  db.close();
});

// protects: v_trains' test count or its system versions drifting from check-views/scope.mjs's and rt-versions.mjs's BigQuery cases over the v_cars twin
test("v_trains over the v_cars twin holds SCOPE_COUNTS and SYSTEM_VERSIONS_WANT.v_trains", () => {
  const [base, affected] = [SCOPE_BASE, SCOPE_WITH_AFFECTED].map((rows) => fixtureJournal({ rows: sourced(rows) }));
  const [before, after] = [base, affected].map((db) => Number(db.query(`SELECT ${SCOPE_COUNTS.v_trains[0]} AS n FROM v_trains`)[0].n));
  assert.equal(after - before, SCOPE_COUNTS.v_trains[1]);

  const { cars, car_events, review_runs, test_runs, car_costs } = SYSTEM_VERSIONS_CASE;
  const versions = fixtureJournal({ rows: sourced({ cars, car_events, review_runs, test_runs, car_costs }) });
  const got = versions.query(`SELECT ${SYSTEM_VERSIONS_COLUMNS.v_trains.join(', ')} FROM v_trains ORDER BY train_issue`);
  assert.deepEqual(got.map((r) => rtVersionsRow(r, 'v_trains')), SYSTEM_VERSIONS_WANT.v_trains);
  for (const db of [base, affected, versions]) db.close();
});
