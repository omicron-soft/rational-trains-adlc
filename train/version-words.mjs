// A version's words alone, importing nothing (#1111): versions.mjs re-exports them, the status server reads them here.

export const CHANGE_KINDS = Object.freeze(['breaking', 'feature', 'fix']);

/** Null when it is not a version. @param {unknown} version @returns {number[] | null} */
export function parse(version) {
  const m = String(version ?? '').trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0)] : null;
}

/** Every reader of the `**Version:**` line goes through this; "0.5.8x" is no version, not a shorter one. @param {unknown} text */
export function versionToken(text) {
  const m = String(text ?? '')
    .replace(/[*_`]/g, '')
    .trim()
    .match(/^v?(\d+(?:\.\d+)*)(?=$|[\s,;:)\]—–]|\.(?:\s|$))/i);
  return m ? m[1] : null;
}

/** @param {any} a @param {any} b */
export function compare(a, b) {
  const [x, y] = [Array.isArray(a) ? a : parse(a), Array.isArray(b) ? b : parse(b)];
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
