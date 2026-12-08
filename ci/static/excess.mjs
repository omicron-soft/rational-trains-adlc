// `<rule>:excess`, held like a count but for absence: absent from a baseline is not held yet, absent from a result is
// unavailable, never 0.

const EXCESS = ':excess';
/** @param {string} rule */
export const isExcess = (rule) => String(rule).endsWith(EXCESS);
/** @param {string} rule */
export const excessOf = (rule) => `${rule}${EXCESS}`;
/** A held rule fails its run above the baseline, and as an unmeasured excess (#1256). @param {{ held?: boolean | null, change?: string | null }} r */
export const failsRun = (r) => r.held === true && (r.change === 'increase' || r.change === 'unavailable');

/** @param {{ rule: string }} row @param {boolean} measured @param {number | undefined} allowed @param {boolean} enforced */
export function excessRow(row, measured, allowed, enforced) {
  if (!measured) return { ...row, count: null, places: [], baseline: allowed, delta: null, held: enforced, change: 'unavailable' };
  return { ...row, baseline: null, delta: null, held: false, change: 'unnamed' };
}

/** @param {{ tool: string, rules: { rule: string, change: string, count: number }[] }} t @param {string} command */
export function unnamedLines(t, command) {
  const rows = t.rules.filter((r) => isExcess(r.rule) && r.change === 'unnamed');
  return rows.length ? [`== ${t.tool} · ${rows.map((r) => `${r.rule} ${r.count}`).join(', ')}: not in the baseline yet, reported, not held; ${command} writes it`] : [];
}

/** @param {string} tool @param {{ rule: string, change: string, count: number | null, baseline: number }} r */
export function excessLine(tool, r) {
  if (!isExcess(r.rule)) return null;
  if (r.change === 'unavailable') return `!! ${tool} · ${r.rule}: not measured in this run, and the baseline holds ${r.baseline}: an unmeasured excess is unavailable, never 0`;
  return `!! ${tool} · ${r.rule}: ${r.count} above the threshold in all, the baseline allows ${r.baseline} (+${r.count - r.baseline})`;
}

/**
 * @param {Record<string, number>} rules @param {{ rule: string, count: number | null, baseline: number | null, change?: string }} r
 * @param {{ raise: boolean, initialize: boolean }} how @param {{ lowered: object[], raised: object[], refused: object[] }} moves  a first write is in `lowered`, from not held
 */
export function setExcess(rules, r, { raise, initialize }, moves) {
  if (r.change === 'reported') return;
  const unmeasured = r.count === null;
  if (unmeasured || (r.baseline === null && !initialize)) {
    if (r.baseline !== null) rules[r.rule] = r.baseline;
    return;
  }
  if (r.baseline === null || r.count < r.baseline) moves.lowered.push(r);
  else if (r.count > r.baseline) (raise ? moves.raised : moves.refused).push(r);
  rules[r.rule] = r.baseline === null || r.count < r.baseline || raise ? r.count : r.baseline;
}
