// @ts-check
import { CHANGELOG_ANCHOR } from './release-files.mjs';

/** @param {string} text */
const headings = (text) => String(text).split('\n').filter((l) => l.startsWith('## '));
/** @param {string} text */
const anchors = (text) => String(text).split(CHANGELOG_ANCHOR).length - 1;
/** @param {string} text */
const aboveAnchor = (text) => headings(String(text).split(CHANGELOG_ANCHOR)[0]).length;

/**
 * Null when `after` keeps every version heading of `before`, word for word and in order, and its one anchor where it was.
 * @param {string} before @param {string} after
 * @returns {string | null}
 */
export function historyRefusal(before, after) {
  if (anchors(before) !== 1 || anchors(after) !== 1) return 'its "new entries" anchor is gone or doubled';
  const [was, is] = [headings(before), headings(after)];
  if (was.length !== is.length || was.some((h, i) => h !== is[i])) return 'a version heading is changed, moved, added or removed';
  if (aboveAnchor(before) !== aboveAnchor(after)) return 'its "new entries" anchor moved';
  return null;
}

/**
 * The release files a car into a train branch carries; the notes file is not one of them when the train's plan names it
 * among the car's own touches and the car rewrites its history alone (#2087).
 * @param {{ changed: string[], release: { list: string[], manifest: string | null, changelog: string }, planned: () => string[], textAt: (rev: 'base' | 'head', file: string) => string }} o
 * @returns {string[]}
 */
export function carriedReleaseFiles({ changed, release, planned, textAt }) {
  const carried = changed.filter((f) => release.list.includes(f) && f !== release.manifest);
  if (!carried.includes(release.changelog) || !planned().includes(release.changelog)) return carried;
  const why = historyRefusal(textAt('base', release.changelog), textAt('head', release.changelog));
  if (why) throw new Error(`the train's plan lets this car rewrite ${release.changelog}'s history, but ${why}: keep every version heading and the anchor as they are, and add no entry`);
  return carried.filter((f) => f !== release.changelog);
}

/**
 * carriedReleaseFiles for the queue's start check: `planned` is called only when the car changes the notes file.
 * @param {{ sh: (cmd: string, args: string[]) => string, changed: string[], release: { list: string[], manifest: string | null, changelog: string }, base: string, head: string, planned: () => string[] }} o
 * @returns {string[]}
 */
export function trainCarried({ sh, changed, release, base, head, planned }) {
  const textAt = (/** @type {'base' | 'head'} */ rev, /** @type {string} */ f) => sh('git', ['show', `${rev === 'base' ? base : head}:${f}`]);
  try {
    return carriedReleaseFiles({ changed, release, planned, textAt });
  } catch (error) {
    throw Object.assign(/** @type {Error} */ (error), { step: 'start' });
  }
}
