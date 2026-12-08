// @ts-check
// A car's board values from its journal rows, pure (#1112): the metric writer (project-fields.mjs) and the status MCP's board tool share them.
import { isProductLive } from '../lib/product.mjs';
import { fieldTypes } from './board-fields.mjs';
import { local } from './ride.mjs';

/** @typedef {Record<string, any>} Row */
/** @typedef {{ car: Row, events?: Row[], reviews?: Row[], tests?: Row[] }} CarData */

// The views ask the same as `round IS NULL` (review_runs_latest): keep the two in step.
/** @param {Row} row */
export const isTrainReview = (row) => row?.round == null || row?.round === '';

/** @param {unknown} v */
const num = (v) => (v == null || v === '' ? null : Number(v));
/** @param {string} iso */
const ms = (iso) => Date.parse(iso);
/** @param {string | null} a @param {string | null} b */
const minutes = (a, b) => (a != null && b != null && ms(b) >= ms(a) ? Math.round((ms(b) - ms(a)) / 60000) : null);

/** @param {Row[]} tests */
export function testsPassedPct(tests) {
  const counted = tests.filter((t) => num(t.tests_total) != null && num(t.tests_passed) != null);
  const ran = counted.reduce((s, t) => s + Number(num(t.tests_total)) - (num(t.tests_skipped) ?? 0), 0);
  return ran > 0 ? share(counted.reduce((s, t) => s + Number(num(t.tests_passed)), 0), ran, 1) : null;
}

/** Never reads 100 while one is missing: 4,699 of 4,700 rounded to 100.0. @param {number} part @param {number} whole */
export function share(part, whole, decimals = 0) {
  const scale = 10 ** decimals;
  const pct = Math.round((100 * scale * part) / whole) / scale;
  return part < whole ? Math.min(pct, 100 - 1 / scale) : pct;
}

/** A fail on one commit and a pass on the next is a fix, not a flake, as v_flaky_files counts files. @param {Row[]} tests */
export function flakyRuns(tests) {
  // By when a run's verdict came, not when it was submitted.
  const end = (/** @type {Row} */ t) => ms(t.started_at) + (Number(t.wall_seconds) > 0 ? Number(t.wall_seconds) * 1000 : 0);
  const passedAt = (/** @type {unknown} */ commit) => tests.filter((t) => t.commit === commit && t.verdict === 'PASSED').map(end);
  return tests.filter((t) => t.verdict === 'FAILED' && t.commit && passedAt(t.commit).some((p) => p > end(t))).length;
}

/**
 * Minutes, or null when a moment is missing (never 0 for "unknown").
 * @param {Row[]} [events] @param {{ manual?: boolean, project?: string | null }} [options]
 */
export function timings(events = [], { manual = false, project } = {}) {
  const at = (/** @type {string} */ stage, pick = (/** @type {Row} */ _e) => true) => events.filter((e) => e.stage === stage && pick(e)).map((e) => e.ts).sort((a, b) => ms(a) - ms(b));
  const observed = (/** @type {Row} */ e) => String(e.event_id ?? '').includes(':observed:');
  const started = at('status_in_progress')[0] ?? null;
  const merged = at('merged').at(-1) ?? null;
  // An observed Done comes last: GitHub's workflow sets it at the merge, which made Release Time read ~0.
  const done = at('status_done', (e) => !observed(e)).at(-1) ?? at('production_verified').at(-1) ?? at('status_done').at(-1) ?? null;
  // The last Ready before that Done, so a Done set early by hand cannot leave Release Time empty.
  const ready = at('status_ready').filter((t) => !done || ms(t) <= ms(done)).at(-1) ?? null;
  const liveApp = events.filter((e) => isProductLive(e, project)).map((e) => e.ts).sort((a, b) => ms(a) - ms(b)).at(-1) ?? null;
  const devEnd = ready ?? merged ?? (manual ? done : null);
  // A car that shipped twice has no second Ready: with another release's Done after the Ready, start at the merge.
  const toolDones = at('status_done', (e) => !observed(e));
  const earlierRelease = done ? (toolDones.filter((t) => ms(t) < ms(done)).at(-1) ?? null) : null;
  const mergedBefore = done ? (at('merged').filter((t) => ms(t) <= ms(done)).at(-1) ?? null) : merged;
  const releaseStart = ready && !(earlierRelease && ms(earlierRelease) >= ms(ready)) ? ready : (mergedBefore ?? ready);
  return {
    'Dev Time (min)': minutes(started, devEnd),
    'Release Time (min)': manual ? null : minutes(releaseStart, done ?? liveApp),
  };
}

