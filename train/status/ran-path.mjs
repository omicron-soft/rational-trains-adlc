// @ts-check
// The critical path as a finished train ran it (#1264): the Factory Center's rule, from the snapshot's own cars.
import { carMoments } from '../watch/train-railgun.mjs';

/** @typedef {{ car: number, depends: number[], state: string, moments: { stage: string, at: string | null }[], first_opened_at: string | null, merged_at: string | null }} RanCar */

const DONE = ['merged', 'closed'];

/** @param {number[][]} paths */
export const longest = (paths) => paths.reduce((a, b) => (b.length > a.length ? b : a), /** @type {number[]} */ ([]));

/** Each car's longest chain back through `before`, memoized; a cycle ends. @param {(n: number) => number[]} before @returns {(n: number) => number[]} */
export function chainOf(before) {
  /** @type {Map<number, number[]>} */
  const memo = new Map();
  /** @param {number} n @param {Set<number>} on @returns {number[]} */
  const chain = (n, on) => {
    const kept = memo.get(n);
    if (kept) return kept;
    if (on.has(n)) return [];
    on.add(n);
    const out = [...longest(before(n).map((d) => chain(d, on))), n];
    on.delete(n);
    memo.set(n, out);
    return out;
  };
  return (n) => chain(n, new Set());
}

/** @param {string | null | undefined} v */
const ms = (v) => {
  const x = Date.parse(v ?? '');
  return Number.isFinite(x) ? x : null;
};

/** GO as carMoments takes it; a car with none starts at its first PR's opening, else its merge. @param {RanCar} c */
const goOf = (c) => ms(carMoments(c.moments.map((m) => ({ stage: m.stage, detail: `#${c.car}`, ts: m.at })), c.car, c.first_opened_at).go) ?? ms(c.first_opened_at) ?? ms(c.merged_at);

/**
 * Each merged car's chain back through the dependency that merged last; of those, the one spanning longest from its first
 * car's GO to its last car's merge; a chain of one car is none (#1380). Null while a car is neither merged nor closed, or no chain.
 * @param {RanCar[]} cars @returns {number[] | null}
 */
export function ranPath(cars) {
  if (cars.some((c) => !DONE.includes(c.state))) return null;
  const merged = new Map(cars.filter((c) => c.state === 'merged' && ms(c.merged_at) != null).map((c) => [c.car, c]));
  const at = (/** @type {number} */ n) => Number(ms(merged.get(n)?.merged_at));
  const chain = chainOf((n) => (merged.get(n)?.depends ?? []).filter((d) => merged.has(d)).sort((a, b) => at(b) - at(a)).slice(0, 1));
  const spans = [...merged.keys()].map(chain).map((p) => ({ p, span: at(Number(p.at(-1))) - Number(goOf(/** @type {RanCar} */ (merged.get(p[0])))) }));
  return spans.filter((s) => s.p.length > 1).sort((a, b) => b.span - a.span || b.p.length - a.p.length)[0]?.p ?? null;
}
