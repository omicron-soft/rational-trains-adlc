import { trainState } from '../journal.mjs';
import { timings } from '../statuses.mjs';
import { CAR_KEYS } from '../../lib/reviewers.mjs';
import { OLD_PRODUCTION } from '../../lib/product.mjs';
import { body, none, Q, rowsOf, stamp, structs, trainKey } from './fixture.mjs';

const APP = OLD_PRODUCTION.project;

// The answer comes from statuses.mjs's timings(), so the SQL and the board's rule cannot drift apart unseen.
// The fixture's lives are the first deployment's, which v_trains reads as the product's in every deployment (#443).
const T = (hm) => `2026-10-20T${hm.length === 5 ? `${hm}:00` : hm}Z`;
const status = (issue, stage, hm, key = hm) => ({ event_id: `#${issue}:${stage}:${key}`, pr: null, stage, ts: T(hm), detail: `#${issue}` });
const ride = (pr, stage, hm, detail = null) => ({ event_id: `${pr}:${stage}${detail ? `:${detail}` : ''}`, pr, stage, ts: T(hm), detail });
const car = (pr, carIssue, trainIssue, o) => ({ pr, car_issue: carIssue, train_issue: trainIssue, version: null, state: 'MERGED', branch: `feat/${carIssue}-car`, opened_at: null, merged_at: null, live_at: null, pr_to_live_min: null, ...o });
export const TRAINS_CASE = {
  cars: [
    car(9201, 9101, 9001, { opened_at: T('10:01'), merged_at: T('10:50'), live_at: T('14:02') }),
    car(9202, 9102, 9001, { state: 'CLOSED', opened_at: T('10:05') }),
    car(9203, 9102, 9001, { opened_at: T('11:00'), merged_at: T('11:40'), live_at: T('14:02') }),
    car(9204, 9103, 9001, { opened_at: T('10:35'), merged_at: T('11:10') }),
    car(9205, 9103, 9001, { opened_at: T('11:30'), merged_at: T('12:20'), live_at: T('14:02') }),
    car(9206, 9104, 9001, { version: '0.5.8.1', branch: 'fix/9104-hotfix', opened_at: T('12:40'), merged_at: T('13:00'), live_at: T('13:02'), pr_to_live_min: 22 }),
    car(9207, 9105, 9001, { state: 'OPEN', opened_at: T('13:35') }),
    car(9208, 9106, 9001, { opened_at: T('10:05'), merged_at: T('10:50') }),
    car(9209, 9106, 9001, { opened_at: T('11:05'), merged_at: T('11:20'), live_at: T('14:02') }),
    car(9210, 9107, 9001, { opened_at: T('09:05'), merged_at: T('09:40'), live_at: T('14:02') }),
    car(9212, 9108, 9001, { opened_at: T('07:05'), merged_at: T('07:25'), live_at: T('14:02') }),
    car(9299, 9001, null, { state: 'CLOSED', version: '0.5.8.0', branch: 'train/0.5.9', opened_at: T('13:40') }),
    car(9300, 9001, 9900, { version: '0.5.9.0', branch: 'train/0.5.9', opened_at: T('13:45'), merged_at: T('14:00'), live_at: T('14:02'), pr_to_live_min: 17 }),
    car(9311, 9111, 9002, { version: '0.1.301', opened_at: T('08:00'), merged_at: T('08:20'), live_at: T('08:22'), pr_to_live_min: 22 }),
    car(9312, 9112, 9002, { version: '0.1.302', opened_at: T('09:00'), merged_at: T('09:30'), live_at: T('09:34'), pr_to_live_min: 34 }),
    car(9313, 9113, 9002, { version: '0.1.303', opened_at: T('10:00'), merged_at: T('10:10'), live_at: T('10:13'), pr_to_live_min: 13 }),
    car(9321, 9121, 9003, { opened_at: T('15:05'), merged_at: T('15:30') }),
    car(9322, 9003, null, { state: 'OPEN', version: '0.5.10.0', branch: 'train/0.5.10', opened_at: T('15:40') }),
  ],
  events: [
    status(9101, 'status_in_progress', '10:00:00'),
    status(9101, 'status_in_progress', '10:00:07', 'observed:a'),
    status(9101, 'status_ready', '10:40:20'),
    status(9101, 'status_ready', '10:40:30', 'observed:b'),
    status(9101, 'status_done', '10:52:10', 'preview:abc'),
    status(9101, 'status_done', '10:52:20', 'observed:c'),
    ride(9201, 'merged', '10:50'),
    ride(9201, 'live', '14:02', APP),
    status(9102, 'status_in_progress', '10:03'),
    status(9102, 'status_ready', '11:30'),
    status(9102, 'status_done', '11:50', 'preview:def'),
    status(9102, 'status_ready', '11:55', 'observed:d'),
    ride(9203, 'merged', '11:40'),
    status(9103, 'status_in_progress', '10:30'),
    ride(9204, 'merged', '11:10'),
    ride(9205, 'merged', '12:20'),
    ride(9205, 'production_verified', '12:30', '0.5.9'),
    status(9104, 'status_in_progress', '12:35'),
    status(9104, 'status_ready', '12:55'),
    status(9104, 'status_done', '13:10', 'release:0.5.8.1'),
    ride(9206, 'merged', '13:00'),
    ride(9206, 'live', '13:02', APP),
    ride(9206, 'production_verified', '13:03', '0.5.8.1'),
    status(9105, 'status_in_progress', '13:30'),
    status(9106, 'status_in_progress', '10:00'),
    status(9106, 'status_ready', '10:45'),
    status(9106, 'status_done', '11:00', 'preview:aaa'),
    status(9106, 'status_done', '11:30', 'preview:bbb'),
    ride(9208, 'merged', '10:50'),
    ride(9209, 'merged', '11:20'),
    status(9107, 'status_in_progress', '09:00'),
    status(9107, 'status_ready', '09:30'),
    status(9107, 'status_done', '09:45', 'observed:e'),
    ride(9210, 'merged', '09:40'),
    status(9108, 'status_in_progress', '07:00'),
    status(9108, 'status_ready', '07:20'),
    status(9108, 'status_done', '07:28', 'preview:ghi'),
    ride(9212, 'merged', '07:25'),
    status(9001, 'status_in_progress', '06:00'),
    status(9001, 'status_ready', '13:50'),
    ride(9300, 'merged', '14:00'),
    ride(9300, 'live', '14:02', APP),
    ...[9311, 9312, 9313].flatMap((pr, i) => [ride(pr, 'merged', ['08:20', '09:30', '10:10'][i]), ride(pr, 'live', ['08:22', '09:34', '10:13'][i], APP)]),
    status(9121, 'status_in_progress', '15:00'),
    status(9121, 'status_ready', '15:20'),
    status(9121, 'status_done', '15:33', 'preview:jkl'),
    ride(9321, 'merged', '15:30'),
  ],
};

