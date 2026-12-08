// @ts-check
// #1597: every reader of a PR's review rounds. Once the journal's authority is recorded the rounds are its rows, and
// rounds-<pr>.json is their cache, written from them; until then the file, as before.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readSwitch } from '../../lib/env-names.mjs';
import { readJson, stateDir } from '../../lib/files.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';

/** @param {number} pr @param {string} [dir] */
export const roundsFile = (pr, dir = reviewsDir()) => path.join(dir, `rounds-${Number(pr)}.json`);
export const activeMarker = () => path.join(stateDir(), 'review-rounds-active.json');

const why = (/** @type {any} */ error) => String(error?.message ?? error).split('\n')[0].slice(0, 200);

/** @param {number} pr @param {string} [dir] @returns {any[]} */
export function cachedRounds(pr, dir = reviewsDir()) {
  const rounds = readJson(roundsFile(pr, dir));
  return Array.isArray(rounds) ? rounds : [];
}

/** @param {string} file @param {any[]} rounds */
export function saveCache(file, rounds) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(rounds, null, 2));
}

/**
 * #1593: a PR's rounds from its rows (the newest per round), the newest write's alone. No row is `none` only once an
 * import is recorded, else `unimported`; a write with a place missing is `incomplete`: neither is ever "no rounds".
 * @param {{ round: any, rounds: any, body: string, recorded_ms: any }[]} rows @param {{ imported: boolean }} o
 * @returns {{ state: 'journal' | 'none' | 'unimported' | 'incomplete', rounds: any[] | null }}
 */
export function roundsOfRows(rows, { imported }) {
  if (!rows.length) return imported ? { state: 'none', rounds: [] } : { state: 'unimported', rounds: null };
  const at = (r) => Number(r.recorded_ms);
  const newest = Math.max(...rows.map(at));
  const write = rows.filter((r) => at(r) === newest).sort((a, b) => Number(a.round) - Number(b.round));
  const whole = write.length === Number(write[0].rounds) && write.every((r, i) => Number(r.round) === i + 1);
  return whole ? { state: 'journal', rounds: write.map((r) => JSON.parse(r.body)) } : { state: 'incomplete', rounds: null };
}

/**
 * #1719 (L2): the journal keeps each round scrubbed; this host's raw copy stands for it wherever it scrubs to the same body.
 * @param {any[]} rounds @param {unknown} cached @param {(round: any) => any} scrubbed
 */
function rawWhereSame(rounds, cached, scrubbed) {
  const raw = Array.isArray(cached) ? cached : [];
  return rounds.map((r) => raw.find((c) => c?.head === r.head && JSON.stringify(scrubbed(c)) === JSON.stringify(r)) ?? r);
}

/** @typedef {{ ask: (sql: string) => Promise<any[]>, sql: (prs?: number[], o?: { host?: string }) => Record<string, string>, active: string, write: (tables: object) => Promise<{ ok: boolean }>, importHere: () => Promise<{ done: boolean }> }} Journal */

/** Imported here alone: the slim reviewer image, which loads this file, has no quality/ (#1597, the grill's G3). @returns {Promise<Journal>} */
export async function writeJournal() {
  const [j, r] = await Promise.all([import('../../quality/journal.mjs'), import('../../quality/record.mjs')]);
  const token = j.gcloudToken();
  return { ask: (sql) => j.query(sql, { token, from: 'write' }), sql: j.reviewRoundsSql, active: j.ROUNDS_ACTIVE, write: (tables) => r.record(tables), importHere: async () => (await import('./rounds-import.mjs')).importOnce() };
}

/** @param {string} marker @param {object} what */
function keepMark(marker, what) {
  try {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, JSON.stringify(what));
  } catch (error) {
    process.stderr.write(`== review rounds: this host did not keep the journal's activation (${why(error)}): it reads it from the journal again\n`);
  }
}

/** @param {Journal} journal @param {string} marker */
async function activeIn(journal, marker) {
  if (fs.existsSync(marker)) return true;
  if (!(await journal.ask(journal.sql().active)).length) return false;
  keepMark(marker, { read: new Date().toISOString() });
  return true;
}

/**
 * PR `pr`'s rounds by this host's stage: once the activation is recorded, the journal's rows, and an unreadable journal or
 * history refused, never the file in their place; before it, the file. `keep` writes the journal's into the cache, which
 * the car report's own reads then take.
 * @param {number} pr
 * @param {{ dir?: string, file?: string, read?: (file: string) => any, journal?: () => Promise<Journal>, env?: NodeJS.ProcessEnv, marker?: string, keep?: boolean, now?: Date, warn?: (line: string) => void }} [o]
 * @returns {Promise<{ rounds: any[] | null, from: 'file' | 'journal', file: string, refusal: string | null }>}
 */
