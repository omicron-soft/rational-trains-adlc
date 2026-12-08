// @ts-check
// A car's state from its PR rows, its lane and its newest hand-back: the snapshot's and the board tool's one rule (#1112).

/** This train's car PRs: the release PR, from `train/<Version>` or closing the train, is no car (#1262). @template {Record<string, unknown>} R @param {R[]} rows @param {number} train @returns {R[]} */
export const carPrs = (rows, train) => rows.filter((r) => Number(r.train_issue) === train && !String(r.branch ?? '').startsWith('train/') && Number(r.car_issue) !== train);

/** @param {{ prs: Record<string, unknown>[], lane: unknown, hand: { status: string | null } | null }} o prs oldest first */
export function carState({ prs, lane, hand }) {
  const newest = prs.at(-1);
  if (prs.some((p) => p.state === 'MERGED')) return 'merged';
  if (newest?.state === 'OPEN') return hand?.status === 'blocked' ? 'blocked' : hand?.status === 'ready' ? 'ready' : 'review';
  if (lane) return 'working';
  return newest?.state === 'CLOSED' ? 'closed' : 'planned';
}

/** #1266: an issue closed with no merge and no open PR is a dropped or manual car, whatever a lane still says. @param {string} state @param {boolean} closed */
export const closedByHand = (state, closed) => (closed && ['planned', 'working'].includes(state) ? 'closed' : state);

/** #1329: a closed sub-issue with no PR is manual work done (#1005, #1089), whatever moves were recorded. @param {{ move: string, prs: unknown[], closed: boolean }} o */
export const boardStatus = ({ move, prs, closed }) => (closed && !prs.length ? 'Done' : move);