// Every v_cars column v_trains reads, typed, so a NULL in the fixture has a type.
const CAR_TYPES = {
  pr: 'INT64', car_issue: 'INT64', train_issue: 'INT64', train_url: 'STRING', version: 'STRING', state: 'STRING', branch: 'STRING',
  opened_at: 'TIMESTAMP', merged_at: 'TIMESTAMP', live_at: 'TIMESTAMP', pr_to_live_min: 'FLOAT64',
  rounds: 'INT64', test_runs: 'INT64', test_runs_passed: 'INT64', real_critical: 'INT64',
  ...Object.fromEntries(CAR_KEYS.flatMap((r) => ['kept', 'real', 'false'].map((k) => [`${r}_${k}`, 'INT64']))),
  review_cost_usd: 'FLOAT64', review_cost_unknown: 'INT64', test_cost_usd: 'FLOAT64', test_cost_unknown: 'INT64',
  to_pay_usd: 'FLOAT64', to_pay_unknown: 'INT64', api_price_usd: 'NUMERIC', human_hours: 'FLOAT64', rt_version: 'STRING', rt_versions: 'ARRAY<STRING>',
};
const EVENT_TYPES = { event_id: 'STRING', pr: 'INT64', stage: 'STRING', ts: 'TIMESTAMP', detail: 'STRING' };
export const FIXTURE_TYPES = { cars: CAR_TYPES, events: EVENT_TYPES };

