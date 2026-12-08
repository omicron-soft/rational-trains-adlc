// @ts-check
// node rational-trains/quality/journal-pull.mjs [--count]: BigQuery's base tables copied into this installation's SQLite
// journal (#1335), each by its recorded time, an overlap read again and its window replaced; --count runs the daily
// count now. Exit 1 when a table failed: the others are copied all the same.
import { config } from '../lib/config.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { bqMs } from '../lib/time.mjs';
import { COPY_REFUSED, gcloudToken, healMirror, openMirror, pullSource, query, repoStamp, writeStore } from './journal.mjs';
import { INDEXES, journalFile, pulledTables } from './sqlite-schema.mjs';

/** @typedef {import('./journal.mjs').Row} Row */
/** @typedef {ReturnType<typeof openMirror>} Mirror */
/** @typedef {{ file: string, repo: string | null, first: boolean, source: string }} Target */
/** @typedef {{ token: string, fetchImpl?: typeof fetch, now?: () => number, count?: boolean, tables?: readonly string[], chunkRows?: number, log?: (line: string) => void }} PullOptions */
/** @typedef {{ token: string, fetchImpl?: typeof fetch, now: () => number, chunkRows: number }} Ask */
/** @typedef {Ask & { mirrors: Map<Target, Mirror>, counting: Set<Target>, drop: (t: Target, error: unknown) => void }} Run */
/** @typedef {{ from: string | null, to: string | null }} Span */

export const OVERLAP_MS = 2 * 3600_000;
const COUNT_EVERY_MS = 24 * 3600_000;
export const COUNTED_KEY = 'pull_counted_at';
const DAY_MS = 86_400_000;
const CHUNK_ROWS = 50_000;
/** In `failed` beside the tables: a refresh of the materialised twins that did not hold. */
const MATERIALISED_STEP = 'materialised';

/** @param {string} table */
const whenOf = (table) => (table === 'train_inputs' ? 'said_at' : 'recorded_at');

/** @param {string} table */
const from = (table) => `\`{{project}}.{{dataset}}.${table}\``;

/** @param {number} ms */
const iso = (ms) => new Date(ms).toISOString();

/** TIMESTAMP()'s canonical text, `2026-11-20 09:30:00.000+00`. @param {string} at an ISO moment */
const canonical = (at) => at.replace('T', ' ').replace(/Z$/, '+00');

/** @param {unknown} error */
const reason = (error) => String(error instanceof Error ? error.message : error).replace(/\s+/g, ' ').slice(0, 300);

/** @param {string} sql @param {Record<string, string>} params @param {Ask} o @returns {Promise<Row[]>} */
const ask = (sql, params, o) => query(sql, { token: o.token, fetchImpl: o.fetchImpl, params: Object.keys(params).length ? params : null, from: 'write' });

/** As ofRepo() reads them: the first deployment's also takes the rows with no repo. @param {readonly Target[]} targets */
function repoFilter(targets) {
  /** @type {Record<string, string>} */
  const params = {};
  targets.forEach((t, i) => {
    if (t.repo != null) params[`repo${i}`] = t.repo;
  });
  const named = Object.keys(params).map((p) => `@${p}`);
  const parts = [...(named.length ? [`repo IN (${named.join(', ')})`] : []), ...(targets.some((t) => t.first) ? ['repo IS NULL'] : [])];
  return { sql: parts.length ? `(${parts.join(' OR ')})` : 'FALSE', params };
}

/** @param {Run} o @param {Target} t @returns {Mirror} */
const mirrorOf = (o, t) => /** @type {Mirror} */ (o.mirrors.get(t));

/** As ofRepo() reads them for this target alone: two targets with one stamp each get every row of it (#1444 C2). @param {Target} t @param {Row[]} rows */
const rowsOf = (t, rows) => rows.filter((r) => (r.repo == null ? t.first : r.repo === t.repo));

/** @param {unknown} error */
const refused = (error) => /** @type {{ code?: unknown } | null} */ (error)?.code === COPY_REFUSED;

/** #1474: a set-aside that failed leaves the file as it was. @param {Target} t @param {(line: string) => void} log @returns {Mirror} */
function openHealed(t, log) {
  try {
    return openMirror(t.file);
  } catch (error) {
    if (!refused(error)) throw error;
    let healed;
    try {
      healed = healMirror(t.file, { whenOf });
    } catch (why) {
      throw Object.assign(new Error(`${reason(error)}; it could not be set aside, and stays as it was: ${reason(why)}`), { code: COPY_REFUSED });
    }
    if (!healed) throw error;
    log(`HEAL  journal ${t.file}: a copy written here since ${healed.since}, set aside whole as ${healed.aside} (${healed.rows} rows, ${healed.past} newer than the pull's watermarks), and laid again from BigQuery`);
    return openMirror(t.file);
  }
}

/** A copy its own journal's writer took meanwhile leaves the run, its rows untouched (#1444 L3). @param {Run} o @param {Target} t @param {(m: Mirror) => void} write */
function put(o, t, write) {
  const m = o.mirrors.get(t);
  try {
    if (m) write(m);
  } catch (error) {
    if (!refused(error)) throw error;
    o.drop(t, error);
  }
}

