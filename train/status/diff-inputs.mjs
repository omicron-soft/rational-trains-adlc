// @ts-check
// A car PR's diffOf record (train/watch/train-railgun.mjs) as two train_inputs values and back, byte for byte: #1266
const DIFF = 'diff:';
const HEAD = /^(\S+) (\S+) (\S+) (whole|partial) (\d+|\?)$/;

/** @typedef {{ pr: number, state: string, createdAt: string | null, mergedAt: string | null, byClass: Record<string, { add: number, del: number }>, partial: boolean, format: number | null }} Diff */

/** @param {Diff} d @returns {[string, string][]} */
export const diffValues = (d) => [
  [`${DIFF}${d.pr}`, `${d.state || '-'} ${d.createdAt ?? '-'} ${d.mergedAt ?? '-'} ${d.partial ? 'partial' : 'whole'} ${d.format ?? '?'}`],
  [`${DIFF}${d.pr}:lines`, Object.entries(d.byClass).map(([c, n]) => `${c} ${n.add} ${n.del}`).join(' ')],
];

/** Null for a PR whose diff the station never read. @param {(input: string) => string | null} value @param {number | null} pr @returns {Diff | null} */
export function diffFromInputs(value, pr) {
  const head = pr == null ? null : HEAD.exec(value(`${DIFF}${pr}`) ?? '');
  const lines = pr == null ? null : value(`${DIFF}${pr}:lines`);
  if (!head || lines == null) return null;
  const words = lines.split(' ').filter(Boolean);
  /** @type {Diff['byClass']} */
  const byClass = {};
  for (let i = 0; i + 2 < words.length; i += 3) byClass[words[i]] = { add: Number(words[i + 1]), del: Number(words[i + 2]) };
  const at = (/** @type {string} */ v) => (v === '-' ? null : v);
  return { pr: Number(pr), state: head[1] === '-' ? '' : head[1], createdAt: at(head[2]), mergedAt: at(head[3]), byClass, partial: head[4] === 'partial', format: head[5] === '?' ? null : Number(head[5]) };
}
