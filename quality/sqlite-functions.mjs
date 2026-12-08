// @ts-check
/** @typedef {import('node:sqlite').DatabaseSync} Database */
/** @typedef {null | number | bigint | string | Uint8Array} Value */

/** BigQuery's names SQLite (3.48 and later, lib/sqlite.mjs) already answers the same way: never registered here. */
export const SQLITE_NATIVE = Object.freeze(['ifnull', 'if', 'coalesce', 'string_agg', 'group_concat', 'json_array_length', 'json_each', 'max', 'min']);

const DAY_MS = 86_400_000;
const INT64 = Object.freeze([-(2n ** 63n), 2n ** 63n - 1n]);

/** @param {Value} v */
const truthy = (v) => v != null && Boolean(Number(v));
// A whole-number result is a bigint: node:sqlite stores a JS number as REAL, and CAST(… AS TEXT) gives '259.0' (#269).
/** @param {boolean} b */
const bit = (b) => (b ? 1n : 0n);

/** @type {Map<string, RegExp>} */
const patterns = new Map();
/** RE2's pattern as JavaScript's, with the u flag where the pattern allows it. @param {Value} source @param {string} [flags] */
function regex(source, flags = '') {
  const key = `${flags}/${source}`;
  let re = patterns.get(key);
  if (!re) {
    const js = String(source).replace(/\(\?P</g, '(?<');
    try {
      re = new RegExp(js, `u${flags}`);
    } catch {
      re = new RegExp(js, flags);
    }
    patterns.set(key, re);
  }
  return re;
}

/** @param {Value} s @param {Value} re */
function regexpExtract(s, re) {
  const m = regex(re).exec(String(s));
  if (!m) return null;
  return m.length > 1 ? (m[1] ?? null) : m[0];
}

/** BigQuery's `\1` and `\\` in the replacement; any other text is literal, `$` included. @param {Value} s @param {Value} re @param {Value} repl */
function regexpReplace(s, re, repl) {
  const tokens = [...String(repl).matchAll(/\\(\d|\\)|[^\\]+|\\/g)].map((m) => (m[1] === undefined || m[1] === '\\' ? (m[1] ?? m[0]) : Number(m[1])));
  return String(s).replace(regex(re, 'g'), (...m) => {
    const groups = m.findIndex((a, i) => i > 0 && typeof a === 'number');
    return tokens
      .map((t) => {
        if (typeof t === 'string') return t;
        if (t >= groups) throw new RangeError(`regexp_replace: the replacement names group ${t}, and ${re} has ${groups - 1}`);
        return m[t] ?? '';
      })
      .join('');
  });
}

/** SAFE_CAST(x AS INT64): a FLOAT64 rounds half away from zero. @param {Value} x */
function safeInt(x) {
  let n;
  if (typeof x === 'bigint') n = x;
  else if (typeof x === 'number') {
    if (!Number.isFinite(x)) return null;
    n = BigInt(Math.sign(x) * Math.round(Math.abs(x)));
  } else {
    const s = String(x).trim();
    if (!/^[+-]?(\d+|0x[\da-f]+)$/i.test(s)) return null;
    const digits = BigInt(s.replace(/^[+-]/, ''));
    n = s.startsWith('-') ? -digits : digits;
  }
  return n < INT64[0] || n > INT64[1] ? null : n;
}

/** SAFE_CAST(x AS FLOAT64); 'nan' is NULL, as SQLite keeps no NaN. @param {Value} x */
function safeFloat(x) {
  if (typeof x === 'number' || typeof x === 'bigint') return Number(x);
  const s = String(x).trim().toLowerCase();
  const inf = /^([+-]?)inf(inity)?$/.exec(s);
  if (inf) return inf[1] === '-' ? -Infinity : Infinity;
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/.test(s) ? Number(s) : null;
}

/** SPLIT(s, sep)[SAFE_OFFSET(i)]: an empty sep splits into characters. @param {Value} s @param {Value} sep @param {Value} i */
function splitPart(s, sep, i) {
  const n = Number(i);
  if (!Number.isInteger(n) || n < 0) return null;
  const text = String(s);
  const parts = String(sep) === '' && text !== '' ? Array.from(text) : text.split(String(sep));
  return parts[n] ?? null;
}

class NumberText {
  /** @param {string} text */
  constructor(text) {
    this.text = text;
  }
}

/** @param {string} _key @param {unknown} value @param {{ source?: string }} [context] */
const keepNumberText = (_key, value, context) => (typeof value === 'number' ? new NumberText(context?.source ?? String(value)) : value);

const JSON_STEP = /^(?:\.([^.[\]"']+)|\."([^"]*)"|\[(\d+)\]|\['([^']*)'\]|\["([^"]*)"\])/;
/** @param {string} path @returns {(string | number)[]} */
function jsonPath(path) {
  if (!path.startsWith('$')) throw new TypeError(`json_value: not a JSONPath: ${path}`);
  const keys = [];
  for (let rest = path.slice(1); rest; ) {
    const m = JSON_STEP.exec(rest);
    if (!m) throw new TypeError(`json_value: not a JSONPath: ${path}`);
    keys.push(m[3] === undefined ? (m[1] ?? m[2] ?? m[4] ?? m[5] ?? '') : Number(m[3]));
    rest = rest.slice(m[0].length);
  }
  return keys;
}

/** JSON_VALUE: a scalar as text, a number as written; an object, an array, a JSON null or bad JSON is NULL. @param {Value} json @param {Value} path */
function jsonValue(json, path) {
  const keys = jsonPath(String(path));
  /** @type {any} */
  let v;
  try {
    v = JSON.parse(String(json), keepNumberText);
  } catch {
    return null;
  }
  for (const key of keys) {
    if (v == null || typeof v !== 'object' || v instanceof NumberText || Array.isArray(v) !== (typeof key === 'number') || !Object.hasOwn(v, key)) return null;
    v = v[key];
  }
  if (v instanceof NumberText) return v.text;
  if (typeof v === 'string') return v;
  return typeof v === 'boolean' ? String(v) : null;
}

/** REAL epoch seconds as milliseconds, kept to the microsecond. @param {Value} ts */
function millis(ts) {
  const s = typeof ts === 'bigint' ? Number(ts) : ts;
  if (typeof s !== 'number' || !Number.isFinite(s)) throw new TypeError(`not a timestamp in REAL epoch seconds: ${String(ts)}`);
  return Math.round(s * 1e6) / 1e3;
}

/** @type {Map<string, Intl.DateTimeFormat>} */
const formatters = new Map();
/** @param {number} ms @param {Value} zone @returns {Record<string, string>} */
function partsIn(ms, zone) {
  const tz = String(zone);
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(ms).map(({ type, value }) => [type, value]));
  const Y = p.year.padStart(4, '0');
  return { Y, m: p.month, d: p.day, H: p.hour, M: p.minute, S: p.second, F: `${Y}-${p.month}-${p.day}`, T: `${p.hour}:${p.minute}:${p.second}`, '%': '%' };
}

/** @param {Value} ts @param {Value} zone */
const dateTz = (ts, zone) => partsIn(millis(ts), zone).F;

/** @param {Value} fmt @param {Value} ts @param {Value} [zone] */
function formatTimestamp(fmt, ts, zone = 'UTC') {
  const p = partsIn(millis(ts), zone);
  return String(fmt).replace(/%(.)/gs, (_, code) => {
    if (!Object.hasOwn(p, code)) throw new RangeError(`format_timestamp: %${code} is not one of %Y %m %d %H %M %S %F %T %%`);
    return p[code];
  });
}

/** @param {Date} d */
const monday = (d) => new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS);
/** @type {Record<string, (d: Date) => Date>} */
const TRUNC = { DAY: (d) => d, ISOWEEK: monday, 'WEEK(MONDAY)': monday, MONTH: (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)) };

/** @param {Value} date @param {Value} unit */
function dateTrunc(date, unit) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date));
  const cut = TRUNC[String(unit).toUpperCase().replace(/\s+/g, '')];
  if (!m) throw new TypeError(`date_trunc: not a DATE as 'YYYY-MM-DD': ${String(date)}`);
  if (!cut) throw new RangeError(`date_trunc: ${String(unit)} is not one of ${Object.keys(TRUNC).join(', ')}`);
  return cut(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))).toISOString().slice(0, 10);
}