export const TRAIN_COLUMNS = ['train_issue', 'cars', 'merged', 'released_once', 'release_pr', 'release_version', 'first_version', 'last_version', 'dev_time_min', 'dev_time_cars', 'median_release_time_min', 'release_time_cars', 'lead_time_hours', 'median_pr_to_live_min'];

const TRAIN_ROW_TYPES = { event_id: 'STRING', train_issue: 'INT64', recorded_at: 'TIMESTAMP', source: 'STRING', state: 'STRING', forced: 'BOOL', from_state: 'STRING', kind: 'STRING', short_name: 'STRING', version: 'STRING', detail: 'STRING' };
const TRAINS_LATEST_TYPES = { train_issue: 'INT64', state: 'STRING', state_rank: 'INT64', state_at: 'TIMESTAMP', forced_at: 'TIMESTAMP', kind: 'STRING', short_name: 'STRING', version: 'STRING', first_recorded_at: 'TIMESTAMP', last_recorded_at: 'TIMESTAMP', rows_written: 'INT64' };
const WHOLE_RUN_TYPES = { pr: 'INT64', train_issue: 'INT64', cost_usd: 'FLOAT64', billing: 'STRING', source: 'STRING', round: 'INT64', kept: 'INT64', verified_real: 'INT64', verified_false: 'INT64', design: 'INT64', unchecked: 'INT64', pending: 'INT64', head: 'STRING', reviewer: 'STRING', recorded_at: 'TIMESTAMP' };
const FINDING_TYPES = { pr: 'INT64', head: 'STRING', reviewer: 'STRING', kind: 'STRING', verdict: 'STRING', recorded_at: 'TIMESTAMP' };
export const PLANNING_SOURCES = Object.freeze(['grill', 'review']);

// Without `latestView` no train is recorded; `whole` are reviews of a whole train with no PR.
/** @param {Record<string, Array<Record<string, any>>>} [c] */
export function trainsSql(trainsView, c = TRAINS_CASE, { latestView = null, columns = TRAIN_COLUMNS } = {}) {
  const swap = (sql) =>
    body(sql)
      .replaceAll(`\`${Q}.v_cars\``, 'fx_cars')
      .replaceAll(`\`${Q}.car_events_latest\``, 'fx_events')
      .replaceAll(`\`${Q}.review_runs_latest\``, 'fx_whole_runs')
      .replaceAll(`\`${Q}.findings_latest\``, 'fx_findings')
      .replaceAll(`\`${Q}.trains_latest\``, 'fx_trains_latest');
  const latest = latestView && c.recorded?.length ? body(latestView).replaceAll(`\`${Q}.trains\``, 'fx_trains_raw') : none(TRAINS_LATEST_TYPES);
  return [
    'WITH fx_cars AS (SELECT * FROM UNNEST([',
    `    ${structs(c.cars, CAR_TYPES)}`,
    '  ])),',
    'fx_events AS (SELECT * FROM UNNEST([',
    `    ${structs(c.events, EVENT_TYPES)}`,
    '  ])),',
    `fx_whole_runs AS (${rowsOf(c.whole, WHOLE_RUN_TYPES)}),`,
    `fx_findings AS (${rowsOf(c.findings, FINDING_TYPES)}),`,
    `fx_trains_raw AS (${rowsOf(c.recorded, TRAIN_ROW_TYPES)}),`,
    `fx_trains_latest AS (${latest})`,
    `SELECT ${columns.join(', ')} FROM (${swap(trainsView)}) ORDER BY train_issue`,
  ].join('\n');
}

const at = (iso) => Date.parse(iso);
// APPROX_QUANTILES' middle: the fixture keeps odd counts, where it is the one middle value.
const middle = (values) => (values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : null);

