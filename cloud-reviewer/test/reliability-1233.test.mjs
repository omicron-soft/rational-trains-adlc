// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { INTERNAL_COHORT, PROJECT_SETTING, STAGE, buildQuery, daysRead, dueWindows, hogTime, instant, main, readJournal, newTypes, parseAnswer, productProject, readingRows, sharePct } from '../../quality/reliability.mjs';
import { ConfigError, loadSettings } from '../../lib/settings.mjs';
import { SEED } from '../../quality/policy-moments.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = 100001;
const OWN = { project: PROJECT };
// The answer PostHog gave on 2026-10-20 for 29 released trains, saved as printed: train numbers and counts, nothing of a person.
const RECORDED = fs.readFileSync(path.resolve(here, '../../quality/fixtures/posthog-reliability-2026-10-20.txt'), 'utf8');
const md5 = (text) => crypto.createHash('md5').update(text, 'utf8').digest('hex');
const signed = (/** @type {object} */ o) => {
  const body = JSON.stringify(o);
  return `${body}|${md5(body)}`;
};
const row = (o) => signed({ n: 1, project: PROJECT, train: 857, from: '2026-10-20 02:34:05.000000', until: '2026-10-21 02:34:05.000000', sessions: 4, exception_sessions: 1, new_error_types: 0, ...o });
const answer = (...rows) => ['reading|md5', ...rows].join('\n');
const RECORDED_OWN = RECORDED.trim()
  .split('\n')
  .map((l) => (l.startsWith('{') ? signed((({ n, ...rest }) => ({ n, project: PROJECT, ...rest }))(JSON.parse(l.split('|')[0]))) : l))
  .join('\n');
const LIVE_305690 = [
  'reading|md5',
  '{"n":2,"project":305690,"train":857,"from":"2026-10-20 02:34:05.000000","until":"2026-10-27 02:34:05.000000","sessions":27,"exception_sessions":3,"new_error_types":1}|731a808b3011e97ae253a45d72bae794',
  '{"n":2,"project":305690,"train":1167,"from":"2026-10-17 14:32:29.000000","until":"2026-10-24 14:32:29.000000","sessions":38,"exception_sessions":0,"new_error_types":0}|72e8df807d0dee7704b35143646d2716',
].join('\n');
const EMPTY_305690 = [
  'reading|md5',
  '{"n":2,"project":305690,"train":857,"from":"2026-10-20 02:34:05.000000","until":"2026-10-27 02:34:05.000000","sessions":0,"exception_sessions":0,"new_error_types":0}|8dd6dca1a3543e4e538fd020424b8247',
  '{"n":2,"project":305690,"train":1167,"from":"2026-10-17 14:32:29.000000","until":"2026-10-24 14:32:29.000000","sessions":0,"exception_sessions":0,"new_error_types":0}|a171be23e3bb8f0010da9ff0af02d571',
].join('\n');
// The journal as BigQuery's REST API returns it: timestamps in seconds, as strings.
const seconds = (iso) => String(Date.parse(iso) / 1000);
const RELEASED = [
  { train_issue: '565', released_at: seconds('2026-10-07T12:00:00Z') },
  { train_issue: '848', released_at: seconds('2026-10-13T02:11:52Z') },
  { train_issue: '1167', released_at: seconds('2026-10-17T14:32:29Z') },
  { train_issue: '857', released_at: seconds('2026-10-20T02:34:05Z') },
];

