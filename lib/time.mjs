// @ts-check
// A moment that cannot be read is null; nothing here throws. BigQuery's REST answer writes a TIMESTAMP as epoch
// SECONDS in text (`"1.792071163067E9"`), and a plain number is read as seconds too: milliseconds go to utcMinute.

/** Epoch seconds as BigQuery's REST answer writes them: `1792071163`, `1792071163.067`, `1.792071163067E9`. */
export const EPOCH_SECONDS = /^\d+(\.\d+)?(E[+-]?\d+)?$/i;

/**
 * A moment in milliseconds from epoch seconds (text or number), a date string or a Date; null when unreadable.
 * @param {unknown} v
 * @returns {number | null}
 */
export function bqMs(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.getTime() : null;
  if (typeof v === 'number') return Number.isFinite(v) ? v * 1000 : null;
  const s = String(v).trim();
  if (s === '') return null;
  const ms = EPOCH_SECONDS.test(s) ? Number(s) * 1000 : Date.parse(s);
  return Number.isFinite(ms) ? ms : null;
}

/** bqMs's moment as an ISO string, or null. @param {unknown} v @returns {string | null} */
export function bqIso(v) {
  const ms = bqMs(v);
  return ms == null ? null : new Date(ms).toISOString();
}

/**
 * "2026-10-20 07:00 UTC" from milliseconds, a Date or a date string, never BigQuery's seconds; null for no moment.
 * @param {number | string | Date | null | undefined} at
 * @returns {string | null}
 */
export function utcMinute(at) {
  if (at == null || at === '') return null;
  const d = at instanceof Date ? at : new Date(at);
  return Number.isFinite(d.getTime()) ? `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC` : null;
}

/** "45 min" under two hours, else "2 h 05 min". @param {number} minutes */
export const ago = (minutes) => (minutes < 120 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`);

/**
 * "2 min 5 s" or "45 s", "–" for none; rounded before the split, so 119.5 s is "2 min 0 s".
 * @param {number | null | undefined} seconds
 */
export const minSec = (seconds) => {
  if (seconds == null) return '–';
  const n = Math.round(seconds);
  return n >= 60 ? `${Math.floor(n / 60)} min ${n % 60} s` : `${n} s`;
};