/** @param {Record<string, Array<Record<string, any>>>} [c] */
export function trainsWant(c = TRAINS_CASE) {
  const isRelease = (r) => String(r.branch ?? '').startsWith('train/');
  const trains = [...new Set(c.cars.filter((r) => r.train_issue != null && !isRelease(r)).map((r) => r.train_issue))].sort((a, b) => a - b);
  return trains.map((train) => {
    const rows = c.cars.filter((r) => r.train_issue === train && !isRelease(r));
    const issues = [...new Set(rows.map((r) => r.car_issue))];
    const times = issues.map((issue) => {
      const newest = rows.filter((r) => r.car_issue === issue).sort((a, b) => (at(a.opened_at) || 0) - (at(b.opened_at) || 0)).at(-1);
      const events = c.events.filter((e) => (e.detail === `#${issue}` && e.stage.startsWith('status_')) || (e.pr === newest.pr && ['merged', 'live', 'production_verified'].includes(e.stage)));
      return timings(events, { project: OLD_PRODUCTION.project });
    });
    const devs = times.map((t) => t['Dev Time (min)']).filter((v) => v != null);
    const releases = times.map((t) => t['Release Time (min)']).filter((v) => v != null);
    const release = c.cars.filter((r) => r.car_issue === train && isRelease(r) && r.merged_at).sort((a, b) => at(a.merged_at) - at(b.merged_at)).at(-1) ?? null;
    const versions = rows.filter((r) => r.merged_at && r.version).sort((a, b) => at(a.merged_at) - at(b.merged_at)).map((r) => r.version);
    const lives = rows.map((r) => r.live_at).filter(Boolean).map(at);
    return {
      train_issue: train,
      cars: issues.length,
      merged: new Set(rows.filter((r) => r.state === 'MERGED').map((r) => r.car_issue)).size,
      released_once: release != null || rows.some((r) => r.version == null),
      release_pr: release?.pr ?? null,
      release_version: release?.version ?? null,
      first_version: versions[0] ?? null,
      last_version: versions.at(-1) ?? null,
      dev_time_min: devs.length ? devs.reduce((s, v) => s + v, 0) : null,
      dev_time_cars: devs.length,
      median_release_time_min: middle(releases),
      release_time_cars: releases.length,
      lead_time_hours: lives.length ? Math.round(((Math.max(...lives) - Math.min(...rows.map((r) => at(r.opened_at)).filter(Number.isFinite))) / 3600000) * 1e4) / 1e4 : null,
      median_pr_to_live_min: middle(rows.map((r) => r.pr_to_live_min).filter((v) => v != null)),
    };
  });
}

export function trainRow(r) {
  const n = (v) => (v == null ? null : Number(v));
  return {
    train_issue: n(r.train_issue),
    cars: n(r.cars),
    merged: n(r.merged),
    released_once: r.released_once === true || r.released_once === 'true',
    release_pr: n(r.release_pr),
    release_version: r.release_version ?? null,
    first_version: r.first_version ?? null,
    last_version: r.last_version ?? null,
    dev_time_min: n(r.dev_time_min),
    dev_time_cars: n(r.dev_time_cars),
    median_release_time_min: n(r.median_release_time_min),
    release_time_cars: n(r.release_time_cars),
    lead_time_hours: r.lead_time_hours == null ? null : Math.round(Number(r.lead_time_hours) * 1e4) / 1e4,
    median_pr_to_live_min: n(r.median_pr_to_live_min),
  };
}

