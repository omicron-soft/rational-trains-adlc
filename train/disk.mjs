#!/usr/bin/env node
// @ts-check
// node rational-trains/train/disk.mjs --gate [--dir DIR]: the gate's disk floor (#1842). Exit 0 with RT_DISK_FLOOR_GB 0 or
// met, 2 and a `WAIT: ` line under it or unread, 3 a value the loader refuses.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMainModule, loadSettings, primaryCheckout } from '../lib/settings.mjs';
import { productRoot } from '../lib/system-root.mjs';

export const GB = 1e9;
const LOOK_EVERY = 256;

/** @param {number} n */
export const bytesSaid = (n) => {
  if (n >= 10 * GB) return `${Math.round(n / GB)} GB`;
  if (n >= GB) return `${(n / GB).toFixed(1)} GB`;
  return n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.round(n / 1e3)} kB`;
};

/** The bytes this user may still write on dir's volume; null when unread. @param {string} dir @returns {number | null} */
export function freeOf(dir) {
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

/** A folder or entry gone since it was listed is no loss; any other failure is counted in `unread`. @param {{ unread: number }} tally */
const readOr = (/** @type {() => any} */ read, /** @type {any} */ none, tally) => {
  try {
    return read();
  } catch (error) {
    if (error?.code !== 'ENOENT') tally.unread += 1;
    return none;
  }
};

/** A file of several links counts once in `seen`. @param {fs.Stats} st @param {Set<string>} seen */
const counted = (st, seen) => {
  const id = !st.isDirectory() && st.nlink > 1 ? `${st.dev}:${st.ino}` : null;
  if (id != null && seen.has(id)) return 0;
  if (id != null) seen.add(id);
  return Number.isFinite(st.blocks) ? st.blocks * 512 : st.size;
};

/**
 * The bytes on disk under `top`, as du counts them: no link followed, a hard link once, no folder in `skip`; `unread`, the
 * folders and entries it could not read, so a total with any is a part.
 * @param {string} top @param {{ spent: () => boolean, skip?: Set<string>, seen?: Set<string> }} o
 * @returns {{ bytes: number, unread: number } | null} null once `spent` says the time is up
 */
export function sizeOf(top, { spent, skip = new Set(), seen = new Set() }) {
  const stack = [top];
  const tally = { bytes: 0, unread: 0 };
  for (let n = 1; stack.length; n += 1) {
    if (n % LOOK_EVERY === 0 && spent()) return null;
    const at = /** @type {string} */ (stack.pop());
    /** @type {fs.Stats | null} */
    const st = readOr(() => fs.lstatSync(at), null, tally);
    if (!st || (st.isDirectory() && at !== top && skip.has(at))) continue;
    if (st.isDirectory()) readOr(() => fs.readdirSync(at), [], tally).forEach((/** @type {string} */ name) => stack.push(path.join(at, name)));
    tally.bytes += counted(st, seen);
  }
  return tally;
}

/** @param {number} unread */
export const partSaid = (unread) => `in part: ${unread} folder(s) or file(s) could not be read`;

/**
 * The places beside the worktrees that grow, by size, largest first; read only, nothing deleted (#1842).
 * @param {{ name: string, paths: string[] }[]} places @param {() => boolean} spent @returns {string[]}
 */
export function inventory(places, spent) {
  const seen = new Set();
  const sized = places.map(({ name, paths }) => {
    const where = paths.join(', ');
    const sum = { bytes: 0, unread: 0 };
    for (const p of paths) {
      const b = spent() ? null : sizeOf(p, { spent, seen });
      if (b == null) return { bytes: -1, line: `elsewhere: ${name} (${where}) not measured: this run's time was spent` };
      sum.bytes += b.bytes;
      sum.unread += b.unread;
    }
    return { bytes: sum.bytes, line: `elsewhere: ${bytesSaid(sum.bytes)} ${name} (${where})${sum.unread ? `, ${partSaid(sum.unread)}` : ''}, never deleted by the reaper` };
  });
  return sized.sort((a, b) => b.bytes - a.bytes).map((s) => s.line);
}

/** @param {number} floor GB @param {number | null} free bytes */
export const underFloor = (floor, free) => floor > 0 && free != null && free < floor * GB;

/**
 * The gate's reading: null when a car may start, else the WAIT's words.
 * @param {number} floor @param {string} dir @param {(dir: string) => number | null} [free]
 * @returns {{ ok: boolean, said: string | null }}
 */
export function floorCheck(floor, dir, free = freeOf) {
  if (!floor) return { ok: true, said: null };
  const left = free(dir);
  if (left == null) return { ok: false, said: `disk: the free space of ${dir} could not be read, and RT_DISK_FLOOR_GB is ${floor} GB: run the gate again in 10 minutes` };
  if (underFloor(floor, left)) return { ok: false, said: `disk: ${bytesSaid(left)} free on the worktrees' volume, under the floor of ${floor} GB (RT_DISK_FLOOR_GB): free room, then run the gate again` };
  return { ok: true, said: `disk: ${bytesSaid(left)} free, over the floor of ${floor} GB` };
}

/** @param {string[]} argv @param {NodeJS.ProcessEnv} [env] @returns {number} */
function main(argv, env = process.env) {
  /** @type {{ gate?: boolean, dir?: string }} */
  let a;
  try {
    ({ values: a } = parseArgs({ args: argv, options: { gate: { type: 'boolean' }, dir: { type: 'string' } } }));
  } catch {
    a = {};
  }
  if (!a.gate) {
    console.error('usage: node rational-trains/train/disk.mjs --gate [--dir DIR]');
    return 64;
  }
  let floor;
  try {
    floor = Number(loadSettings({ env }).get('diskFloorGb') ?? 0);
  } catch (error) {
    console.log(String(error?.message ?? error));
    return 3;
  }
  const dir = a.dir || env.DISPATCH_CHECKOUT || primaryCheckout(productRoot()) || productRoot();
  const r = floorCheck(floor, dir);
  if (r.said) console.log(r.ok ? r.said : `WAIT: ${r.said}`);
  return r.ok ? 0 : 2;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