/** null clears the field. A cost with any unknown part is unknown: a partial sum would read as the whole. @param {CarData} data */
export function carFields({ car, events = [], reviews = [], tests = [] }) {
  const first = (/** @type {string} */ stage, pick = (/** @type {Row} */ _e) => true) => events.filter((e) => e.stage === stage && pick(e)).sort((a, b) => ms(a.ts) - ms(b.ts))[0]?.ts ?? null;
  const opened = first('pr_opened') ?? car.opened_at ?? null;
  const live = first('live', (e) => isProductLive(e)) ?? first('live');
  const passed = tests.filter((t) => t.verdict === 'PASSED').length;
  // A train-wide review is no round of the car's, and its findings are the train's: money only.
  const rounds = reviews.filter((r) => !isTrainReview(r));
  const paid = reviews.filter((r) => r.billing === 'platform key');
  const costs = [...reviews.map((r) => num(r.cost_usd)), ...tests.map((t) => num(t.cost_usd))];
  const sum = (/** @type {Row[]} */ rows, /** @type {string} */ k) => (rows.length && rows.every((r) => num(r[k]) != null) ? rows.reduce((s, r) => s + Number(num(r[k])), 0) : null);
  return {
    Version: car.version ?? null,
    'PR to live (min)': opened && live ? Math.round((ms(live) - ms(opened)) / 60000) : null,
    Rounds: rounds.length ? Math.max(...rounds.map((r) => num(r.round) ?? 0)) : null,
    'Test runs': tests.length,
    'Passed (%)': tests.length ? share(passed, tests.length) : null,
    'Tests passed (%)': testsPassedPct(tests),
    'Flaky runs': tests.length ? flakyRuns(tests) : null,
    ...timings(events),
    'Findings real': sum(rounds, 'verified_real'),
    'Findings false': sum(rounds, 'verified_false'),
    'Cost (USD)': costs.length && costs.every((c) => c != null) ? Math.round(costs.reduce((s, c) => Number(s) + Number(c), 0) * 100) / 100 : null,
    // None paid is 0, known; one paid run with no cost makes the total unknown.
    'To Pay (USD)': paid.every((r) => num(r.cost_usd) != null) ? Math.round(paid.reduce((s, r) => s + Number(num(r.cost_usd)), 0) * 100) / 100 : null,
    Live: live ? local(live).slice(0, 10) : null,
  };
}

/** Over ALL the issue's PRs, or the last PR written wins. The newest PR gives the version and Live. @param {CarData[]} datas */
export function combineCars(datas) {
  if (datas.length === 1) return carFields(datas[0]);
  // From the rows, not each PR's fields: no rows of a kind is 0 here; only a row with its value missing is unknown.
  const opened = (/** @type {CarData} */ d) => Date.parse(d.car.opened_at ?? '') || 0;
  const newest = /** @type {CarData} */ ([...datas].sort((a, b) => opened(a) - opened(b)).at(-1));
  const add = (/** @type {(number | null)[]} */ values) => (values.some((v) => v == null) ? null : values.reduce((s, v) => Number(s) + Number(v), 0));
  const own = (/** @type {CarData} */ d) => (d.reviews ?? []).filter((r) => !isTrainReview(r));
  const rounds = datas.map((d) => own(d).reduce((m, r) => Math.max(m, num(r.round) ?? 0), 0));
  const findings = (/** @type {string} */ k) => add(datas.flatMap((d) => own(d).map((r) => num(r[k]))));
  const money = (/** @type {Row[]} */ rows) => {
    const s = add(rows.map((r) => num(r.cost_usd)));
    return s == null ? null : Math.round(s * 100) / 100;
  };
  const runs = datas.reduce((s, d) => s + (d.tests ?? []).length, 0);
  const passed = datas.reduce((s, d) => s + (d.tests ?? []).filter((t) => t.verdict === 'PASSED').length, 0);
  const shipped = (/** @type {CarData} */ d) => Boolean(d.car.merged_at) || (d.events ?? []).some((e) => e.stage === 'merged' || e.stage === 'live');
  // None shipped is unknown, not 0: add([]) is 0.
  const shippedOnes = datas.filter(shipped);
  const live = shippedOnes.length ? add(shippedOnes.map((d) => carFields(d)['PR to live (min)'])) : null;
  const anyRound = datas.some((d) => own(d).length);
  return {
    ...carFields(newest),
    'PR to live (min)': live,
    Rounds: anyRound ? rounds.reduce((s, v) => s + v, 0) : null,
    'Test runs': runs,
    'Passed (%)': runs ? share(passed, runs) : null,
    'Tests passed (%)': testsPassedPct(datas.flatMap((d) => d.tests ?? [])),
    'Flaky runs': runs ? flakyRuns(datas.flatMap((d) => d.tests ?? [])) : null,
    'Findings real': anyRound ? findings('verified_real') : null,
    'Findings false': anyRound ? findings('verified_false') : null,
    'Cost (USD)': datas.some((d) => (d.reviews ?? []).length || (d.tests ?? []).length) ? money(datas.flatMap((d) => [...(d.reviews ?? []), ...(d.tests ?? [])])) : null,
    'To Pay (USD)': money(datas.flatMap((d) => (d.reviews ?? []).filter((r) => r.billing === 'platform key'))),
  };
}

/** Over every PR's cost row: a PR with no row yet makes both unknown, never a partial sum. @param {Row[]} rows @param {{ unpriced?: boolean }} [o] */
export function costTotals(rows, { unpriced = false } = {}) {
  const known = (/** @type {string} */ k) => !unpriced && rows.length > 0 && rows.every((r) => r[k] != null);
  const total = (/** @type {string} */ k) => rows.reduce((s, r) => s + Number(r[k]), 0);
  return {
    'API price (USD)': known('api_price_usd') ? Math.round(total('api_price_usd') * 100) / 100 : null,
    'Human equivalent (h)': known('human_hours') ? Math.round(total('human_hours') * 2) / 2 : null,
  };
}

/** Everything but Dev Time, Live and API price is empty, never 0. Train is train-board.mjs's. @param {{ events?: Row[], closedAt?: string | null, session?: Row | null }} o */
export function manualCarValues({ events = [], closedAt = null, session = null }) {
  /** @type {Record<string, unknown>} */
  const values = Object.fromEntries(Object.keys(fieldTypes((f) => f.writer === 'metrics' && f.name !== 'Train')).map((k) => [k, null]));
  values['Dev Time (min)'] = timings(events, { manual: true })['Dev Time (min)'];
  values.Live = closedAt ? local(closedAt).slice(0, 10) : null;
  values['API price (USD)'] = session && session.requests > 0 && !session.unpriced && !session.unmapped ? Math.round(session.costUsd * 100) / 100 : null;
  return values;
}