// A train's state is the FURTHEST it reached since the newest forced move back, never the newest row (journal.mjs trainState).
const TS = (dayTime) => `2026-10-${dayTime}:00Z`;
const stateRow = (train, state, dayTime, o = {}) => ({
  event_id: `${train}:state:${state}${o.forced ? `:forced:${TS(dayTime)}` : ''}`,
  train_issue: train, recorded_at: TS(dayTime), source: 'signal', state, forced: false, from_state: null, kind: null, short_name: null, version: null, detail: null, ...o,
});
export const TRAIN_STATE_CASE = {
  rows: [
    stateRow(9701, 'draft', '13T10:00', { kind: 'cart', short_name: 'Fixture One', version: '0.5.30' }),
    stateRow(9701, 'ready', '13T11:00', { from_state: 'draft' }),
    stateRow(9701, 'running', '14T08:00', { from_state: 'ready' }),
    stateRow(9701, 'arrived', '15T20:00', { from_state: 'running' }),
    stateRow(9701, 'arrived', '15T20:05', { from_state: 'running' }),
    stateRow(9701, 'running', '15T21:00', { short_name: 'Fixture One, renamed' }),
    stateRow(9702, 'ready', '13T09:00', { version: '0.5.31' }),
    stateRow(9702, 'draft', '14T09:00', { forced: true, from_state: 'ready' }),
    stateRow(9703, 'running', '13T08:00'),
    stateRow(9703, 'ready', '13T12:00', { forced: true, from_state: 'running' }),
    stateRow(9703, 'running', '14T12:00', { from_state: 'ready' }),
    stateRow(9704, 'paused', '13T07:00', { version: '0.5.32' }),
  ],
};
const TRAIN_STATE_COLUMNS = ['train_issue', 'state', 'state_at', 'forced_at', 'kind', 'short_name', 'version'];

