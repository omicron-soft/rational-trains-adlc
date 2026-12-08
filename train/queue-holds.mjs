// @ts-check
// The release queue's holds at the start into a train branch, in order; each throws its stop with `step: 'start'` (#1980).

/** @typedef {(o: Record<string, any>) => Promise<void> | void} Hold */

/**
 * Its reviews (#1732), its Done-when IDs (#1510), its locked test (#1741), then the tripwire (#1980): the owner is asked
 * only about a car the other holds let through.
 * @param {{ reviews?: Hold | null, doneIds?: Hold, lockedTests?: Hold, tripwire?: Hold, pr: number, issue: number, train: number, head: string, base: string,
 *   files: string[], sh: (cmd: string, args: string[]) => string, log: (line: string) => void, dryRun?: boolean }} o
 */
export async function startHolds({ reviews, doneIds, lockedTests, tripwire, pr, issue, train, head, base, files, sh, log, dryRun }) {
  await reviews?.({ pr, head, base, changed: files, git: (/** @type {string[]} */ args) => sh('git', args), log });
  for (const hold of [doneIds, lockedTests]) await hold?.({ car: issue, train, head, sh, log });
  await tripwire?.({ car: issue, train, pr, base, head, files, sh, log, dryRun });
}