export async function loadRounds(pr, { dir = reviewsDir(), file = roundsFile(pr, dir), read = readJson, journal = writeJournal, env = process.env, marker = activeMarker(), keep = true, now = new Date(), warn = roundsWarn } = {}) {
  const fromFile = () => {
    const rounds = read(file);
    return { rounds: Array.isArray(rounds) ? rounds : null, from: /** @type {const} */ ('file'), file, refusal: null };
  };
  if (readSwitch('QUALITY_OFF', env) === '1') return fromFile();
  const refused = (/** @type {string} */ what) => ({ rounds: null, from: /** @type {const} */ ('journal'), file, refusal: `PR #${pr}'s review rounds: the journal is their authority since its activation (car-report.mjs --activate-rounds), and ${what}: ${path.basename(file)} is not read in its place (#1597)` });
  let j;
  try {
    j = await journal();
    if (!(await activeIn(j, marker))) return fromFile();
  } catch (error) {
    return fs.existsSync(marker) ? refused(`it could not be read (${why(error)})`) : fromFile();
  }
  try {
    const got = await journalRounds(j, pr, { file, read, now, warn });
    if (typeof got === 'string') return refused(got);
    const cached = read(file);
    // Imported here alone, as writeJournal's: report-rounds.mjs reads quality/, which the slim image has not.
    const rounds = rawWhereSame(got, cached, (await import('./report-rounds.mjs')).scrubbedRound);
    if (keep && (rounds.length || cached != null)) saveCache(file, rounds);
    return { rounds, from: 'journal', file, refusal: null };
  } catch (error) {
    return refused(`it could not be read (${why(error)})`);
  }
}

/** The journal's rounds of `pr`, or why they are not established. @param {Journal} j @param {number} pr @param {{ file: string, read: (file: string) => any, now: Date, warn: (line: string) => void }} o @returns {Promise<any[] | string>} */
async function journalRounds(j, pr, { file, read, now, warn }) {
  // Another host's activation and import establish none of this host's files: they go in first (Sonnet's R1S1).
  if (!(await j.importHere()).done) return "this host's rounds files are not imported, so their history is not established";
  const name = path.basename(file);
  const got = await settle(j, { pr, cached: read(file), rows: await j.ask(j.sql([pr]).rounds), now, name });
  if (typeof got === 'string') return got;
  if (got.lacked.length) warn(`PR #${pr}: the journal lacked ${lackedOf(got.lacked, name)}, now written to it with its own, ${got.rounds.length} in all (#1794)`);
  return got.rounds;
}

/** @param {string} line */
const roundsWarn = (line) => process.stderr.write(`== review rounds: ${line}\n`);
const headsOf = (/** @type {any[]} */ rounds) => rounds.map((r) => String(r.head).slice(0, 7)).join(', ');
const lackedOf = (/** @type {any[]} */ missing, /** @type {string} */ name) => `${missing.length} round${missing.length > 1 ? 's' : ''} of ${name} (${headsOf(missing)})`;
const TRIES = 3;

/**
 * #1794: this PR's `rows` with the cached rounds they lack written over them, each write stamped after the newest row read
 * and read back, so another host's later or clock-skewed write never hides it (Codex's C1, C2).
 * @param {Journal} j @param {{ pr: number, cached: unknown, rows: any[], now: Date, name: string }} o
 * @returns {Promise<{ rounds: any[], lacked: any[] } | string>}
 */
async function settle(j, { pr, cached, rows, now, name }) {
  /** @type {any[]} */
  let lacked = [];
  for (let wrote = 0; ; wrote++) {
    const out = roundsOfRows(rows, { imported: true });
    if (!out.rounds) return 'its newest write of them has a round missing';
    const { missing, rounds } = withCached(out.rounds, cached);
    if (!missing.length) return { rounds: out.rounds, lacked };
    if (!wrote) lacked = missing;
    if (wrote === TRIES) return `it still lacks ${lackedOf(missing, name)} after ${TRIES} writes of them, each overtaken by another write`;
    const failed = await writeRounds(j, pr, rounds, stampAfter(rows, now));
    if (failed) return `it lacks ${lackedOf(missing, name)}, which could not be written to it (${failed})`;
    rows = await j.ask(j.sql([pr]).rounds);
  }
}

/** @param {any[]} rows @param {Date} now */
const stampAfter = (rows, now) => new Date(Math.max(now.getTime(), Date.now(), ...rows.map((r) => Number(r.recorded_ms) + 1).filter(Number.isFinite)));

/**
 * #1794: the journal's rounds with each cached round whose head they lack, placed after the cached round before it, so a
 * round saved before the activation or under an older release is never replaced by a journal that never had it.
 * @param {any[]} rounds @param {unknown} cached @returns {{ missing: any[], rounds: any[] }}
 */
export function withCached(rounds, cached) {
  const heads = new Set(rounds.map((r) => r?.head));
  const own = Array.isArray(cached) ? cached.filter((c) => typeof c?.head === 'string') : [];
  const missing = own.filter((c) => !heads.has(c.head));
  const merged = [...rounds];
  for (const c of missing) {
    const before = own.slice(0, own.indexOf(c)).map((x) => x.head);
    merged.splice(merged.findLastIndex((r) => before.includes(r?.head)) + 1, 0, c);
  }
  return { missing, rounds: merged };
}