/** node:sqlite registers a function with `length` arguments. @template {Function} F @param {F} fn @param {number} length @returns {F} */
const withLength = (fn, length) => Object.defineProperty(fn, 'length', { value: length });

/**
 * Any NULL argument gives NULL, as BigQuery's scalars do; `arity` is the argument count SQLite registers.
 * @param {(...args: any[]) => Value} fn @param {number} [arity]
 */
const strict = (fn, arity = fn.length) => withLength((/** @type {Value[]} */ ...args) => (args.some((a) => a == null) ? null : fn(...args)), arity);

/** @type {[string, (...args: any[]) => Value, { deterministic?: boolean, varargs?: boolean }?][]} */
const SCALARS = [
  ['concat', strict((...parts) => parts.join('')), { varargs: true }],
  ['regexp_contains', strict((s, re) => bit(regex(re).test(String(s))))],
  ['regexp_extract', strict(regexpExtract)],
  ['regexp_replace', strict(regexpReplace)],
  ['starts_with', strict((s, p) => bit(String(s).startsWith(String(p))))],
  ['ends_with', strict((s, p) => bit(String(s).endsWith(String(p))))],
  ['safe_divide', strict((a, b) => (Number(b) === 0 ? null : Number(a) / Number(b)))],
  ['safe_int', strict(safeInt)],
  ['safe_float', strict(safeFloat)],
  ['split_part', strict(splitPart)],
  ['json_value', strict(jsonValue)],
  ['date_tz', strict(dateTz)],
  ['current_date_tz', strict((zone) => dateTz(Date.now() / 1000, zone)), { deterministic: false }],
  ['date_trunc', strict(dateTrunc)],
  ['format_timestamp', strict(formatTimestamp, 2)],
  ['format_timestamp', strict(formatTimestamp, 3)],
  ['unix_millis', strict((ts) => BigInt(Math.floor(millis(ts))))],
];

