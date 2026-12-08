// @ts-check
// A train's ride as rungs, from facts alone (#1111): ride-check.mjs reads them from the tracker and git, the status
// server from the journal and the snapshot; both print these lines.
import { CAR_GATING_REVIEWER } from '../lib/settings.mjs';
import { bqMs } from '../lib/time.mjs';
import { ofRepo } from '../quality/journal.mjs';
import { RECEIPTS } from '../quality/telemetry.mjs';
import { compare, parse, versionToken } from './version-words.mjs';

/** deployment.mjs's MARK, named here so the status server loads no installer. */
export const MARK = Object.freeze({ ok: '✅', bad: '❌' });
export const WAIT = '⏳';
export const UNKNOWN = '❔';
/** The rungs' evaluator revision (#1545): 2 since #1419's ⚪; raised whenever a rung's verdict changes. */
export const REVISION = 2;
/** A rung the installation chose to leave out (#1419): neither ❌, ⏳ nor ❔, so exitOf and verdictOf count it as none. */
const OFF = '⚪';
const STATES = Object.freeze(['draft', 'ready', 'running', 'arrived']);
/** Each a stage of STAGES (quality/reviews.mjs). */
export const RIDE = Object.freeze(['pr_opened', 'tests_end', 'review_landed', 'round_recorded', 'merged']);
/** A round back-filled at its review's file time reads a few ms before the review's own event (#1476). */
const SAME_LANDING_MS = 1000;
/** The first of each before the first of the next, within its slack in ms; a car's first cloud run comes before its PR, by design (cloud-tests.md). @type {readonly [string, string, number?][]} */
const BEFORE = Object.freeze([
  ['pr_opened', 'review_landed'],
  ['review_landed', 'round_recorded', SAME_LANDING_MS],
  ['tests_end', 'merged'],
  ['round_recorded', 'merged'],
]);
const Q = (/** @type {string} */ table) => `\`{{project}}.{{dataset}}.${table}\``;

/**
 * @typedef {Record<string, any>} Row
 * @typedef {{ mark: string, rung: string, text: string }} Line
 * @typedef {{ car: number, ack: 'taken' | 'rejected' | 'waiting', key?: string }} Ack
 * @typedef {'plan' | 'release' | 'closeOut' | 'retrospective' | 'telemetry'} Fact
 * @typedef {{ train: number, trains: Row[], plan: number[], cars: Row[], events: Row[], tests: Row[], reviews: Row[], closeoutReviewers: string[],
 *   release: { main: string | null, heading: boolean } | null, files: { version: string | null, changelog: string | null },
 *   closeOut: { number: number, closed: boolean } | null, retrospective: boolean, telemetry: { consent: string | null, acks: Ack[] | null },
 *   unknown?: Partial<Record<Fact, string>> }} Facts
 */

/** @param {Row} r */
const forced = (r) => r.forced === true || r.forced === 'true' || r.forced === '1';
/** @param {Row[]} rows @param {string} stage */
const firstAt = (rows, stage) => Math.min(...rows.filter((r) => r.stage === stage).map((r) => bqMs(r.ts) ?? Infinity));
/** @param {number[]} list */
const inList = (list) => (list.length ? list : [0]).map((n) => Number(n)).join(', ');

/** The journal's reads of a train's ride, the same text for every store and every reader. @param {number} train */
export const rideSql = (train) => ({
  trains: `SELECT state, forced, recorded_at, version FROM ${Q('trains')} WHERE train_issue = ${Number(train)} AND ${ofRepo(null, { raw: true })}`,
  cars: `SELECT pr, car_issue, state, merge_commit, repo FROM ${Q('cars_latest')} WHERE train_issue = ${Number(train)} AND ${ofRepo()}`,
});

/** @param {number} train @param {number[]} prs */
export const ridePrSql = (train, prs) => ({
  events: `SELECT pr, stage, ts FROM ${Q('car_events_latest')} WHERE pr IN (${inList(prs)}) AND stage IN (${RIDE.map((x) => `'${x}'`).join(', ')}) AND ${ofRepo()}`,
  tests: `SELECT car_pr, verdict FROM ${Q('test_runs_cars')} WHERE car_pr IN (${inList(prs)}) AND ${ofRepo()}`,
  reviews: `SELECT pr, round, gate, reviewer, train_issue FROM ${Q('review_runs_latest')} WHERE ((round IS NOT NULL AND pr IN (${inList(prs)})) OR (round IS NULL AND train_issue = ${Number(train)})) AND ${ofRepo()}`,
});

/** The newest version a trains row records. @param {Row[]} rows @returns {string | null} */
export const versionOf = (rows) => rows.filter((r) => r.version).sort((a, b) => (bqMs(a.recorded_at) ?? 0) - (bqMs(b.recorded_at) ?? 0)).at(-1)?.version ?? null;

