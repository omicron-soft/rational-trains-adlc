import { reviewsHold } from '../cloud-reviewer/lib/ladder.mjs';
import { decideSavedFile } from '../cloud-reviewer/lib/read-gate.mjs';
import { readJson } from '../lib/files.mjs';
import { loadRounds, roundsFile } from '../cloud-reviewer/lib/round-loader.mjs';
import { evidenceRefusal } from './queue-evidence.mjs';
import { lastRoundOf } from './settings.mjs';

export { roundsFile };

/**
 * Null when the reviews let PR `pr` merge at `head`; rounds that are not a list are no review.
 * @param {{ pr: number, head: string, file?: string, read?: (file: string) => any, rounds?: any, lastRound?: (pr: number) => number, gate?: import('../cloud-reviewer/lib/read-gate.mjs').ReadGate, write?: (file: string, text: string) => void }} o
 * @returns {string | null}
 */
export function reviewsRefusal({ pr, head, file = roundsFile(pr), read = readJson, rounds = read(file), lastRound = lastRoundOf, gate = undefined, write = undefined }) {
  if (!Array.isArray(rounds)) return `no review is recorded for PR #${pr} on this machine (${file}): run car-report first (car-report.mjs --pr ${pr} --post)`;
  decideSavedFile(rounds, file, gate, write);
  const why = reviewsHold({ rounds, head, lastRound: lastRound(pr) });
  return why && `the reviews of PR #${pr} do not let it merge: ${why}. Have the findings, and a last round's P1 fixes at this head, verified by a session that did not write the car (verify-findings.mjs --pr ${pr} --post, #1574, #1575) or review the fix by the ladder, post the car report again (car-report.mjs --pr ${pr} --post), then run the queue again`;
}

/**
 * Throws, step `start`, when the loader (#1597), reviewsRefusal or then evidenceRefusal (#1508) refuses: the queue's next run takes the car again.
 * @param {Omit<Parameters<typeof reviewsRefusal>[0], 'rounds'> & Omit<Parameters<typeof evidenceRefusal>[0], 'rounds' | 'read'> & { evidence?: typeof evidenceRefusal, load?: typeof loadRounds }} o
 */
export async function checkReviews({ evidence = evidenceRefusal, load = loadRounds, base, changed, git, env, log, read = readJson, file, ...o }) {
  const loaded = await load(o.pr, { file: file ?? roundsFile(o.pr), read, keep: false });
  const why = loaded.refusal ?? reviewsRefusal({ ...o, file: loaded.file, rounds: loaded.rounds }) ?? (await evidence({ pr: o.pr, head: o.head, base, changed, git, env, log, rounds: loaded.rounds }));
  if (why) throw Object.assign(new Error(why), { step: 'start' });
}
