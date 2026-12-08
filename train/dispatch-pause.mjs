// @ts-check
// The dispatcher's pause file, changed only under dispatch-pause.lock (#948 G2): the owner's `--pause` and `--resume`, and
// the health check's own hold, which carries its owner and token (G3) and never replaces an owner's pause.
import fs from 'node:fs';
import path from 'node:path';

import { tryHold } from '../lib/lock.mjs';

/** dispatch.sh reads it by this name. */
export const PAUSED = 'dispatch-paused.json';
const HEALTH_OWNER = 'health';
const WAIT_MS = 30_000;

/** @param {any} value */
export const isHealthHold = (value) => value?.owner === HEALTH_OWNER && typeof value.token === 'string';

/** @param {string} file @returns {any} null for a file not there or unreadable as JSON */
const readPause = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** @param {number} ms */
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** @template T @param {string} stateDir @param {(file: string) => T} change @returns {T} */
export function underPauseLock(stateDir, change) {
  fs.mkdirSync(stateDir, { recursive: true });
  const lock = path.join(stateDir, 'dispatch-pause.lock');
  const deadline = Date.now() + WAIT_MS;
  let fd = tryHold(lock);
  while (fd == null && Date.now() < deadline) {
    nap(100);
    fd = tryHold(lock);
  }
  if (fd == null) throw new Error(`the pause did not change: ${lock} stayed held for ${WAIT_MS / 1000} s`);
  try {
    return change(path.join(stateDir, PAUSED));
  } finally {
    fs.closeSync(fd);
  }
}

/** @param {string} stateDir @param {{ reason: string, token: string, now: Date, say: (action: string) => void }} o @returns {'held' | 'owner'} */
export const holdForHealth = (stateDir, { reason, token, now, say }) =>
  underPauseLock(stateDir, (file) => {
    if (fs.existsSync(file) && !isHealthHold(readPause(file))) return 'owner';
    fs.writeFileSync(file, `${JSON.stringify({ owner: HEALTH_OWNER, token, at: now.toISOString(), reason })}\n`);
    say(`PAUSED: ${reason}`);
    return 'held';
  });

/** Only the hold `token` names: an owner's pause, or another hold, stays. @param {string} stateDir @param {{ token: string, say: (action: string) => void }} o @returns {'none' | 'kept' | 'cleared'} */
export const releaseHealthHold = (stateDir, { token, say }) =>
  underPauseLock(stateDir, (file) => {
    if (!fs.existsSync(file)) return 'none';
    const p = readPause(file);
    if (!isHealthHold(p) || p.token !== token) return 'kept';
    fs.rmSync(file, { force: true });
    say('RESUMED: the health check passed');
    return 'cleared';
  });
