// @ts-check
// The close-out reviewers' train reviews, one shape from the close-out's comments through train_inputs to the snapshot: #1266
import { CLOSEOUT_REVIEWERS } from '../../lib/settings.mjs';
import { NAMES as REVIEWER_NAME } from '../../lib/reviewers.mjs';

export const MARK = 'closeout_reviews';
export const REVIEW = 'closeout_review:';
const SAID = /^kept (\d+) critical (\d+) briefs (\d+)(?: cost (.+))?$/;

/** Every close-out reviewer's is one shape (lib/train-run.mjs `finishTrain`). @param {string | null | undefined} review @param {number | null} [closeOut] */
export function codexOf(review, closeOut = null) {
  const total = String(review ?? '').match(/Kept findings:\s*(\d+)\s*\(critical:\s*(\d+)\)/);
  if (!total) return null;
  const text = String(review);
  const rows = [...text.matchAll(/^\|\s*#(\d+)\s*\|([^|]*)\|\s*(\d+)\s*\|/gm)];
  const byPr = new Map(rows.map((m) => [Number(m[1]), m[3]]));
  // "~$0.42 + 1 PR unpriced" is the known part and how many are not, never $0.42 as the total.
  const priced = (text.match(/Kept findings:[^\n]*/)?.[0] ?? '').match(/~\$([\d.]+)( \+ \d+ PRs? unpriced)?/);
  const unread = rows.filter((m) => /empty answer/i.test(m[2])).map((m) => Number(m[1]));
  return { kept: total[1], critical: total[2], cost: priced ? `${priced[1]}${priced[2] ?? ''}` : null, byPr, closeOut, briefs: rows.length, unread };
}

/** '' for a reviewer with no comment. @param {string[]} comments @returns {Record<string, string>} */
const reviewsOf = (comments) => Object.fromEntries(CLOSEOUT_REVIEWERS.map((name) => [name, comments.filter((b) => b.startsWith(`### ${REVIEWER_NAME[name]} train review`)).at(-1) ?? '']));

/** @param {string} name @param {string} text @returns {[string, string][]} */
function valuesOf(name, text) {
  const r = text ? codexOf(text) : null;
  if (!r) return [[`${REVIEW}${name}`, text ? 'unreadable' : 'none']];
  const said = `kept ${r.kept} critical ${r.critical} briefs ${r.briefs}${r.cost ? ` cost ${r.cost}` : ''}`;
  return [[`${REVIEW}${name}`, said], ...[...r.byPr].map(([pr, kept]) => /** @type {[string, string]} */ ([`${REVIEW}${name}:${pr}`, `${kept}${r.unread.includes(pr) ? ' unread' : ''}`]))];
}

/** @param {number} closeOut @param {string[]} comments @param {boolean} [closed] read after it closed, so never again @returns {[string, string][]} */
export const reviewValues = (closeOut, comments, closed = false) => [[MARK, `#${closeOut}${closed ? ' closed' : ''}`], ...Object.entries(reviewsOf(comments)).flatMap(([name, text]) => valuesOf(name, text))];

/** Null until the station read a close-out's comments. @param {(input: string) => string | null} value @param {string[]} inputs the train's */
export function reviewsFromInputs(value, inputs) {
  const issue = /^#(\d+)(?: closed)?$/.exec(value(MARK) ?? '')?.[1];
  if (!issue) return null;
  const reviewers = CLOSEOUT_REVIEWERS.map((name) => {
    const said = value(`${REVIEW}${name}`) ?? 'none';
    const m = SAID.exec(said);
    const prs = m
      ? inputs
          .filter((i) => i.startsWith(`${REVIEW}${name}:`) && value(i) !== 'none')
          .map((i) => ({ pr: Number(i.slice(`${REVIEW}${name}:`.length)), cell: String(value(i)).split(' ') }))
          .sort((a, b) => a.pr - b.pr)
          .map(({ pr, cell }) => ({ pr, kept: Number(cell[0]), unread: cell[1] === 'unread' }))
      : [];
    return { name, review: m ? 'posted' : said === 'unreadable' ? 'unreadable' : 'none', kept: m ? Number(m[1]) : null, critical: m ? Number(m[2]) : null, briefs: m ? Number(m[3]) : null, cost: m?.[4] ?? null, prs };
  });
  return { issue: Number(issue), reviewers };
}

/** codexOf's shape again, for the watch's readers; null unless posted. @param {ReturnType<typeof reviewsFromInputs>} reviews @param {string} name */
export function postedOf(reviews, name) {
  const r = reviews?.reviewers.find((x) => x.name === name);
  if (!reviews || r?.review !== 'posted') return null;
  return { kept: String(r.kept), critical: String(r.critical), cost: r.cost, byPr: new Map(r.prs.map((p) => [p.pr, String(p.kept)])), closeOut: reviews.issue, briefs: Number(r.briefs), unread: r.prs.filter((p) => p.unread).map((p) => p.pr) };
}
