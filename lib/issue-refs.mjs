// @ts-check
// GitHub writes every bare #N of a text that references a transferred issue as owner/repo#N, its own repository's too: rt#87
import { config } from './config.mjs';

/** @returns {string | null} owner/name in lower case; null where none is configured, and then only a bare #N is this repository's */
export function thisRepo() {
  try {
    return config().repo.toLowerCase();
  } catch {
    return null;
  }
}

const REF = /(?:(?<![\w./-])([\w.-]+\/[\w.-]+)|(?<![\w.-]))#(\d+)\b/g;
const ROW = /^\s*\|\s*(\d+)\s*\|\s*(?:([\w.-]+\/[\w.-]+))?#(\d+)\b/;

const ours = (/** @type {string | undefined} */ named, /** @type {string | null} */ repo) => !named || named.toLowerCase() === repo;

/** @param {unknown} text @param {string | null} [repo] @returns {number[]} */
export const ownIssueRefs = (text, repo = thisRepo()) => [...String(text ?? '').matchAll(REF)].filter((m) => ours(m[1], repo)).map((m) => Number(m[2]));

/** @param {unknown} line @param {string | null} [repo] @returns {{ place: number, car: number } | null} */
export function planRow(line, repo = thisRepo()) {
  const m = String(line ?? '').match(ROW);
  return m && ours(m[2], repo) ? { place: Number(m[1]), car: Number(m[3]) } : null;
}

const WITH = /\(with ((?:[\w.-]+\/[\w.-]+)?#\d+(?:(?:\s*,\s*|\s*,?\s+and\s+)(?:[\w.-]+\/[\w.-]+)?#\d+)*)\)/g;

/**
 * The issues a plan row's car carries, its car cell's `(with #a, #b)` (#760); never the depends-on cell's numbers.
 * @param {unknown} line @param {string | null} [repo] @returns {number[]}
 */
export function carriedIssues(line, repo = thisRepo()) {
  const row = planRow(line, repo);
  const cell = String(line ?? '').split('|')[2] ?? '';
  return row ? [...new Set([...cell.matchAll(WITH)].flatMap((m) => ownIssueRefs(m[1], repo)))].filter((n) => n !== row.car) : [];
}
