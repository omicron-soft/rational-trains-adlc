// @ts-check
// #1136, #1544: a gating review that opened too small a share of a large car's changed files takes no place on the
// ladder until its one cross-check; after that it counts.
import fs from 'node:fs';
import { GATING, reviewHappened } from './ladder.mjs';
import { reviewerWhole } from './reviewer-settings.mjs';

/** @typedef {{ minPercent: number, minFiles: number }} ReadGate */
/** @typedef {{ read: number, of: number, percent: number, minPercent: number, minFiles: number, again?: boolean }} ThinRead */
/** @typedef {{ read: number, of: number, percent: number, minPercent: number, minFiles: number, first?: number }} CrossCheck */

/** The gate given, else the settings'. @param {ReadGate | null} [given] @returns {ReadGate} */
export const readGate = (given = null) => given ?? { minPercent: reviewerWhole('RT_REVIEW_MIN_READ_PERCENT'), minFiles: reviewerWhole('RT_REVIEW_READ_GATE_FILES') };

/** @param {unknown} v */
const count = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/** @param {{ changedRead?: unknown, changedFiles?: unknown }} s */
const measured = (s) => count(s?.changedRead) != null && count(s?.changedFiles) != null;

/** @param {{ changedRead?: unknown, changedFiles?: unknown }} s @returns {string} */
export const readShare = (s) => (measured(s) && Number(s.changedFiles) > 0 ? ` (${Math.floor((100 * Number(s.changedRead)) / Number(s.changedFiles))}%)` : '');

/**
 * @param {{ changedRead?: unknown, changedFiles?: unknown }} counts
 * @param {ReadGate} gate
 * @returns {ThinRead | null}
 */
export function thinRead({ changedRead, changedFiles }, { minPercent, minFiles }) {
  const read = count(changedRead);
  const of = count(changedFiles);
  if (read == null || of == null || of < minFiles || read * 100 >= minPercent * of) return null;
  return { read, of, percent: Math.floor((100 * read) / of), minPercent, minFiles };
}

/** @param {ThinRead} t @returns {CrossCheck} */
const crossCheckOf = ({ read, of, percent, minPercent, minFiles }) => ({ read, of, percent, minPercent, minFiles });

/**
 * A gating review's stats with its decision, saved with the round; with no gate nothing is decided, and a later report
 * decides. A review that had its one re-run counts (#1544): its share is kept as its cross-check, and it is never thin.
 * A run that failed is no review, so it is never thin either (#1527).
 * @template {{ ran?: boolean, gate?: unknown, changedRead?: unknown, changedFiles?: unknown }} S
 * @param {S} stats @param {string} key @param {ReadGate | null | undefined} gate @param {{ rerun?: { thin?: ThinRead } } | null} [result]  its rerun: the one re-run was had
 * @returns {S | S & { thinRead: ThinRead | null, crossCheck?: CrossCheck }}
 */
export function decide(stats, key, gate, result = null) {
  if (!gate || !stats?.ran || !GATING.includes(key)) return stats;
  if (!reviewHappened(stats.gate, stats)) return { ...stats, thinRead: null };
  const t = thinRead(stats, gate);
  const first = result?.rerun?.thin;
  if (!result?.rerun || !(t || (first && measured(stats)))) return { ...stats, thinRead: t };
  return { ...stats, thinRead: null, crossCheck: { ...(t ?? shareOf(stats, gate)), ...(first ? { first: first.read } : {}) } };
}

/** @param {{ changedRead?: unknown, changedFiles?: unknown }} s @param {ReadGate} gate @returns {CrossCheck} */
const shareOf = (s, { minPercent, minFiles }) => {
  const [read, of] = [Number(s.changedRead), Number(s.changedFiles)];
  return { read, of, percent: of > 0 ? Math.floor((100 * read) / of) : 0, minPercent, minFiles };
};

/**
 * The report's line per thin or cross-checked gating round, a blank line before them; none, nothing.
 * @param {any[]} rounds @param {(key: string) => string} nameOf
 * @returns {string[]}
 */
export function thinLines(rounds, nameOf) {
  const line = (r, key) => (r[key].thinRead ? thinText(nameOf(key), r[key].thinRead) : crossText(nameOf(key), r[key].crossCheck));
  const lines = rounds.flatMap((r) => GATING.filter((key) => r[key]?.ran && (r[key].thinRead || r[key].crossCheck)).map((key) => `_At \`${String(r.head).slice(0, 7)}\`: ${line(r, key)}._`));
  return lines.length ? ['', ...lines] : [];
}

/** @param {string} model @param {ThinRead} t */
export const thinText = (model, t) =>
  `${model} read ${t.read} of ${t.of} changed files (${t.percent}%), under RT_REVIEW_MIN_READ_PERCENT (${t.minPercent}) on a car of ${t.minFiles} or more files: not the gating review until its one cross-check; run ${model} again, once, its focus naming the unread files`;

/** @param {string} model @param {CrossCheck} c */
export const crossText = (model, c) =>
  `${model} read ${c.read} of ${c.of} changed files (${c.percent}%) across the run and its cross-check${c.first != null ? ` (the run alone ${c.first})` : ''}, RT_REVIEW_MIN_READ_PERCENT ${c.minPercent}: the round counts, and it is never run a third time (#1544)`;

/**
 * A saved thin decision in today's terms (#1544): one with its re-run had is cross-checked, one at today's share is
 * not thin; null, no change.
 * @param {ThinRead} t @param {ReadGate} gate
 */
const migrated = (t, gate) => (t.again ? { thinRead: null, crossCheck: crossCheckOf(t) } : thinRead({ changedRead: t.read, changedFiles: t.of }, gate) ? null : { thinRead: null });

/** @param {any} s @param {ReadGate} gate */
const savedNext = (s, gate) => {
  if (!reviewHappened(s.gate, s)) return s.thinRead ? { thinRead: null } : null;
  if (s.thinRead === undefined) return measured(s) ? { thinRead: thinRead(s, gate) } : null;
  return s.thinRead ? migrated(s.thinRead, gate) : null;
};

/**
 * Saved gating stats measured before #1136 take their decision now, and a decision saved before #1544 is migrated;
 * a not-thin decision, and an unmeasured count, stay; a failed run's thin decision is taken back (#1527). Counts,
 * findings and verdicts are never changed.
 * @param {any[]} rounds  changed in place
 * @param {ReadGate} gate
 * @param {boolean} [changed]  already changed by the caller: returned true either way
 * @returns {boolean}
 */
export function decideSaved(rounds, gate, changed = false) {
  for (const round of Array.isArray(rounds) ? rounds : []) {
    for (const key of GATING) {
      const s = round?.[key];
      const next = s?.ran ? savedNext(s, gate) : null;
      if (!next) continue;
      Object.assign(s, next);
      changed = true;
    }
  }
  return changed;
}

/**
 * decideSaved, the rounds written back to `file` when it decided any.
 * @param {any[]} rounds @param {string} file @param {ReadGate} [gate]
 * @param {(file: string, text: string) => void} [write]
 */
export function decideSavedFile(rounds, file, gate = readGate(), write = fs.writeFileSync) {
  if (decideSaved(rounds, gate)) write(file, JSON.stringify(rounds, null, 2));
  return rounds;
}
