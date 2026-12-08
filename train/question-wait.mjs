// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { readJson, trainLock } from '../lib/files.mjs';

export const QUESTION = 'question';
/** dispatch.mjs filesOf's state file, named here so the snapshot imports no dispatcher. */
export const STATE_FILE = 'dispatch-state.json';

/**
 * #1857: the question the dispatcher found its running conductor standing at (watchPrompt), a wait for the person; null with
 * none, or with one of an earlier run of the conductor.
 * @param {any} lock the dispatcher's train lock @param {any} state its state file
 * @returns {{ kind: string, train: number, car: null, what: string, since: string | null } | null}
 */
function questionWait(lock, state) {
  const p = state?.prompt;
  const train = Number(lock?.train);
  if (!(train > 0) || p?.train !== train || p.startedAt !== (lock.startedAt ?? null) || !(p.waits === true || typeof p.saidAt === 'string')) return null;
  return { kind: QUESTION, train, car: null, what: `its conductor stands at a question: "${String(p.key ?? '')}"`, since: typeof p.seenAt === 'string' ? p.seenAt : null };
}

/** @param {string} dir the dispatcher's state folder */
export const questionIn = (dir) => questionWait(readJson(trainLock(dir), null), readJson(path.join(dir, STATE_FILE), null));

/** #1857 S1: a conductor gone while its lock stands stale is at no question; never throws. @param {string} dir @param {boolean} dry */
export function forgetQuestion(dir, dry) {
  const file = path.join(dir, STATE_FILE);
  const { prompt, ...rest } = readJson(file, null) ?? {};
  if (dry || !prompt) return;
  try {
    fs.writeFileSync(file, JSON.stringify(rest));
  } catch {
    // Kept, the stale lock is said all the same, and --unlock ends the wait with the lock.
  }
}
