// @ts-check
// A train's progress, counted once by tw's stage rules (train/watch/train-bar.mjs stages()) from the snapshot's own facts (#1323).
import { beatCars, beatFresh, beatOf, runOrder } from '../beat-file.mjs';
import { isProductLive } from '../../lib/product.mjs';
import { CLOSEOUT_REVIEWERS } from '../../lib/settings.mjs';
import { runEvents, withBeat } from '../../quality/train-status.mjs';
import { complete, countOf, DOT, isIcon, stages } from '../watch/train-bar.mjs';
import { unknownSteps } from '../watch/train-closeout.mjs';
import { postedOf } from './closeout-reviews.mjs';

/** @typedef {{ name: string, dots: string, count?: string, icons?: string[] }} Stage */
/** @typedef {{ stages: Stage[], done: number, of: number, pct: number, current: string | null }} Progress */

const PR_STATE = { merged: 'MERGED', closed: 'CLOSED', review: 'OPEN', ready: 'OPEN', blocked: 'OPEN' };

/** A snapshot car as quality/train-status.mjs assembleCars makes it, so the status comment's own readers draw it. @param {any} c @param {boolean} closed its issue closed */
export function rideCarOf(c, closed = false) {
  const tests = (c.test_runs ?? []).map((/** @type {any} */ r) => ({ run_id: r.id, started_at: r.at, wall_seconds: r.seconds, commit: r.head, verdict: r.verdict }));
  const recorded = (c.events ?? []).filter((/** @type {any} */ e) => e.pr == null || e.pr === c.pr).map((/** @type {any} */ e) => ({ event_id: e.id, stage: e.stage, ts: e.at, reviewer: e.reviewer, head: e.head, detail: e.detail }));
  const ids = new Set(recorded.map((/** @type {any} */ e) => e.event_id));
  const events = [...recorded, ...tests.flatMap((/** @type {any} */ r) => runEvents(r, ids))];
  /** @type {Record<string, { rounds: number, kept: number, real: number, false: number, failed?: string }>} */
  const reviews = {};
  for (const v of c.review?.verdicts ?? []) {
    const was = reviews[v.reviewer] ?? { rounds: 0, kept: 0, real: 0, false: 0 };
    const failed = v.failed ?? was.failed;
    reviews[v.reviewer] = { rounds: was.rounds + (v.failed ? 0 : 1), kept: was.kept + (v.kept ?? 0), real: was.real + (v.real ?? 0), false: was.false + (v.false ?? 0), ...(failed ? { failed } : {}) };
  }
  const live = events.filter((e) => isProductLive(e)).at(-1) ?? events.filter((e) => e.stage === 'live').at(-1);
  const state = c.pr == null ? null : (PR_STATE[/** @type {keyof typeof PR_STATE} */ (c.state)] ?? (c.state === 'working' ? 'CLOSED' : null));
  return { issue: Number(c.car), title: c.title ?? null, closed, pr: c.pr ?? null, state, opened: c.opened_at ?? null, live: live?.ts ?? null, events, reviews, tests };
}

/** assembleCars' order: the conductor's run order, then the started cars by when their PR opened, then the plan's. @param {any[]} cars @param {number[]} order */
export function rideOrder(cars, order) {
  const started = cars.filter((c) => c.opened).sort((a, b) => Date.parse(a.opened) - Date.parse(b.opened));
  const ride = [...started, ...cars.filter((c) => !c.opened)];
  const place = new Map(order.map((n, i) => [n, i]));
  return place.size ? [...ride.filter((c) => place.has(c.issue)).sort((a, b) => Number(place.get(a.issue)) - Number(place.get(b.issue))), ...ride.filter((c) => !place.has(c.issue))] : ride;
}

/** A snapshot train's cars in the ride's order, its heartbeat laid over them. @param {any} train @param {{ now: string, closed: Set<number> }} o */
export function rideCars(train, { now, closed }) {
  const beat = beatOf(train.heartbeat);
  return { beat, rides: withBeat(rideOrder((train.cars ?? []).map((/** @type {any} */ c) => rideCarOf(c, closed.has(Number(c.car)))), runOrder(beat)), beat, { now }) };
}

/** @param {any} c a ride car */
export const carWord = (c) => (c.state === 'MERGED' ? (c.live ? 'live' : 'merged') : (c.beat ?? (c.pr ? 'open' : 'todo')));

/** @param {{ issue: number, state: string }} c @param {Set<number>} closed */
export const pastOf = (c, closed) => /^(merged|live|closed)/i.test(c.state) || closed.has(c.issue);

/**
 * A car the beat holds is running unless it is past development: a finished train's last beat never calls it so.
 * @param {{ issue: number, state: string }[]} cars changed in place @param {{ beat: any, closed: Set<number>, readAt: string }} o @returns the running cars
 */