test('the query: production, the team out by its cohort, one window a train from its release', () => {
  const windows = [{ train: 848, from: '2026-10-13T02:11:52.000Z', to: '2026-10-20T02:11:52.000Z' }, { train: 857, from: '2026-10-20T02:34:05.000Z', to: '2026-10-27T02:34:05.000Z' }];
  const q = buildQuery(windows, { measuredFrom: SEED.reliability_from });
  assert.match(q, /WHERE properties\.environment = 'production' AND NOT \(person_id IN COHORT 'Internal \/ Test users'\) AND timestamp >= toDateTime\('2026-10-08 00:00:00', 'UTC'\)/);
  assert.equal(INTERNAL_COHORT, 'Internal / Test users');
  assert.equal(hogTime(SEED.reliability_from), '2026-10-08 00:00:00');
  assert.ok(q.includes("ARRAY JOIN [(848, toDateTime('2026-10-13 02:11:52', 'UTC')), (857, toDateTime('2026-10-20 02:34:05', 'UTC'))] AS w"));
  assert.ok(q.includes('least(now(), tupleElement(w, 2) + INTERVAL 7 DAY) AS until_at'));
  assert.ok(q.includes('uniqIf(sid, ts >= from_at AND ts < until_at) AS sessions'));
  assert.ok(q.includes("uniqIf(sid, ts >= from_at AND ts < until_at AND event = '$exception') AS exception_sessions"));
  assert.ok(q.includes('min(timestamp) AS first_at'));
  assert.ok(q.includes('first_at >= from_at) AS new_error_types'));
  // Each row is a JSON object with its own MD5, computed by PostHog, and the number of rows.
  assert.ok(q.startsWith('SELECT reading, lower(hex(MD5(reading))) AS md5'));
  assert.ok(q.includes(`'{"n":', toString(count() OVER ())`));
  assert.doesNotMatch(q, /email|@|\$set|person\.properties/);
  assert.throws(() => buildQuery([]), /no train/);
});

test('#1289: an error type is judged new against its whole history, the floor bounds only the windows', () => {
  const q = buildQuery([{ train: 9, from: '2026-10-09T00:00:00.000Z', to: '2026-10-16T00:00:00.000Z' }], { measuredFrom: SEED.reliability_from });
  const where = [...q.matchAll(/^\s*WHERE (.*)$/gm)].map((m) => m[1]);
  assert.equal(where.length, 2, 'two scans of events: the windows and the first exceptions');
  const [scan, lookup] = where;
  const pop = "properties.environment = 'production' AND NOT (person_id IN COHORT 'Internal / Test users')";
  assert.equal(scan, `${pop} AND timestamp >= toDateTime('2026-10-08 00:00:00', 'UTC')`);
  assert.equal(lookup, `${pop} AND event = '$exception' AND properties.$exception_issue_id IS NOT NULL`);
  assert.doesNotMatch(lookup, /timestamp|INTERVAL|toDateTime|now\(\)/);
  assert.match(q, /min\(timestamp\) AS first_at\s+FROM events\s+WHERE [^\n]+\s+GROUP BY issue\s+\) AS f ON e\.issue = f\.issue/);
  assert.match(q, /\) AS e\s+LEFT JOIN \(/);
  assert.doesNotMatch(q, /OVER \(PARTITION BY/);
  assert.ok(q.includes("uniqIf(issue, ts >= from_at AND ts < until_at AND event = '$exception' AND issue IS NOT NULL AND first_at >= from_at) AS new_error_types"));
});