/**
 * Every row whose recorded time is in the span. A table partitioned on another column is pruned only below the
 * oldest partition value the span holds, read first, so no row of the span is left out (the grill of #1338).
 * @param {string} table @param {readonly Target[]} targets @param {Span} span @param {Ask} o @returns {Promise<Row[]>}
 */
async function fetchSpan(table, targets, span, o) {
  const when = whenOf(table);
  const part = /** @type {Record<string, readonly string[]>} */ (INDEXES)[table][0];
  /** @type {Record<string, string>} */
  const params = {};
  if (span.from) params.from = canonical(span.from);
  if (span.to) params.to = canonical(span.to);
  const where = [...(span.from ? [`${when} >= TIMESTAMP(@from)`] : []), ...(span.to ? [`${when} < TIMESTAMP(@to)`] : [])];
  if (part !== when && where.length) {
    const [edge] = await ask(`SELECT MIN(${part}) AS low, COUNT(*) AS n FROM ${from(table)} WHERE ${where.join(' AND ')}`, params, o);
    if (!Number(edge?.n)) return [];
    const low = bqMs(edge.low);
    if (low != null) {
      params.low = canonical(iso(low - 1000));
      where.push(`(${part} >= TIMESTAMP(@low) OR ${part} IS NULL)`);
    }
  }
  const repos = repoFilter(targets);
  return ask(`SELECT * FROM ${from(table)} WHERE ${[...where, repos.sql].join(' AND ')}`, { ...params, ...repos.params }, o);
}

/** @param {string} day */
const dayAfter = (day) => iso(Date.parse(`${day}T00:00:00Z`) + DAY_MS);

/**
 * `all`: the spans tile the whole line, each of about `chunkRows` cloud rows; otherwise each day a span of its own.
 * @param {string[]} days sorted @param {Map<string, number>} size @param {boolean} all @param {number} chunkRows @returns {Span[]}
 */
function spansOf(days, size, all, chunkRows) {
  if (!all) return days.map((day) => ({ from: `${day}T00:00:00.000Z`, to: dayAfter(day) }));
  /** @type {{ day: string, n: number }[]} */
  const runs = [];
  for (const day of days) {
    const last = runs.at(-1);
    const n = size.get(day) ?? 0;
    if (last && last.n + n <= chunkRows) last.n += n;
    else runs.push({ day, n });
  }
  if (!runs.length) return [{ from: null, to: null }];
  return runs.map((run, i) => ({ from: i === 0 ? null : `${run.day}T00:00:00.000Z`, to: i === runs.length - 1 ? null : `${runs[i + 1].day}T00:00:00.000Z` }));
}

/**
 * The days whose rows differ, per (day, repo), between BigQuery and a target's copy, read again; `all` reads every
 * day again and ends with `bootstrapped_at`. Each span is fetched whole before its window is replaced.
 * @param {string} table @param {readonly Target[]} targets @param {{ all: boolean, started: number }} how @param {Run} o
 * @returns {Promise<number>} the days read again
 */
async function loadDays(table, targets, { all, started }, o) {
  const when = whenOf(table);
  const repos = repoFilter(targets);
  const cloud = await ask(`SELECT repo, FORMAT_TIMESTAMP('%Y-%m-%d', ${when}) AS day, COUNT(*) AS n FROM ${from(table)} WHERE ${repos.sql} GROUP BY repo, day`, repos.params, o);
  const size = new Map();
  for (const r of cloud) size.set(r.day, (size.get(r.day) ?? 0) + Number(r.n));
  const due = new Set();
  /** @param {Row} r */
  const key = (r) => `${r.day} ${r.repo ?? ''}`;
  for (const t of targets) {
    const theirs = new Map(rowsOf(t, cloud).map((r) => [key(r), Number(r.n)]));
    const ours = new Map(mirrorOf(o, t).days(table, when).map((r) => [key(r), Number(r.n)]));
    for (const k of new Set([...theirs.keys(), ...ours.keys()])) if (all || theirs.get(k) !== ours.get(k)) due.add(k.slice(0, 10));
  }
  const spans = spansOf([...due].sort(), size, all, o.chunkRows);
  for (const [i, span] of spans.entries()) {
    const rows = await fetchSpan(table, targets, span, o);
    const last = all && i === spans.length - 1;
    for (const t of targets) {
      const synced = last ? { source: t.source, syncedAt: iso(started), bootstrappedAt: iso(o.now()), cap: started } : null;
      put(o, t, (m) => m.replace(table, rowsOf(t, rows), { column: when, ...span, synced }));
    }
  }
  return all ? spans.length : due.size;
}

/**
 * One table for every target: a target with no complete copy from its source, or one marked for reload, is loaded in
 * full; the others from their oldest watermark less the overlap, and those due their daily count first.
 * @param {string} table @param {readonly Target[]} targets @param {Run} o @returns {Promise<string>}
 */
