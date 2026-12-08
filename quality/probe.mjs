#!/usr/bin/env node
// @ts-check
//   node rational-trains/quality/probe.mjs           probe, push on a change of state, write the rows
//   node rational-trains/quality/probe.mjs --check   the targets file's path when it holds valid targets, nothing
//                                                    when there is none (exit 0); exit 1 naming what is wrong
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainModule, loadSettings, NONE, REPO_ROOT } from '../lib/settings.mjs';
import { ago, utcMinute } from '../lib/time.mjs';
import { append, gcloudToken, metadataToken, ofRepo, query } from './journal.mjs';

export const TABLE = 'probe_runs';
export const TIMEOUT_MS = 10_000;
export const DOWN_AFTER = 2;
/** More than this between two runs of a target is a probe gap: the runs either side are not in a row (v_incidents). */
export const GAP_MS = 15 * 60_000;
const LOOKBACK_DAYS = 365;
const METHODS = Object.freeze(['GET', 'HEAD', 'OPTIONS']);
const FIELDS = Object.freeze(['name', 'url', 'method', 'status', 'body']);
const NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const NOTIFY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'train', 'notify.sh');

/** @typedef {{ name: string, url: string, method: string, status: number, body: string | null }} Target */
/** @typedef {{ target: string, ok: boolean, status: number | null, latency_ms: number, reason: string | null }} Result */
/** @typedef {{ fails: number, since: number | null, pushed: string | null, downSince: number | null, upAt?: number | null, gapped?: boolean, lastAt?: number | null }} Streak */

/** @param {{ get: (key: string) => string | null | undefined }} [settings] */
export function targetsFile(settings = loadSettings()) {
  const value = settings.get('probeTargets');
  return value == null || value === NONE ? null : value;
}

/**
 * A targets file's text as its targets, each checked; throws naming the file and the target.
 * @param {string} text
 * @param {string} file
 * @returns {Target[]}
 */