test('the answer: read whole, or refused with why', () => {
  const old = parseAnswer(RECORDED, OWN);
  assert.equal(old.problems.length, 1, old.problems.join('\n'));
  assert.match(old.foreign ?? '', /^the answer comes from PostHog project none named, and RT_POSTHOG_PROJECT_ID is 100001/);
  assert.deepEqual(old.readings, []);

  const recorded = parseAnswer(RECORDED_OWN, OWN);
  assert.deepEqual(recorded.problems, []);
  assert.equal(recorded.foreign, null);
  assert.equal(recorded.readings.length, 29);
  assert.deepEqual(recorded.readings.find((r) => r.train === 707), { n: 29, project: PROJECT, train: 707, from: '2026-10-09 20:05:37.000000', until: '2026-10-16 20:05:37.000000', sessions: 35, exception_sessions: 1, new_error_types: 1 });

  const lines = RECORDED_OWN.split('\n');
  const edited = lines.map((l, i) => (i === 3 ? l.replace('"sessions":39', '"sessions":40') : l)).join('\n');
  assert.notEqual(edited, RECORDED_OWN);
  assert.match(parseAnswer(edited, OWN).problems.join(), /line 4 does not match its MD5/);
  assert.match(parseAnswer(lines.slice(0, -1).join('\n'), OWN).problems.join(), /the answer has 29 rows and the file holds 28/);
  assert.match(parseAnswer(lines[0], OWN).problems.join(), /holds no row/);
  assert.match(parseAnswer(answer(row({ n: 2 }), row({ n: 2 })), OWN).problems.join(), /#857 is in the file twice/);
  assert.match(parseAnswer(answer(row({ n: 1 }), row({ n: 2, train: 1 })), OWN).problems.join(), /two answers were mixed/);
  assert.match(parseAnswer(answer(row({ exception_sessions: 5 })), OWN).problems.join(), /is not a reading/);
  assert.match(parseAnswer(answer(row({ sessions: -1 })), OWN).problems.join(), /is not a reading/);
  assert.match(parseAnswer(answer(`${row({}).split('|')[0]}`), OWN).problems.join(), /is not a row of the answer/);
  assert.deepEqual(parseAnswer(answer(row({})), OWN).problems, []);
});

test('#1702: an answer from another PostHog project is refused, naming both', () => {
  const other = parseAnswer(answer(row({ n: 2, project: 314809 }), row({ n: 2, project: 314809, train: 1167 })), OWN);
  assert.equal(other.problems[0], other.foreign);
  assert.match(other.foreign ?? '', /PostHog project 314809, and RT_POSTHOG_PROJECT_ID is 100001: the PostHog MCP's active project is another one\. Make 100001 the active project/);
  assert.deepEqual(other.readings, []);
  assert.match(parseAnswer(answer(row({ n: 2 }), row({ n: 2, project: 314809, train: 1167 })), OWN).foreign ?? '', /project 314809/);
  assert.match(parseAnswer(answer(row({ project: '100001' })), OWN).foreign ?? '', /project "100001"/);
  assert.match(parseAnswer(answer(row({ project: null })), OWN).foreign ?? '', /project none named/);
  assert.match(parseAnswer(answer(row({ project: 314809 }).replace('314809', '100001')), OWN).problems.join(), /does not match its MD5/);
  assert.deepEqual(parseAnswer(LIVE_305690, { project: 305690 }).problems, []);
  assert.match(parseAnswer(LIVE_305690, OWN).foreign ?? '', /project 305690, and RT_POSTHOG_PROJECT_ID is 100001/);
  assert.equal(PROJECT_SETTING, 'RT_POSTHOG_PROJECT_ID');
});

test('#1702: an empty population still answers one row a train, with 0 sessions', () => {
  const q = buildQuery([{ train: 1167, from: '2026-10-17T14:32:29.000Z', to: '2026-10-24T14:32:29.000Z' }, { train: 857, from: '2026-10-20T02:34:05.000Z', to: '2026-10-27T02:34:05.000Z' }], { measuredFrom: SEED.reliability_from });
  const list = "[(1167, toDateTime('2026-10-17 14:32:29', 'UTC')), (857, toDateTime('2026-10-20 02:34:05', 'UTC'))]";
  assert.ok(q.includes(`FROM (SELECT arrayJoin(${list}) AS w)\n    ) AS ws\n    LEFT JOIN (`), 'the windows are their own table, the counts joined to them');
  assert.ok(q.includes(`ARRAY JOIN ${list} AS w`));
  assert.ok(q.includes(') AS c ON ws.train = c.train'));
  for (const f of ['sessions', 'exception_sessions', 'new_error_types']) assert.ok(q.includes(`',"${f}":', toString(ifNull(c.${f}, 0))`), f);
  assert.ok(q.includes(`',"project":', ifNull(toString(ws.project), 'null')`));
  assert.ok(q.includes("(SELECT any(team_id) FROM events WHERE timestamp >= toDateTime('2026-10-08 00:00:00', 'UTC')) AS project"));
  assert.equal(q.split("properties.environment = 'production'").length, 3, 'the population, twice: the query PostHog answered with it replaced');

  const empty = parseAnswer(EMPTY_305690, { project: 305690 });
  assert.deepEqual(empty.problems, []);
  assert.deepEqual(empty.readings.map((r) => [r.train, r.sessions, r.exception_sessions, r.new_error_types]), [[857, 0, 0, 0], [1167, 0, 0, 0]]);
  const { rows, problems } = readingRows(empty.readings, RELEASED, { recordedAt: '2026-10-27T12:00:00.000Z' });
  assert.deepEqual(problems, []);
  assert.deepEqual(rows.map((r) => [r.train_issue, r.exception_session_pct, r.new_error_types, r.detail]), [
    [857, null, null, '0 of 0 sessions with an exception; 7.0 of 7 days read'],
    [1167, null, null, '0 of 0 sessions with an exception; 7.0 of 7 days read'],
  ]);
});

test('#1702: the product project setting, and nothing read without it', async () => {
  assert.match(productProject(() => null).problem ?? '', /^RT_POSTHOG_PROJECT_ID is not set, so no reading is taken: .*rational-trains\.product\.conf/);
  assert.deepEqual(productProject(() => '100001'), { id: 100001 });
  const fromEnv = (value) => productProject(() => loadSettings({ env: { RT_POSTHOG_PROJECT_ID: value }, root: null, localDir: null }).get('productPosthogProject'));
  assert.deepEqual(fromEnv('314809'), { id: 314809 });
  assert.match(fromEnv('3148o9').problem ?? '', /RT_POSTHOG_PROJECT_ID\) is not a PostHog project id/);
  assert.throws(() => loadSettings({ env: { RT_POSTHOG_PROJECT_ID: '0' }, root: null, localDir: null }).get('productPosthogProject'), ConfigError);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reliability-'));
  try {
    const file = path.join(dir, 'answer.txt');
    fs.writeFileSync(file, answer(row({})));
    for (const argv of [['--query'], ['--from', file]]) {
      let read = 0;
      const r = await run(argv, { project: () => productProject(() => null), journal: async () => (read++, { released: RELEASED, readings: [] }) });
      assert.deepEqual([r.code, read, r.written.length], [2, 0, 0], argv.join(' '));
      assert.match(r.err, /!! reliability: RT_POSTHOG_PROJECT_ID is not set/);
    }
    fs.writeFileSync(file, answer(row({ project: 314809 })));
    for (const argv of [['--from', file], ['--from', file, '--dry-run']]) {
      const r = await run(argv);
      assert.deepEqual([r.code, r.written.length, r.out], [2, 0, ''], argv.join(' '));
      assert.match(r.err, /nothing written, .*answer\.txt is not the product's: the answer comes from PostHog project 314809, and RT_POSTHOG_PROJECT_ID is 100001/);
    }
    const q = await run(['--query']);
    assert.match(q.err, /Check first that the PostHog MCP's active project is 100001 \(project-get, no id; else switch-project\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a product with no PostHog project left with a close-out step 6 it can never tick
test('#395 RT_POSTHOG_PROJECT_ID=none is nothing to do, exit 0, the journal unread; unset still exits 2', async () => {
  const fromEnv = (value) => productProject(() => loadSettings({ env: { RT_POSTHOG_PROJECT_ID: value }, root: null, localDir: null }).get('productPosthogProject'));
  assert.deepEqual(fromEnv('none'), { none: true });
  assert.match(fromEnv('None').problem ?? '', /is not a PostHog project id \(a whole number, from 1\), nor none/);
  for (const argv of [['--query'], ['--from', '/no/such/answer.txt']]) {
    let read = 0;
    const r = await run(argv, { project: () => fromEnv('none'), journal: async () => (read++, { released: RELEASED, readings: [] }) });
    assert.deepEqual([r.code, read, r.written.length, r.out], [0, 0, 0, ''], argv.join(' '));
    assert.match(r.err, /^== reliability: RT_POSTHOG_PROJECT_ID is none: the product has no PostHog project, so there is no reading to take, nothing to do$/);
    const unset = await run(argv, { project: () => productProject(() => null) });
    assert.equal(unset.code, 2, argv.join(' '));
  }
});

const MARK = { measuredFrom: SEED.reliability_from };

// protects: a deployment with no reliability_from ruling read from another's date, or its trains released before it left out
test('[1986-59a195] reliability reads its own reliability_from: with none no train is left out and the floor is the first window', async () => {
  assert.deepEqual(dueWindows(RELEASED, []).map((w) => w.train), [565, 848, 1167, 857]);
  const q = buildQuery(dueWindows(RELEASED, []));
  assert.ok(q.includes("timestamp >= toDateTime('2026-10-07 12:00:00', 'UTC')"));
  const asked = [];
  const queryImpl = async (/** @type {string} */ sql) => (asked.push(sql), sql.includes('policy_moments_latest') ? [{ moment: 'reliability_from', at: seconds('2026-10-15T00:00:00Z') }, { moment: 'deepseek_from', at: seconds('2026-10-01T00:00:00Z') }] : []);
  const { measuredFrom } = await readJournal({ token: 't', queryImpl });
  assert.equal(measuredFrom, '2026-10-15T00:00:00.000Z');
  assert.match(asked.find((q) => q.includes('policy_moments_latest')) ?? '', /WHERE .*repo/);
  const none = await readJournal({ token: 't', queryImpl: async () => [] });
  assert.equal(none.measuredFrom, null);
  const r = await run(['--query'], { journal: async () => ({ released: RELEASED, readings: [], measuredFrom: null }) });
  assert.match(r.err, /4 trains to read: #565, #848, #1167, #857\./);
});

test('a reading is due for a released train until its whole 7 days are read', () => {
  const now = [{ train_issue: '848', ts: seconds('2026-10-20T02:11:52Z') }, { train_issue: '1167', ts: seconds('2026-10-19T00:00:00Z') }];
  assert.deepEqual(dueWindows(RELEASED, now, MARK).map((w) => w.train), [1167, 857], '565 before the mark, 848 read whole');
  assert.deepEqual(dueWindows(RELEASED, [], MARK).map((w) => w.train), [848, 1167, 857]);
  assert.deepEqual(dueWindows(RELEASED, [{ train_issue: '848', ts: '2026-10-20T02:11:00Z' }], MARK).map((w) => w.train), [1167, 857]);
  assert.deepEqual(dueWindows(RELEASED, now, { ...MARK, only: [848, 565] }).map((w) => w.train), [848], 'named, still released on or after the mark');
  assert.deepEqual(dueWindows(RELEASED, [], MARK).find((w) => w.train === 857), { train: 857, from: '2026-10-20T02:34:05.000Z', to: '2026-10-27T02:34:05.000Z' });
  assert.equal(instant('1.792463645E9'), '2026-10-20T02:34:05.000Z');
  assert.equal(instant('2026-10-20 04:23:43.355523'), '2026-10-20T04:23:43.355Z');
  assert.equal(instant(null), null);
});

test('readings become train_events rows, checked against the release', () => {
  const readings = parseAnswer(answer(row({ n: 2 }), row({ n: 2, train: 1167, from: '2026-10-17 14:32:29.000000', until: '2026-10-20 04:23:43.355523', sessions: 0, exception_sessions: 0 })), OWN).readings;
  const { rows, problems } = readingRows(readings, RELEASED, { recordedAt: '2026-10-21T03:00:00.000Z' });
  assert.deepEqual(problems, []);
  assert.deepEqual(rows[0], {
    event_id: `857:${STAGE}:window`,
    train_issue: 857,
    ts: '2026-10-21T02:34:05.000Z',
    recorded_at: '2026-10-21T03:00:00.000Z',
    source: 'reliability.mjs',
    stage: 'prod_reliability',
    car_issue: null,
    pr: null,
    lane: null,
    detail: '1 of 4 sessions with an exception; 1.0 of 7 days read',
    link: null,
    exception_session_pct: 25,
    new_error_types: 0,
  });
  assert.deepEqual([rows[1].exception_session_pct, rows[1].new_error_types, rows[1].detail], [null, null, '0 of 0 sessions with an exception; 2.5 of 7 days read']);
  assert.deepEqual([sharePct(1, 3), sharePct(0, 10), sharePct(0, 0)], [33.33, 0, null]);

  const refused = (o) => readingRows([{ ...readings[0], ...o }], RELEASED).problems.join();
  assert.match(refused({ from: '2026-10-20 02:34:06.000000' }), /starts at 2026-10-20T02:34:06\.000Z, and its release was at 2026-10-20T02:34:05\.000Z/);
  assert.match(refused({ until: '2026-10-28 00:00:00' }), /outside its 7 days/);
  assert.match(refused({ until: '2026-10-19 00:00:00' }), /outside its 7 days/);
  assert.match(refused({ train: 9999 }), /#9999 has no release in the journal/);
  const stored = [{ train_issue: '857', ts: seconds('2026-10-27T02:34:05Z') }];
  assert.match(readingRows([readings[0]], RELEASED, { stored }).problems.join(), /#857's reading ends at 2026-10-21T02:34:05\.000Z, before the one the journal holds \(to 2026-10-27T02:34:05\.000Z\): an old answer/);
  assert.deepEqual(readingRows([{ ...readings[0], until: '2026-10-27 02:34:05.000000' }], RELEASED, { stored }).problems, []);
});

test('#1355: the days read round down, and an empty window has no figure', () => {
  const hour = 1 / 24;
  assert.deepEqual([daysRead(7 - 2 * hour), daysRead(7 - hour), daysRead(6.96), daysRead(7 - 30 / 86_400), daysRead(7), daysRead(7 + 30 / 86_400)], ['6.9', '6.9', '6.9', '7.0', '7.0', '7.0']);
  assert.deepEqual([daysRead(0), daysRead(1), daysRead(2.58), daysRead(0.3), daysRead(0.7)], ['0.0', '1.0', '2.5', '0.3', '0.7']);
  assert.equal(daysRead(7 - 61 / 86_400), '6.9');
  const short = readingRows(parseAnswer(answer(row({ until: '2026-10-27 01:00:00.000000' })), OWN).readings, RELEASED).rows[0];
  assert.equal(short.detail, '1 of 4 sessions with an exception; 6.9 of 7 days read');
  assert.equal(readingRows(parseAnswer(answer(row({ until: '2026-10-27 02:34:05.000000' })), OWN).readings, RELEASED).rows[0].detail, '1 of 4 sessions with an exception; 7.0 of 7 days read');
  assert.deepEqual([newTypes(3, 10), newTypes(0, 10), newTypes(0, 0)], [3, 0, null]);
});

async function run(argv, { released = RELEASED, readings = [], appendImpl, project = () => ({ id: PROJECT }), journal } = {}) {
  const out = [];
  const err = [];
  const written = [];
  const code = await main(argv, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    token: () => 'token',
    now: () => '2026-10-21T03:00:00.000Z',
    project,
    journal: journal ?? (async () => ({ released, readings, measuredFrom: SEED.reliability_from })),
    appendImpl: appendImpl ?? (async (table, rows) => (written.push([table, rows]), rows.length)),
  });
  return { code, out: out.join('\n'), err: err.join('\n'), written };
}

test('the command: the query, the write, the dry run and the refusals', async () => {
  const q = await run(['--query']);
  assert.equal(q.code, 0);
  assert.ok(q.out.startsWith('SELECT reading, lower(hex(MD5(reading))) AS md5'));
  assert.match(q.err, /3 trains to read: #848, #1167, #857\./);
  const none = await run(['--query'], { released: RELEASED.slice(0, 1) });
  assert.equal(none.code, 2);
  assert.match(none.err, /no train is due a reading/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reliability-'));
  const file = path.join(dir, 'answer.txt');
  fs.writeFileSync(file, answer(row({})));
  const dry = await run(['--from', file, '--dry-run']);
  assert.deepEqual([dry.code, dry.written.length], [0, 0]);
  assert.match(dry.out, /#857: 25% of sessions with an exception, 0 new error types/);
  fs.writeFileSync(file, answer(row({ sessions: 0, exception_sessions: 0 })));
  const empty = await run(['--from', file, '--dry-run']);
  assert.match(empty.out, /#857: no session, so no figure \(0 of 0 sessions with an exception; 1\.0 of 7 days read\)/);
  fs.writeFileSync(file, answer(row({})));
  const wrote = await run(['--from', file]);
  assert.equal(wrote.code, 0);
  assert.deepEqual([wrote.written[0][0], wrote.written[0][1].length, wrote.written[0][1][0].exception_session_pct], ['train_events', 1, 25]);
  assert.match(wrote.out, /1 reading written/);
  const failed = await run(['--from', file], { appendImpl: async () => { throw new Error('403 denied'); } });
  assert.equal(failed.code, 1);
  assert.match(failed.err, /not written \(403 denied\)/);

  const older = await run(['--from', file], { readings: [{ train_issue: '857', ts: seconds('2026-10-22T00:00:00Z') }] });
  assert.deepEqual([older.code, older.written.length], [2, 0], 'the journal\'s own readings are checked against');
  fs.writeFileSync(file, answer(row({ from: '2026-10-19 00:00:00' })));
  const stale = await run(['--from', file]);
  assert.deepEqual([stale.code, stale.written.length], [2, 0]);
  assert.match(stale.err, /nothing written/);
  fs.writeFileSync(file, answer(row({}).replace('"sessions":4', '"sessions":5')));
  assert.equal((await run(['--from', file])).code, 2);
  assert.equal((await run(['--from', path.join(dir, 'missing.txt')])).code, 2);
  assert.equal((await run([])).code, 2);
  const unread = await main(['--query'], { out: () => {}, err: () => {}, token: () => 't', project: () => ({ id: PROJECT }), journal: async () => { throw new Error('no dataset'); } });
  assert.equal(unread, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