/** SQLite's order: NULL lowest, then numbers, then text. @param {Value} a @param {Value} b */
function compare(a, b) {
  if (a == null || b == null) return Number(a != null) - Number(b != null);
  const textA = typeof a === 'string';
  if (textA !== (typeof b === 'string')) return textA ? 1 : -1;
  return a < b ? -1 : Number(a > b);
}

/** @param {Value[]} a @param {Value[]} b */
const compareKeys = (a, b) => a.reduce((c, k, i) => c || compare(k, b[i]), 0);

/**
 * ARRAY_AGG(v [IGNORE NULLS] ORDER BY key… DESC|ASC LIMIT 1)[SAFE_OFFSET(0)]; of equal keys the first row seen wins.
 * @param {1 | -1} sign @param {boolean} skipNull
 */
const pick = (sign, skipNull) => ({
  varargs: true,
  start: () => null,
  /** @param {{ v: Value, keys: Value[] } | null} best @param {Value} v @param {Value[]} keys */
  step: (best, v, ...keys) => {
    if (!keys.length) throw new TypeError('newest/oldest need a value and at least one key');
    return (skipNull && v == null) || (best && sign * compareKeys(keys, best.keys) <= 0) ? best : { v, keys };
  },
  /** @param {{ v: Value } | null} best */
  result: (best) => best?.v ?? null,
});

/** @typedef {{ xs: Value[], args: Value[] }} Sample */
/** @param {(xs: Value[], ...args: Value[]) => Value} answer */
const sample = (answer) => ({
  start: () => ({ xs: [], args: [] }),
  step: withLength((/** @type {Sample} */ acc, /** @type {Value} */ x, /** @type {Value[]} */ ...args) => {
    if (x != null) acc.xs.push(x);
    if (!acc.args.length) acc.args = args;
    return acc;
  }, answer.length + 1),
  /** @param {Sample} acc */
  result: (acc) => (acc.xs.length ? answer(acc.xs.sort(compare), ...acc.args) : null),
});