/** Every round of `pr` in one write at `at`; why not, or null. @param {Journal} j @param {number} pr @param {any[]} rounds @param {Date} at */
async function writeRounds(j, pr, rounds, at) {
  try {
    const { roundRows } = await import('./report-rounds.mjs');
    return (await j.write({ review_rounds: roundRows({ pr, rounds, recordedAt: at.toISOString(), source: 'reconcile' }) }))?.ok ? null : 'its rows were not written';
  } catch (error) {
    return why(error);
  }
}

const ROUNDS_NAME = /^rounds-(\d+)\.json$/;

/**
 * #1794: the machine step's, before it records the activation: each rounds file here holding a round the journal lacks,
 * written to it with the journal's rounds of that PR; a PR whose newest write has a round missing is `failed`.
 * @param {{ journal?: () => Promise<Journal>, dir?: string, read?: (file: string) => any, now?: Date }} [o]
 * @returns {Promise<{ written: number[], failed: string[] }>}
 */
export async function reconcileRounds({ journal = writeJournal, dir = reviewsDir(), read = readJson, now = new Date() } = {}) {
  const prs = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).map((f) => Number(ROUNDS_NAME.exec(f)?.[1] ?? 0)).filter((pr) => pr > 0).sort((a, b) => a - b);
  /** @type {{ written: number[], failed: string[] }} */
  const out = { written: [], failed: [] };
  if (!prs.length) return out;
  const j = await journal();
  const rows = await j.ask(j.sql(prs).rounds);
  for (const pr of prs) {
    const file = roundsFile(pr, dir);
    const got = await settle(j, { pr, cached: read(file), rows: rows.filter((r) => Number(r.pr) === pr), now, name: path.basename(file) });
    if (typeof got === 'string') out.failed.push(`PR #${pr}'s rounds in the journal: ${got}`);
    else if (got.lacked.length) out.written.push(pr);
  }
  return out;
}

/** loadRounds, its refusal thrown. @param {number} pr @param {Parameters<typeof loadRounds>[1]} [o] */
export async function roundsOrRefuse(pr, o) {
  const loaded = await loadRounds(pr, o);
  if (loaded.refusal) throw new Error(loaded.refusal);
  return loaded;
}

/**
 * `car-report.mjs --activate-rounds`: the journal made the rounds' authority, refused while its table, its view or this
 * host's import is missing; recorded as a journal_identity row, and on this host. `once`: nothing written where one is (#1745). Its exit code.
 * @param {{ journal?: () => Promise<Journal>, host?: string, marker?: string, now?: Date, env?: NodeJS.ProcessEnv, say?: (line: string) => void, once?: boolean }} [o]
 */
export async function activateCommand({ journal = writeJournal, host = os.hostname(), marker = activeMarker(), now = new Date(), env = process.env, say = (line) => process.stdout.write(`${line}\n`), once = false } = {}) {
  const refuse = (/** @type {string} */ what) => (say(`FAIL  review rounds: not activated: ${what}`), 1);
  if (readSwitch('QUALITY_OFF', env) === '1') return refuse('RT_QUALITY_OFF=1 writes no row');
  let j;
  try {
    j = await journal();
  } catch (error) {
    return refuse(`the journal could not be opened (${why(error)})`);
  }
  const sql = j.sql([], { host });
  if (once) {
    let active;
    try {
      active = await j.ask(sql.active);
    } catch (error) {
      return refuse(`its row cannot be read (${why(error)})`);
    }
    if (active.length) {
      keepMark(marker, { read: now.toISOString() });
      return (say(`OK  review rounds: the journal is their authority already (activated on ${active[0].value}): nothing written to it`), 0);
    }
  }
  const steps = [
    [sql.table, 'the table review_rounds cannot be read', 'bash quality/setup.sh --tables'],
    [sql.view, 'the view review_rounds_latest cannot be read', 'bash quality/setup.sh --views'],
    [sql.importedHere, `no import of ${host}'s rounds files is recorded`, 'car-report.mjs --import-rounds'],
  ];
  for (const [text, what, first] of steps) {
    let rows;
    try {
      rows = await j.ask(text);
    } catch (error) {
      return refuse(`${what} (${why(error)}): run ${first} first`);
    }
    if (text === sql.importedHere && !rows.length) return refuse(`${what}: run ${first} first`);
  }
  const at = now.toISOString();
  if (!(await j.write({ journal_identity: [{ key: j.active, value: host, recorded_at: at }] }))?.ok) return refuse('its row was not written');
  keepMark(marker, { host, at });
  say(`OK  review rounds: the journal is their authority from ${at} (${host}); the rounds files are its cache`);
  return 0;
}
