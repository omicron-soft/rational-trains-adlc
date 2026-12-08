// A sleep is the wall clock moving while the monotonic one does not (WSL2's VM frozen in standby): above MAX_SLEW of
// the monotonic time, which no kernel slew reaches, plus MIN_SLEEP_MS. An unreadable clock is nothing to say.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { stateDir } from '../lib/files.mjs';

export const MIN_SLEEP_MS = 2 * 60_000;
export const MAX_SLEW = 0.12;
const MIN_SLEW_WINDOW_MS = 5 * 60_000;

/** Linux's boot id, else macOS's boot session; null when neither can be read. */
export const bootIdOf = ({ file = '/proc/sys/kernel/random/boot_id', sysctl = 'sysctl' } = {}) => {
  try {
    return fs.readFileSync(file, 'utf8').trim() || null;
  } catch {
    try {
      return execFileSync(sysctl, ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 }).trim() || null;
    } catch {
      return null;
    }
  }
};

/** `monoMs` is CLOCK_MONOTONIC, the same clock in every process of one boot while `bootId` matches. */
export function readClock({ wall = Date.now, mono = () => Number(process.hrtime.bigint() / 1_000_000n), boot = bootIdOf } = {}) {
  return { wallMs: wall(), monoMs: mono(), bootId: boot() };
}

/** Null when they cannot be compared; `restarted` is another boot. */
export function hostGap(a, b, { slew = 0 } = {}) {
  if (![a?.wallMs, a?.monoMs, b?.wallMs, b?.monoMs].every(Number.isFinite)) return null;
  const [bootA, bootB] = [a.bootId ?? null, b.bootId ?? null];
  if (bootA && bootB && bootA !== bootB) return { restarted: true, wallMs: b.wallMs - a.wallMs, monoMs: null, gapMs: null, sleptMs: 0 };
  if (Boolean(bootA) !== Boolean(bootB)) return null;
  const wallMs = b.wallMs - a.wallMs;
  const monoMs = b.monoMs - a.monoMs;
  if (wallMs < 0 || monoMs < 0) return null;
  const gapMs = wallMs - monoMs;
  const rate = Number.isFinite(slew) && Math.abs(slew) <= MAX_SLEW ? slew : 0;
  const sleptMs = gapMs > MIN_SLEEP_MS + monoMs * MAX_SLEW ? Math.round(gapMs - monoMs * rate) : 0;
  return { restarted: false, wallMs, monoMs, gapMs, sleptMs };
}

/** An interval too short, or outside what a kernel can slew, keeps the rate measured before it. */
export function slewOf(gap, previous = null) {
  const kept = Number.isFinite(previous) && Math.abs(previous) <= MAX_SLEW ? previous : null;
  if (!gap || gap.restarted || !(gap.monoMs >= MIN_SLEW_WINDOW_MS)) return kept;
  const rate = gap.gapMs / gap.monoMs;
  return Math.abs(rate) <= MAX_SLEW ? Math.round(rate * 10_000) / 10_000 : kept;
}

export const sleptText = (ms) => `about ${Math.max(1, Math.round(ms / 60_000))} min`;

/** {} when the host did not sleep or the clocks could not be read. */
export function sleptDuring(start, end = readClock()) {
  try {
    const slept = hostGap(start, end)?.sleptMs ?? 0;
    return slept > 0 ? { hostSleptSeconds: Math.round(slept / 1000) } : {};
  } catch {
    return {};
  }
}


export const sleepLog = (dir = stateDir()) => path.join(dir, 'host-sleeps.jsonl');

export const clockFile = (dir = stateDir()) => path.join(dir, 'host-clock.json');

export function logSleep(entry, file = sleepLog()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

/** A missing file or a broken line is no sleep. */
export function readSleeps(file = sleepLog()) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((e) => e && Number.isFinite(Date.parse(e.from)) && Number.isFinite(Date.parse(e.to)) && Date.parse(e.to) >= Date.parse(e.from) && Number(e.sleptMs) > 0)
    .map((e) => ({ ...e, sleptMs: Number(e.sleptMs) }));
}

/**
 * One chain for the host, never per train: two conductors' intervals would overlap. The sleep is logged before the
 * chain moves on, and a reading older than the last link is dropped; throws when a file cannot be written.
 */
export function chainReading(clock, { dir = stateDir(), by = {} } = {}) {
  if (!Number.isFinite(clock?.wallMs) || !Number.isFinite(clock?.monoMs)) return null;
  const file = clockFile(dir);
  let last = null;
  try {
    last = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // The first link, or a file that cannot be read: the chain starts here.
  }
  // Older on both clocks, and not known to be of another boot (whose monotonic clock starts again).
  const otherBoot = Boolean(last?.bootId && clock.bootId && last.bootId !== clock.bootId);
  if (!otherBoot && Number.isFinite(last?.wallMs) && Number.isFinite(last?.monoMs) && clock.monoMs < last.monoMs && clock.wallMs <= last.wallMs) return null;
  const gap = hostGap(last, clock, { slew: last?.slew ?? 0 });
  const sleep = gap?.sleptMs > 0 ? { from: new Date(last.wallMs).toISOString(), to: new Date(clock.wallMs).toISOString(), sleptMs: gap.sleptMs, ...by } : null;
  if (sleep) logSleep(sleep, sleepLog(dir));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Written whole or not at all: a beat of another train may be reading it.
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ ...clock, slew: slewOf(gap, last?.slew ?? null) }));
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
  return sleep;
}

/** Entries from the same `from` are one sleep, the closer second reading kept; different readings are never merged. */
export function sleepsDuring(sleeps, fromMs, toMs) {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return [];
  const at = (e) => [Date.parse(e.from), Date.parse(e.to)];
  const kept = new Map();
  for (const e of sleeps.filter((x) => at(x)[1] > fromMs && at(x)[0] < toMs)) {
    const seen = kept.get(at(e)[0]);
    if (!seen || at(e)[1] < at(seen)[1]) kept.set(at(e)[0], e);
  }
  return [...kept.values()].sort((x, y) => at(x)[0] - at(y)[0]);
}