export function trainStatesSql(latestView, c = TRAIN_STATE_CASE) {
  return [
    `WITH fx_trains_raw AS (${rowsOf(c.rows, TRAIN_ROW_TYPES)})`,
    `SELECT train_issue, state, ${stamp('state_at')}, ${stamp('forced_at')}, kind, short_name, version FROM (${body(latestView).replaceAll(`\`${Q}.trains\``, 'fx_trains_raw')}) ORDER BY train_issue`,
  ].join('\n');
}

export function trainStatesWant(c = TRAIN_STATE_CASE) {
  const second = (iso) => (iso == null ? null : new Date(iso).toISOString().replace('.000Z', 'Z'));
  const trains = [...new Set(c.rows.map((r) => r.train_issue))].sort((a, b) => a - b);
  return trains.map((train) => {
    const rows = c.rows.filter((r) => r.train_issue === train).sort((a, b) => Date.parse(b.recorded_at) - Date.parse(a.recorded_at));
    const newest = (key) => rows.find((r) => r[key] != null)?.[key] ?? null;
    const st = trainState(c.rows, train);
    return { train_issue: train, state: st?.state ?? null, state_at: second(st?.state_at), forced_at: second(st?.forced_at), kind: newest('kind'), short_name: newest('short_name'), version: newest('version') };
  });
}

export const trainStateOf = (r) => Object.fromEntries(TRAIN_STATE_COLUMNS.map((name) => [name, r[name] == null ? null : name === 'train_issue' ? Number(r[name]) : String(r[name])]));

// A PR's own close-out row is already in v_cars: the train's whole-train reviews add only rows with no PR; a grill of
// the train adds nothing (rt#292).
export const TRAINS_RECORDED_CASE = {
  ...TRAINS_CASE,
  recorded: [
    stateRow(9001, 'running', '20T06:00'),
    stateRow(9001, 'arrived', '20T15:00', { kind: 'cart', short_name: 'Fixture Train', version: '0.5.9' }),
  ],
  whole: [
    { pr: null, train_issue: 9001, cost_usd: 0.5, billing: 'platform key', source: 'codex-train' },
    { pr: null, train_issue: 9001, cost_usd: null, billing: 'platform key', source: 'codex-train' },
    { pr: 9201, train_issue: 9001, cost_usd: 9, billing: 'platform key', source: 'codex-train' },
    { pr: null, train_issue: 9002, cost_usd: null, billing: 'credits', source: 'deepseek-train' },
    { pr: null, train_issue: 9001, cost_usd: 2, billing: 'platform key', source: 'grill' },
    { pr: null, train_issue: 9003, cost_usd: null, billing: 'platform key', source: 'grill' },
    // #1329, #1409: car rounds as quality/reviews.mjs writes them (0/0 and pending); 9205, 9203's round 2 and 9206's are unknown.
    { pr: 9205, train_issue: 9001, round: 1, kept: 2, verified_real: 0, verified_false: 0, design: 0, unchecked: 0, pending: 2, source: 'car-report' },
    // #1397: a second model's unjudged findings in the same round: still one round unknown.
    { pr: 9205, train_issue: 9001, round: 1, head: 'h9205', reviewer: 'gemini', kept: 1, verified_real: 0, verified_false: 0, design: 0, unchecked: 0, pending: 1, source: 'car-report' },
    { pr: 9203, train_issue: 9001, round: 1, kept: 1, verified_real: 1, verified_false: 0, design: 0, unchecked: 0, pending: 0, source: 'car-report' },
    { pr: 9203, train_issue: 9001, round: 2, kept: 2, verified_real: 1, verified_false: 0, design: 0, unchecked: 0, pending: 1, source: 'car-report' },
    { pr: 9204, train_issue: 9001, round: 1, kept: 1, verified_real: 0, verified_false: 0, design: 1, unchecked: 0, pending: 0, source: 'car-report' },
    { pr: 9206, train_issue: 9001, round: 1, kept: 3, verified_real: null, verified_false: null, source: 'car-report' },
    { pr: 9311, train_issue: 9002, round: 1, kept: 0, verified_real: 0, verified_false: 0, design: 0, unchecked: 0, pending: 0, source: 'car-report' },
    // #1397: 9208's kept finding is judged and its stray claim is not: known. 9209's kept finding waits, and an older
    // write's dropped claim is not the round's to take out: unknown.
    { pr: 9208, train_issue: 9001, round: 1, head: 'h9208', reviewer: 'sonnet', recorded_at: T('10:40'), kept: 1, verified_real: 1, verified_false: 0, design: 0, unchecked: 0, pending: 1, source: 'car-report' },
    { pr: 9209, train_issue: 9001, round: 1, head: 'h9209', reviewer: 'sonnet', recorded_at: T('11:10'), kept: 1, verified_real: 0, verified_false: 1, design: 0, unchecked: 0, pending: 1, source: 'car-report' },
  ],
  findings: [
    { pr: 9208, head: 'h9208', reviewer: 'sonnet', kind: 'kept', verdict: 'real', recorded_at: T('10:40') },
    { pr: 9208, head: 'h9208', reviewer: 'sonnet', kind: 'stray', verdict: 'pending', recorded_at: T('10:40') },
    { pr: 9209, head: 'h9209', reviewer: 'sonnet', kind: 'kept', verdict: 'pending', recorded_at: T('11:10') },
    { pr: 9209, head: 'h9209', reviewer: 'sonnet', kind: 'stray', verdict: 'false', recorded_at: T('11:10') },
    { pr: 9209, head: 'h9209', reviewer: 'sonnet', kind: 'dropped', verdict: 'pending', recorded_at: T('11:00') },
  ],
};
export const TRAIN_RECORDED_COLUMNS = ['train_issue', 'state', 'state_from', 'version', 'kind', 'short_name', 'review_cost_usd', 'review_cost_unknown', 'to_pay_usd', 'to_pay_unknown', 'findings_unknown'];

const looseOf = (w, findings) => findings.filter((f) => f.pr === w.pr && f.head === w.head && f.reviewer === w.reviewer && f.kind !== 'kept' && (f.verdict ?? 'pending') === 'pending' && at(f.recorded_at) >= at(w.recorded_at)).length;
const unverifiedRound = (w, findings) => (w.kept ?? 1) > 0 && ((w.pending ?? 0) - looseOf(w, findings) > 0 || (w.verified_real ?? 0) + (w.verified_false ?? 0) + (w.design ?? 0) + (w.unchecked ?? 0) === 0);

export function trainsRecordedWant(c = TRAINS_RECORDED_CASE) {
  const sum = (values) => (values.some((v) => v != null) ? values.filter((v) => v != null).reduce((a, b) => a + Number(b), 0) : null);
  return trainsWant(c).map((t) => {
    const rows = c.cars.filter((r) => r.train_issue === t.train_issue && !String(r.branch ?? '').startsWith('train/'));
    const lives = rows.map((r) => r.live_at).filter(Boolean).map(at);
    const releaseLive = t.release_pr ? c.cars.find((r) => r.pr === t.release_pr)?.live_at ?? null : null;
    const released = t.released_once ? releaseLive : t.merged === t.cars && lives.length ? lives : null;
    const st = trainState(c.recorded ?? [], t.train_issue);
    const recorded = (c.recorded ?? []).filter((r) => r.train_issue === t.train_issue).sort((a, b) => Date.parse(b.recorded_at) - Date.parse(a.recorded_at));
    const newest = (key) => recorded.find((r) => r[key] != null)?.[key] ?? null;
    const whole = (c.whole ?? []).filter((w) => w.pr == null && w.train_issue === t.train_issue && !PLANNING_SOURCES.includes(w.source));
    const paid = whole.filter((w) => w.billing === 'platform key');
    const plus = (cars, more) => (whole.length ? (cars ?? 0) + more : cars);
    return {
      train_issue: t.train_issue,
      state: st?.state ?? (released ? 'arrived' : 'running'),
      state_from: st ? 'recorded' : 'derived',
      version: newest('version') ?? t.release_version ?? t.last_version,
      kind: newest('kind'),
      short_name: newest('short_name'),
      // Unknown on both sides stays unknown, never $0.
      review_cost_usd: sum(rows.map((r) => r.review_cost_usd)) == null && sum(whole.map((w) => w.cost_usd)) == null ? null : plus(sum(rows.map((r) => r.review_cost_usd)), sum(whole.map((w) => w.cost_usd)) ?? 0),
      review_cost_unknown: plus(sum(rows.map((r) => r.review_cost_unknown)), whole.filter((w) => w.cost_usd == null).length),
      to_pay_usd: plus(sum(rows.map((r) => r.to_pay_usd)), paid.reduce((a, w) => a + (w.cost_usd ?? 0), 0)),
      to_pay_unknown: plus(sum(rows.map((r) => r.to_pay_unknown)), paid.filter((w) => w.cost_usd == null).length),
      findings_unknown: new Set((c.whole ?? []).filter((w) => rows.some((r) => r.pr === w.pr) && w.round != null && unverifiedRound(w, c.findings ?? [])).map((w) => `${w.pr}:${w.round}`)).size,
    };
  });
}

export const trainRecordedRow = (r) => Object.fromEntries(TRAIN_RECORDED_COLUMNS.map((name) => [name, r[name] == null ? null : ['state', 'state_from', 'version', 'kind', 'short_name'].includes(name) ? String(r[name]) : Math.round(Number(r[name]) * 1e4) / 1e4]));

// A recorded row or a whole-train review must never change a TRAIN_COLUMNS value of any live train.
export function trainsUnchangedSql(trainsView) {
  const cols = TRAIN_COLUMNS.join(', ');
  const without = body(trainsView)
    .replaceAll(`\`${Q}.trains_latest\``, `(SELECT * FROM \`${Q}.trains_latest\` WHERE FALSE)`)
    .replaceAll(`\`${Q}.review_runs_latest\``, `(SELECT * FROM \`${Q}.review_runs_latest\` WHERE FALSE)`);
  return [
    `WITH live AS (SELECT ${cols} FROM \`${Q}.v_trains\`),`,
    `bare AS (SELECT ${cols} FROM (${without}))`,
    'SELECT (SELECT COUNT(*) FROM live) AS n_rows,',
    '  (SELECT COUNT(*) FROM (SELECT TO_JSON_STRING(l) AS j FROM live AS l EXCEPT DISTINCT SELECT TO_JSON_STRING(b) FROM bare AS b)) AS differ,',
    "  (SELECT COUNTIF(state NOT IN ('draft', 'ready', 'running', 'arrived', 'closed') OR state_from NOT IN ('recorded', 'derived')) FROM `" + Q + '.v_trains`) AS bad_state',
  ].join('\n');
}

export const trainsLatestInvariantsSql = (keyed = false) => `SELECT COUNT(*) AS n_rows, COUNT(*) - COUNT(DISTINCT ${trainKey(keyed)}) AS train_twice, COUNTIF(state IS NULL) AS no_state FROM \`${Q}.trains_latest\``;