/** @param {Row[]} rows */
function statesRung(rows) {
  const sorted = [...rows].sort((a, b) => (bqMs(a.recorded_at) ?? 0) - (bqMs(b.recorded_at) ?? 0));
  const first = (/** @type {string} */ state) => sorted.findIndex((r) => r.state === state);
  const seen = STATES.filter((s) => first(s) >= 0);
  const order = [...seen].sort((a, b) => first(a) - first(b));
  const line = (/** @type {string} */ mark, /** @type {string} */ text) => ({ mark, rung: 'states', text });
  if (first('ready') >= 0 && sorted.slice(first('ready') + 1).some(forced)) return line(MARK.bad, 'a forced move after ready: the ride was set back by hand');
  if (order.join() !== seen.join()) return line(MARK.bad, `out of order: ${order.join(' → ')}`);
  if (seen.includes('arrived') && seen.length < STATES.length) return line(MARK.bad, `arrived without ${STATES.filter((s) => !seen.includes(s)).join(', ')}`);
  if (seen.length === STATES.length) return line(MARK.ok, STATES.join(' → '));
  return line(WAIT, seen.length ? `${seen.join(' → ')}, waiting for ${STATES[seen.length]}` : 'no trains row yet: signal.mjs --set-state <train> draft records it');
}