/** PERCENTILE_CONT(x, p): linear interpolation between the two nearest values. @param {Value[]} xs @param {Value} p */
function percentileCont(xs, p) {
  const q = Number(p);
  if (!(q >= 0 && q <= 1)) throw new RangeError(`percentile_cont: p must be in [0, 1], not ${String(p)}`);
  const r = q * (xs.length - 1);
  const lo = Math.floor(r);
  const at = (/** @type {number} */ i) => Number(xs[Math.min(i, xs.length - 1)]);
  return at(lo) + (at(lo + 1) - at(lo)) * (r - lo);
}

/**
 * APPROX_QUANTILES(x, buckets)[SAFE_OFFSET(offset)], computed exactly: BigQuery's sketch may answer otherwise on a large set.
 * @param {Value[]} xs @param {Value} buckets @param {Value} offset
 */
function approxQuantile(xs, buckets, offset) {
  const n = Number(buckets);
  const k = Number(offset);
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`approx_quantile: buckets must be a positive integer, not ${String(buckets)}`);
  if (!Number.isInteger(k) || k < 0 || k > n) return null;
  return xs[Math.max(0, Math.ceil((k * xs.length) / n) - 1)];
}

/** @typedef {{ start: () => any, step: (acc: any, ...args: any[]) => any, result?: (acc: any) => Value, varargs?: boolean }} Aggregate */
/** @type {[string, Aggregate][]} */
const AGGREGATES = [
  ['countif', { start: () => 0n, step: (n, cond) => n + bit(truthy(cond)) }],
  ['logical_or', { start: () => null, step: (acc, b) => (b == null ? acc : bit(acc === 1n || truthy(b))) }],
  ['logical_and', { start: () => null, step: (acc, b) => (b == null ? acc : bit(acc !== 0n && truthy(b))) }],
  ['any_value', { start: () => null, step: (acc, x) => acc ?? x }],
  ['newest', pick(1, false)],
  ['newest_nonnull', pick(1, true)],
  ['oldest', pick(-1, false)],
  ['oldest_nonnull', pick(-1, true)],
  ['percentile_cont', sample(percentileCont)],
  ['approx_quantile', sample(approxQuantile)],
];

export const BIGQUERY_FUNCTIONS = Object.freeze([...new Set([...SCALARS, ...AGGREGATES].map(([name]) => name))]);

class StepError {
  /** @param {unknown} error */
  constructor(error) {
    this.error = error;
  }
}

/**
 * node:sqlite drops an error thrown by step() when the aggregate has a result() (Node 24.11): result() rethrows it.
 * @param {Aggregate} options
 * @returns {Aggregate}
 */
function rethrown({ step, result = (acc) => acc, ...rest }) {
  const guarded = (/** @type {any} */ acc, /** @type {Value[]} */ ...args) => {
    if (acc instanceof StepError) return acc;
    try {
      return step(acc, ...args);
    } catch (error) {
      return new StepError(error);
    }
  };
  return {
    ...rest,
    step: withLength(guarded, step.length),
    result: (acc) => {
      if (acc instanceof StepError) throw acc.error;
      return result(acc);
    },
  };
}

/** @type {WeakSet<Database>} */
const registered = new WeakSet();

/**
 * Registers BIGQUERY_FUNCTIONS on the connection, once; the aggregates have no inverse, so never OVER a window.
 * @param {Database} db
 * @returns {Database}
 */
export function registerBigQueryFunctions(db) {
  if (registered.has(db)) return db;
  for (const [name, fn, options] of SCALARS) db.function(name, { deterministic: true, ...options }, fn);
  // An INTEGER argument stays a bigint, so a pick or any_value gives it back INTEGER.
  for (const [name, options] of AGGREGATES) db.aggregate(name, { deterministic: true, useBigIntArguments: true, ...rethrown(options) });
  registered.add(db);
  return db;
}