export function parseTargets(text, file) {
  let list;
  try {
    list = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: not JSON (${/** @type {Error} */ (error).message})`);
  }
  if (!Array.isArray(list) || !list.length) throw new Error(`${file}: not a list of targets`);
  const seen = new Set();
  return list.map((t, i) => {
    const where = `${file}: target ${i + 1}`;
    if (t == null || typeof t !== 'object' || Array.isArray(t)) throw new Error(`${where} is not an object`);
    const unknown = Object.keys(t).filter((k) => !FIELDS.includes(k));
    if (unknown.length) throw new Error(`${where}: unknown fields ${unknown.join(', ')} (a target has ${FIELDS.join(', ')})`);
    if (typeof t.name !== 'string' || !NAME.test(t.name)) throw new Error(`${where}: name is not lowercase letters, digits, . _ and -`);
    if (seen.has(t.name)) throw new Error(`${where}: ${t.name} is named twice`);
    seen.add(t.name);
    let url;
    try {
      url = new URL(t.url);
    } catch {
      url = null;
    }
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error(`${where} (${t.name}): url is not an http(s) address without credentials`);
    const method = t.method ?? 'GET';
    if (!METHODS.includes(method)) throw new Error(`${where} (${t.name}): method is not one of ${METHODS.join(', ')}`);
    const status = t.status ?? 200;
    if (!Number.isInteger(status) || status < 100 || status > 599) throw new Error(`${where} (${t.name}): status is not an HTTP status`);
    const body = t.body ?? null;
    if (body !== null && (typeof body !== 'string' || !body)) throw new Error(`${where} (${t.name}): body is not a non-empty string`);
    return { name: t.name, url: url.href, method, status, body };
  });
}

/**
 * One target probed: redirects are not followed, so a target's status is the one its address answers.
 * @param {Target} target
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [o]
 * @returns {Promise<Result>}
 */
export async function probeTarget(target, { fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const start = performance.now();
  const result = (/** @type {boolean} */ ok, /** @type {number | null} */ status, /** @type {string | null} */ reason) => ({ target: target.name, ok, status, latency_ms: Math.round(performance.now() - start), reason });
  try {
    const res = await fetchImpl(target.url, { method: target.method, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    const text = target.body == null ? (await res.body?.cancel(), '') : await res.text();
    if (res.status !== target.status) return result(false, res.status, `status ${res.status}, expected ${target.status}`);
    if (target.body != null && !text.includes(target.body)) return result(false, res.status, 'the body lacks the expected text');
    return result(true, res.status, null);
  } catch (error) {
    const e = /** @type {any} */ (error);
    if (e?.name === 'TimeoutError') return result(false, null, `no answer within ${timeoutMs} ms`);
    return result(false, null, `no answer: ${String(e?.cause?.code ?? e?.cause?.message ?? e?.message ?? e).slice(0, 120)}`);
  }
}

/** Each target's state before this run; a pushed row is the run's own row written again (run below). */
export const STATE_SQL = `WITH runs AS (
  SELECT target, ok, pushed, since, recorded_at FROM \`{{project}}.{{dataset}}.${TABLE}\`
  WHERE ${ofRepo(null, { raw: true })} AND recorded_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL ${LOOKBACK_DAYS} DAY)
), mine AS (
  SELECT *, IFNULL(TIMESTAMP_DIFF(recorded_at, LAG(recorded_at) OVER (PARTITION BY target ORDER BY recorded_at), MILLISECOND) > ${GAP_MS}, FALSE) AS after_gap
  FROM runs
), last_break AS (
  SELECT target, MAX(IF(ok OR after_gap, recorded_at, NULL)) AS break_at, UNIX_MILLIS(MAX(recorded_at)) AS last_at FROM mine GROUP BY target
), streak AS (
  SELECT m.target, COUNT(DISTINCT m.recorded_at) AS fails, UNIX_MILLIS(MIN(m.recorded_at)) AS since
  FROM mine m JOIN last_break l USING (target)
  WHERE NOT m.ok AND (l.break_at IS NULL OR m.recorded_at >= l.break_at)
  GROUP BY m.target
), announced AS (
  SELECT target, ARRAY_AGG(STRUCT(pushed, since, recorded_at) ORDER BY recorded_at DESC LIMIT 1)[OFFSET(0)] AS p
  FROM mine WHERE pushed IS NOT NULL GROUP BY target
), restored AS (
  SELECT a.target, MIN(IF(m.ok, m.recorded_at, NULL)) AS up_at, MIN(IF(m.after_gap, m.recorded_at, NULL)) AS gap_at
  FROM announced a JOIN mine m ON m.target = a.target AND m.recorded_at > a.p.recorded_at
  WHERE a.p.pushed = 'down'
  GROUP BY a.target
)
SELECT target, IFNULL(s.fails, 0) AS fails, s.since, a.p.pushed AS pushed, UNIX_MILLIS(a.p.since) AS down_since, UNIX_MILLIS(r.up_at) AS up_at, r.gap_at IS NOT NULL AND (r.up_at IS NULL OR r.gap_at <= r.up_at) AS gapped, l.last_at
FROM streak s FULL OUTER JOIN announced a USING (target) LEFT JOIN restored r USING (target) LEFT JOIN last_break l USING (target)`;

/**
 * A second outage after a success or a probe gap pushes down again; an up after a probe gap has no restoredAt (v_incidents leaves it no end).
 * @param {Result} result
 * @param {Streak | undefined} state
 * @param {number} at  this run's moment, in ms
 * @returns {{ push: 'down', since: number } | { push: 'up', since: number, restoredAt: number | null } | null}
 */
export function decide(result, state, at) {
  const s = state ?? { fails: 0, since: null, pushed: null, downSince: null };
  const gap = s.lastAt != null && at - s.lastAt > GAP_MS;
  const announced = s.pushed === 'down';
  const open = announced && s.upAt == null && !s.gapped && !gap;
  if (!result.ok) return !open && (gap ? 0 : s.fails) + 1 >= DOWN_AFTER ? { push: 'down', since: (gap ? null : s.since) ?? at } : null;
  if (!announced) return null;
  const unobserved = Boolean(s.gapped) || (s.upAt == null && gap);
  return { push: 'up', since: s.downSince ?? at, restoredAt: unobserved ? null : (s.upAt ?? at) };
}

/**
 * @param {'down' | 'up'} push
 * @param {Result} result
 * @param {number} since
 * @param {number | null} at  null: an up whose restoration the probe did not observe
 */
export function pushText(push, result, since, at) {
  if (push === 'down') return `probe: ${result.target} is down (${result.reason}), failing since ${utcMinute(since)}`;
  if (at == null) return `probe: ${result.target} is up again after an unknown time down (since ${utcMinute(since)}; the probe had a gap)`;
  return `probe: ${result.target} is up again after ${ago(Math.max(1, Math.round((at - since) / 60_000)))} down (since ${utcMinute(since)})`;
}

/** The push through the trains' channel: true when the server took it within a minute. @param {string} text @returns {Promise<boolean>} */
export const notifySh = (text) =>
  new Promise((resolve) => {
    const child = spawn('bash', [NOTIFY], { stdio: ['pipe', 'inherit', 'inherit'], timeout: 60_000 });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
    child.stdin.end(text);
  });

const numberOr = (/** @type {unknown} */ v) => (v == null ? null : Number(v));

/**
 * Rows first, then pushes, then each delivered push's row again. 0 when the state was read and every write went; 1 otherwise (no push without the state).
 * @param {{ settings?: { get: (key: string) => string | null | undefined }, root?: string, fetchImpl?: typeof fetch, journalFetch?: typeof fetch, token?: () => Promise<string> | string, notify?: (text: string) => boolean | Promise<boolean>, timeoutMs?: number, now?: () => Date, log?: (line: string) => void, warn?: (line: string) => void }} [o]
 */
export async function run({ settings = loadSettings(), root = REPO_ROOT, fetchImpl = fetch, journalFetch = fetch, token = () => (process.env.CLOUD_RUN_JOB ? metadataToken() : gcloudToken()), notify = notifySh, timeoutMs = TIMEOUT_MS, now = () => new Date(), log = console.log, warn = console.error } = {}) {
  const file = targetsFile(settings);
  if (!file || !fs.existsSync(path.join(root, file))) {
    log(`== probe: no targets file${file ? ` at ${file}` : ' (RT_PROBE_TARGETS unset or none)'}: nothing probed`);
    return 0;
  }
  const targets = parseTargets(fs.readFileSync(path.join(root, file), 'utf8'), file);
  const at = now();
  const results = await Promise.all(targets.map((t) => probeTarget(t, { fetchImpl, timeoutMs })));
  const auth = await token();
  /** @type {Map<string, Streak> | null} */
  let states = null;
  try {
    const rows = await query(STATE_SQL, { token: auth, fetchImpl: journalFetch, from: 'write' });
    states = new Map(rows.map((r) => [String(r.target), { fails: Number(r.fails), since: numberOr(r.since), pushed: r.pushed == null ? null : String(r.pushed), downSince: numberOr(r.down_since), upAt: numberOr(r.up_at), gapped: String(r.gapped) === 'true', lastAt: numberOr(r.last_at) }]));
  } catch (error) {
    warn(`!! probe: the state could not be read from the journal (${String(/** @type {Error} */ (error)?.message ?? error).slice(0, 300)}): no push this run`);
  }
  const row = (/** @type {Result} */ r, /** @type {{ push: string, since: number } | null} */ change) => ({
    recorded_at: at.toISOString(),
    target: r.target,
    ok: r.ok,
    status: r.status,
    latency_ms: r.latency_ms,
    reason: r.reason,
    pushed: change?.push ?? null,
    since: change ? new Date(change.since).toISOString() : null,
  });
  await append(TABLE, results.map((r) => row(r, null)), { token: auth, fetchImpl: journalFetch });
  const delivered = await Promise.all(
    results.map(async (r) => {
      const change = states && decide(r, states.get(r.target), at.getTime());
      const sent = change ? await notify(pushText(change.push, r, change.since, change.push === 'up' ? change.restoredAt : at.getTime())) : false;
      if (change && !sent) warn(`!! probe: the ${change.push} push for ${r.target} was not delivered: the next run tries again`);
      log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.target} ${r.status ?? '-'} ${r.latency_ms} ms${r.reason ? `: ${r.reason}` : ''}${sent ? ` (pushed ${change?.push})` : ''}`);
      return sent ? row(r, change) : null;
    }),
  );
  const pushed = delivered.filter((r) => r != null);
  if (pushed.length) await append(TABLE, pushed, { token: auth, fetchImpl: journalFetch });
  log(`== probe: ${results.length} rows written to ${TABLE}${pushed.length ? `, ${pushed.length} pushes recorded` : ''}`);
  return states ? 0 : 1;
}

/** @param {string[]} argv */
export async function main(argv) {
  try {
    if (argv[0] === '--check' && argv.length === 1) {
      const file = targetsFile();
      if (file && fs.existsSync(path.join(REPO_ROOT, file))) {
        parseTargets(fs.readFileSync(path.join(REPO_ROOT, file), 'utf8'), file);
        process.stdout.write(`${file}\n`);
      }
      return 0;
    }
    if (argv.length) {
      console.error('usage: node rational-trains/quality/probe.mjs [--check]');
      return 64;
    }
    return await run();
  } catch (error) {
    console.error(`!! probe: ${String(/** @type {Error} */ (error)?.message ?? error).slice(0, 500)}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