export function markRunning(cars, { beat, closed, readAt }) {
  const held = beatCars(beat);
  const developing = cars.filter((c) => held.has(c.issue) && !pastOf(c, closed));
  const word = beatFresh(beat, new Date(readAt)) ? 'running' : 'running?';
  for (const c of developing) c.state = word;
  return developing;
}

/** @template {{ issue: number, state: string }} C @param {C[]} cars @param {Set<number>} closed */
export const barCarsOf = (cars, closed) => cars.map((c) => (closed.has(c.issue) ? { ...c, state: 'closed' } : c));

/** A `ready` train can still have unticked boxes. @param {{ state: string | null, go?: string } | null} head */
export function goOf(head) {
  if (!head?.state) return DOT.unknown;
  const go = String(head.go ?? '');
  if (/^[x-]+$/.test(go)) return !go.includes('-') ? DOT.done : go.includes('x') ? DOT.doing : DOT.todo;
  if (go) return DOT.unknown;
  return head.state === 'draft' ? DOT.todo : head.state === 'ready' ? DOT.unknown : DOT.done;
}

/** Every snapshot car merged, its PR closed, or its issue closed. @param {any[]} cars @param {Set<number>} closed */
export const noCarLeft = (cars, closed) => (cars ?? []).every((c) => ['merged', 'closed'].includes(c?.state) || closed.has(Number(c?.car)));

/**
 * The close-out as the bar reads it: none filed (or a train before its run) its steps still to come; filed and unread every step `?`.
 * #1106: never read is `?` only once no car is left to merge: before that it cannot exist, as it is filed after the last car.
 * @param {any} closeout @param {boolean} [carsDone]
 */
export function stepsOf(closeout, carsDone = true) {
  if (closeout?.state === 'filed') return closeout.steps ?? unknownSteps();
  return closeout?.state === 'unread' && carsDone ? unknownSteps() : null;
}

/**
 * #1280: `read` is false while the station has not read the filed close-out's comments, or one of them was unreadable.
 * @param {any} closeout the snapshot's @param {ReturnType<typeof import('./closeout-reviews.mjs').reviewsFromInputs> | undefined} reviews its ride's @param {boolean} [carsDone]
 */
export function reviewsFor(closeout, reviews, carsDone = true) {
  const filed = closeout?.state === 'filed' && reviews?.issue === closeout.issue ? reviews : null;
  const posted = Object.fromEntries(CLOSEOUT_REVIEWERS.map((name) => [name, postedOf(filed, name)]));
  if (closeout?.state === 'unread') return { posted, read: !carsDone };
  if (closeout?.state !== 'filed') return { posted, read: true };
  return { posted, read: Boolean(filed) && !filed.reviewers.some((r) => r.review === 'unreadable') };
}

/** @param {{ name: string, dots: string, count?: string }} s @returns {Stage} */
function stageOf(s) {
  const chars = [...s.dots];
  const icons = chars.filter(isIcon);
  return { name: s.name, dots: chars.filter((c) => !isIcon(c)).join(''), ...(s.count != null ? { count: s.count } : {}), ...(icons.length ? { icons } : {}) };
}

/** @param {any} facts what stages() takes @returns {Progress} */
export function progressFrom(facts) {
  const list = stages(facts);
  const { done, of, pct } = countOf(list);
  const split = list.map(stageOf);
  const current = (split.find((s) => s.dots.includes(DOT.doing)) ?? split.find((s) => !complete(s.dots)))?.name ?? null;
  return { stages: split, done, of, pct, current };
}

/** The stages as barLines and fillLine take them: each icon before its dot. @param {Progress} p */
export const barStages = (p) => p.stages.map((s) => ({ name: s.name, dots: s.icons ? [...s.dots].map((d, i) => `${s.icons?.[i] ?? ''}${d}`).join('') : s.dots, ...(s.count != null ? { count: s.count } : {}) }));

/** A snapshot train's progress, after its heartbeat and lanes are laid on. @param {any} train a train of snapshot.status @param {{ mainVersion: string | null, now: string }} o */
export function progressOf(train, { mainVersion, now }) {
  const closed = new Set((train.ride?.closed_sub_issues ?? []).map(Number));
  const { rides, beat } = rideCars(train, { now, closed });
  const cars = rides.map((c) => ({ issue: c.issue, state: carWord(c) }));
  markRunning(cars, { beat, closed, readAt: now });
  const carsDone = noCarLeft(train.cars, closed);
  const head = { state: train.state ?? null, version: train.version ?? null, ...(train.go != null ? { go: String(train.go) } : {}) };
  const { posted } = reviewsFor(train.closeout, train.ride?.closeout_reviews, carsDone);
  return progressFrom({ cars: barCarsOf(cars, closed), head, go: goOf(head), steps: stepsOf(train.closeout, carsDone), mainVersion, reviewsPosted: Object.values(posted).some(Boolean) });
}