/** @param {number} car @param {Row} merged @param {Pick<Facts, 'events' | 'tests' | 'reviews'>} f @returns {Line[]} */
function carRide(car, merged, { events, tests, reviews }) {
  const pr = Number(merged.pr);
  const mine = events.filter((e) => Number(e.pr) === pr);
  const missing = RIDE.filter((s) => !mine.some((e) => e.stage === s));
  const wrong = BEFORE.filter(([a, b, slack = 0]) => !missing.includes(a) && !missing.includes(b) && firstAt(mine, a) > firstAt(mine, b) + slack);
  const passed = tests.some((t) => Number(t.car_pr) === pr && t.verdict === 'PASSED');
  const gate = reviews.find((r) => Number(r.pr) === pr && r.round != null && r.reviewer === CAR_GATING_REVIEWER && String(r.gate ?? '').startsWith('PASS'));
  return [
    { mark: MARK.ok, rung: 'cars', text: `#${car}: PR #${merged.pr} merged` },
    wrong.length ? { mark: MARK.bad, rung: 'ride', text: `#${car}: ${wrong.map(([a, b]) => `${a} after ${b}`).join(', ')}` } : { mark: missing.length ? WAIT : MARK.ok, rung: 'ride', text: `#${car}: ${missing.length ? `no ${missing.join(', ')} in car_events yet` : RIDE.join(', ')}` },
    { mark: passed ? MARK.ok : WAIT, rung: 'tests', text: `#${car}: ${passed ? 'a run PASSED' : 'no run with the verdict PASSED yet'}` },
    { mark: gate ? MARK.ok : WAIT, rung: 'reviews', text: `#${car}: ${gate ? `${CAR_GATING_REVIEWER}'s gate ${gate.gate}, round ${gate.round}` : `no ${CAR_GATING_REVIEWER} review whose gate is PASS yet`}` },
  ];
}

/** Sub-issues unread: the journal's cars are walked, and no stray can be told. @param {Pick<Facts, 'train' | 'plan' | 'cars' | 'events' | 'tests' | 'reviews' | 'closeoutReviewers'> & { planWhy?: string }} f @returns {Line[]} */
function carRungs({ train, plan, planWhy, cars, events, tests, reviews, closeoutReviewers }) {
  /** @type {Line[]} */
  const out = [];
  const say = (/** @type {string} */ mark, /** @type {string} */ rung, /** @type {string} */ text) => out.push({ mark, rung, text });
  if (planWhy) say(UNKNOWN, 'cars', `#${train}'s sub-issues are not read (${planWhy}): the cars below are the journal's`);
  else if (!plan.length) return say(MARK.bad, 'cars', `#${train} has no sub-issue: a train's cars are linked as its sub-issues`), out;
  const walked = planWhy ? [...new Set(cars.map((c) => Number(c.car_issue)).filter((n) => n > 0))].sort((a, b) => a - b) : plan;
  for (const c of planWhy ? [] : cars.filter((x) => !plan.includes(Number(x.car_issue)))) say(MARK.bad, 'cars', `PR #${c.pr} rides #${train} for #${c.car_issue}, which is no sub-issue of it`);
  for (const car of walked) {
    const merged = cars.find((c) => Number(c.car_issue) === car && c.state === 'MERGED' && c.merge_commit);
    const open = cars.find((c) => Number(c.car_issue) === car);
    if (merged) out.push(...carRide(car, merged, { events, tests, reviews }));
    else say(WAIT, 'cars', `#${car}: ${open ? `PR #${open.pr} is ${String(open.state).toLowerCase()}` : 'no PR yet'}, waiting for its merge`);
  }
  const done = closeoutReviewers.filter((who) => reviews.some((r) => r.round == null && Number(r.train_issue) === train && r.reviewer === who));
  const owed = closeoutReviewers.filter((who) => !done.includes(who));
  say(owed.length ? WAIT : MARK.ok, 'reviews', `the close-out: ${owed.length ? `no train review yet by ${owed.join(', ')}` : `reviewed by ${done.join(', ')}`} (RT_CLOSEOUT_REVIEWERS)`);
  return out;
}

/** origin/main's version file and changelog as releaseRung reads them. @param {string | null} version @param {string | null} versionText @param {string | null} changelogText */
export function releaseFacts(version, versionText, changelogText) {
  const main = parse(versionToken(versionText));
  const said = parse(versionToken(version));
  const heading = said != null && String(changelogText ?? '').split('\n').some((l) => l.startsWith('## ') && compare(parse(versionToken(l.slice(3))) ?? [0, 0, 0, 0], said) === 0);
  return { main: main ? versionToken(versionText) : null, heading };
}

/** @param {string | null} version @param {{ main: string | null, heading: boolean, files: Facts['files'] }} f @returns {Line} */
function releaseRung(version, { main, heading, files }) {
  const line = (/** @type {string} */ mark, /** @type {string} */ text) => ({ mark, rung: 'release', text });
  const said = parse(versionToken(version));
  if (!said) return line(MARK.bad, 'no trains row records the version: signal.mjs records its **Version:** line with each move');
  if (!files.version || files.version === 'none' || !files.changelog) return line(MARK.bad, 'the product names no version file or changelog (RT_VERSION_FILE, RT_NOTES_CHANGELOG): a release cannot be read');
  const onMain = parse(versionToken(main));
  if (!onMain || compare(onMain, said) !== 0) return line(WAIT, `origin/main's ${files.version} is ${onMain ? onMain.join('.') : 'not readable'}, not ${said.join('.')} yet`);
  return heading ? line(MARK.ok, `${files.version} and ${files.changelog} on origin/main carry ${version}`) : line(WAIT, `${files.changelog} on origin/main has no heading for ${version} yet`);
}

/** @param {number} train @param {Facts['closeOut']} closeOut @returns {Line} */
const closeOutRung = (train, closeOut) => ({ mark: closeOut?.closed ? MARK.ok : WAIT, rung: 'close-out', text: closeOut ? `#${closeOut.number} ${closeOut.closed ? 'closed' : 'still open'}` : `no "Close-out: train #${train}" issue yet` });

/** @param {number} train @param {boolean} retro @returns {Line} */
const retroRung = (train, retro) => ({ mark: retro ? MARK.ok : WAIT, rung: 'retrospective', text: retro ? `a comment on #${train} opens with ## Retrospective` : `no comment on #${train} opens with ## Retrospective yet` });

/** As the outbox holds it; the salt is never made here. @param {Row[]} merged @param {Facts['telemetry']} f @returns {{ lines: Line[], keys: string[] }} */
function telemetryRung(merged, { consent, acks }) {
  const line = (/** @type {string} */ mark, /** @type {string} */ text) => ({ mark, rung: 'telemetry', text });
  if (consent !== 'on') return { lines: [line(OFF, 'off by choice: RT_TELEMETRY is off, so nothing is sent and nothing is checked')], keys: [] };
  if (!merged.length) return { lines: [line(WAIT, 'no merged car to look for yet')], keys: [] };
  if (!acks) return { lines: [line(WAIT, "no salt on this machine yet: the tick's export makes it after the train's arrival")], keys: [] };
  const read = (/** @type {Row} */ c) => acks.some((a) => a.car === Number(c.car_issue));
  if (!merged.some(read)) return { lines: [line(UNKNOWN, 'not read: the telemetry reading names none of these cars (the snapshot reads the trains it follows)')], keys: [] };
  const lines = merged.map((c) => {
    const car = Number(c.car_issue);
    const ack = acks.find((a) => a.car === car)?.ack;
    if (ack === 'taken') return line(MARK.ok, `#${car}: acknowledged by the receiver (202, or 409: taken before)`);
    if (ack === 'rejected') return line(MARK.bad, `#${car}: its envelope is in the outbox's rejected/ (its reason file beside it)`);
    if (ack !== 'waiting') return line(UNKNOWN, `#${car}: not read: the telemetry reading has no answer for it`);
    return line(WAIT, `#${car}: no 202 or 409 in ${RECEIPTS} yet: the tick exports and sends after the train's arrival`);
  });
  return { lines, keys: acks.filter((a) => a.key && merged.some((c) => Number(c.car_issue) === a.car)).map((a) => `#${a.car}: car_key ${a.key}`) };
}

/** Every rung from the facts; a fact named in `unknown` is a ❔ with its reason, never a guess. @param {Facts} f @returns {{ lines: Line[], keys: string[] }} */
export function evaluate(f) {
  const u = f.unknown ?? {};
  const unread = (/** @type {string} */ rung, /** @type {string} */ why) => ({ mark: UNKNOWN, rung, text: `not read: ${why}` });
  const plan = u.plan ? [...new Set(f.cars.map((c) => Number(c.car_issue)))] : f.plan;
  const merged = f.cars.filter((c) => c.state === 'MERGED' && c.merge_commit && plan.includes(Number(c.car_issue)));
  const sent = u.telemetry ? { lines: [unread('telemetry', u.telemetry)], keys: [] } : telemetryRung(merged, f.telemetry);
  const release = u.release || !f.release ? unread('release', u.release ?? 'no release facts') : releaseRung(versionOf(f.trains), { ...f.release, files: f.files });
  const lines = [
    statesRung(f.trains),
    ...carRungs({ ...f, planWhy: u.plan }),
    release,
    u.closeOut ? unread('close-out', u.closeOut) : closeOutRung(f.train, f.closeOut),
    u.retrospective ? unread('retrospective', u.retrospective) : retroRung(f.train, f.retrospective),
    ...sent.lines,
  ];
  return { lines, keys: sent.keys };
}

/** @param {Line[]} lines */
export const exitOf = (lines) => (lines.some((l) => l.mark === MARK.bad) ? 1 : lines.some((l) => l.mark === WAIT || l.mark === UNKNOWN) ? 2 : 0);

/** @param {Line[]} lines @returns {'arrived' | 'failed' | 'waiting' | 'unknown'} */
export const verdictOf = (lines) => (exitOf(lines) === 1 ? 'failed' : lines.some((l) => l.mark === WAIT) ? 'waiting' : lines.some((l) => l.mark === UNKNOWN) ? 'unknown' : 'arrived');

/** @param {Row | null} t @param {Row | null} ride @param {string | null} none @returns {{ fact: Facts['closeOut'], why: string | undefined }} */
function closeOutFact(t, ride, none) {
  const state = t?.closeout?.state ?? 'unread';
  if (none || state === 'unread') return { fact: null, why: none ?? 'the close-out was never read' };
  if (state !== 'filed') return { fact: null, why: undefined };
  if (ride?.closeout_open == null) return { fact: null, why: "the station has not read the close-out's state yet" };
  return { fact: { number: Number(t?.closeout?.issue), closed: ride.closeout_open === false }, why: undefined };
}

/**
 * The tracker's and the machine's facts as the snapshot carries them (#1111): its train's `ride` and its `telemetry`.
 * @param {number} train @param {Row | null} t the snapshot's train @param {Row | null} telemetry @param {string | null} why the snapshot unread
 * @returns {Pick<Facts, 'plan' | 'release' | 'closeOut' | 'retrospective' | 'telemetry'> & { unknown: Partial<Record<Fact, string>> }}
 */
export function statusFacts(train, t, telemetry, why) {
  const ride = t?.ride ?? null;
  const none = why ?? (!t ? `#${train} is not in the snapshot` : !ride ? `the snapshot names #${train} without its ride facts: the station's next tick reads them` : null);
  const missing = (/** @type {unknown} */ v, /** @type {string} */ what) => none ?? (v == null ? `the station has not read ${what} yet` : undefined);
  const closeOut = closeOutFact(t, ride, none);
  /** @type {Partial<Record<Fact, string>>} */
  const unknown = {
    plan: missing(ride?.sub_issues, 'its sub-issues'),
    release: missing(ride?.release, "origin/main's version file and changelog"),
    closeOut: closeOut.why,
    retrospective: missing(ride?.retrospective, "its issue's comments"),
    telemetry: telemetry ? undefined : 'the snapshot carries no telemetry status yet: `snapshot.mjs --now` writes it',
  };
  const acks = telemetry?.salted ? (telemetry.cars ?? []).filter((/** @type {Row} */ c) => c.train === train).map((/** @type {Row} */ c) => ({ car: c.car, ack: c.ack })) : null;
  return {
    plan: ride?.sub_issues ?? [],
    release: ride?.release ?? null,
    closeOut: closeOut.fact,
    retrospective: ride?.retrospective === true,
    telemetry: { consent: telemetry?.consent ?? null, acks },
    unknown: Object.fromEntries(Object.entries(unknown).filter(([, v]) => v)),
  };
}