async function pullTable(table, targets, o) {
  const started = o.now();
  const state = new Map(targets.map((t) => [t, mirrorOf(o, t).synced(table)]));
  const whole = (/** @type {Target} */ t) => {
    const s = state.get(t);
    return !s || s.source !== t.source || !s.bootstrapped_at || !s.watermark;
  };
  const full = targets.filter(whole);
  const rest = targets.filter((t) => !whole(t));
  const said = [];
  if (full.length) said.push(`loaded in full (${await loadDays(table, full, { all: true, started }, o)} spans)`);
  const recount = rest.filter((t) => o.counting.has(t));
  if (recount.length) said.push(`${await loadDays(table, recount, { all: false, started }, o)} days whose count differed read again`);
  if (rest.length) {
    const since = iso(Math.min(...rest.map((t) => /** @type {number} */ (bqMs(state.get(t)?.watermark)))) - OVERLAP_MS);
    const rows = await fetchSpan(table, rest, { from: since, to: null }, o);
    for (const t of rest) {
      const synced = { source: t.source, syncedAt: iso(started), bootstrappedAt: null, cap: started };
      put(o, t, (m) => m.replace(table, rowsOf(t, rows), { column: whenOf(table), from: since, to: null, synced }));
    }
    said.push(`${rows.length} rows since ${since}`);
  }
  return said.join(', ');
}

/**
 * #1600: after each table, each target's materialised twins over it rebuilt, so a heavy read finds them live for seconds,
 * not for the rest of the pull; a refresh that fails leaves them read live.
 * @param {Map<Target, Mirror>} mirrors @param {(line: string) => void} log @param {Set<string>} unheld gains MATERIALISED_STEP when one failed
 */
function refreshed(mirrors, log, unheld) {
  for (const [t, m] of mirrors) {
    const started = performance.now();
    try {
      const made = m.refresh();
      if (made.length) log(`OK    materialised ${made.join(', ')} (${((performance.now() - started) / 1000).toFixed(1)} s)`);
    } catch (error) {
      unheld.add(MATERIALISED_STEP);
      log(`FAIL  materialised twins of ${t.file}: ${reason(error)}; they are read live until the next pull rebuilds them`);
    }
  }
}

/**
 * One read of BigQuery per table for every target, its rows split by repository into each target's journal; a target
 * refused (a journal written here) is left out, and the others pulled; after each table each copy's materialised twins are refreshed.
 * @param {readonly Target[]} targets @param {PullOptions} o @returns {Promise<{ failed: string[], refused: string[] }>} refused: the files
 */
export async function pull(targets, { token, fetchImpl, now = Date.now, count = false, tables = pulledTables(), chunkRows = CHUNK_ROWS, log = () => {} }) {
  const started = now();
  /** @type {Map<Target, Mirror>} */
  const mirrors = new Map();
  /** @type {string[]} */
  const left = [];
  const drop = (/** @type {Target} */ t, /** @type {unknown} */ error) => {
    mirrors.delete(t);
    left.push(t.file);
    log(`FAIL  journal ${t.file}: ${reason(error)}`);
  };
  for (const t of targets) {
    try {
      mirrors.set(t, openHealed(t, log));
    } catch (error) {
      if (!refused(error)) throw error;
      drop(t, error);
    }
  }
  const counting = new Set([...mirrors].filter(([, m]) => count || !((bqMs(m.meta(COUNTED_KEY)) ?? -Infinity) > started - COUNT_EVERY_MS)).map(([t]) => t));
  const failed = [];
  /** @type {Set<string>} */
  const unheld = new Set();
  for (const table of tables) {
    const live = targets.filter((t) => mirrors.has(t));
    if (!live.length) break;
    try {
      log(`OK    table ${table}: ${await pullTable(table, live, { token, fetchImpl, now, chunkRows, mirrors, counting, drop })}`);
    } catch (error) {
      failed.push(table);
      log(`FAIL  table ${table}: ${reason(error)}`);
    }
    refreshed(mirrors, log, unheld);
  }
  if (!failed.length) for (const t of counting) mirrors.get(t)?.meta(COUNTED_KEY, iso(started));
  return { failed: [...failed, ...unheld], refused: left };
}

const USAGE = 'usage: node rational-trains/quality/journal-pull.mjs [--count]';

/** @param {string[]} argv @param {Partial<PullOptions>} [o] @returns {Promise<number>} */
export async function main(argv, { log = console.log, ...o } = {}) {
  if (argv.some((a) => a !== '--count')) {
    log(`FAIL  ${USAGE}`);
    return 2;
  }
  if (writeStore() === 'sqlite') {
    log('SKIP  the journal is local here (RT_GCP_PROJECT=none): nothing to pull');
    return 0;
  }
  try {
    const target = { file: journalFile(), repo: repoStamp(), first: !config().deployment, source: pullSource() };
    const { failed, refused } = await pull([target], { token: gcloudToken(), count: argv.includes('--count'), log, ...o });
    return failed.length || refused.length ? 1 : 0;
  } catch (error) {
    log(`FAIL  the pull: ${reason(error)}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
