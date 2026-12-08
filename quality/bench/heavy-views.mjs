// @ts-check
// node rational-trains/quality/bench/heavy-views.mjs [--file <journal>] [--views <view,…>] [--live] [--mb <n>] [--s <n>]:
// each heavy view (#1599) and every twin under it, read on a copy of the journal in a raised budget (2048 MB, 300 s):
// its time, peak RSS, rows and the plan's scans with no index. --live reads every twin by its own SQL, as before #1600.
// The journal is only read: the copy goes into a folder of its own, removed after. Exit 0 whatever the times, 2 usage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMainModule } from '../../lib/settings.mjs';
import { boundedRead, heavyViewsOf } from '../bounded-read.mjs';
import { benchCopy, benchRows } from '../journal.mjs';
import { journalFile } from '../sqlite-schema.mjs';
import { twins, viewsUnder } from '../sqlite-views.mjs';

/** @typedef {{ view: string, seconds: number, rssMb: number, rows: number, scans: string[] } | { view: string, error: string }} Measure */

const USAGE = 'usage: node rational-trains/quality/bench/heavy-views.mjs [--file <journal>] [--views <view,…>] [--live] [--mb <n>] [--s <n>]';

/** The plan's full scans of a table or a view, an automatic index's included. @param {string[]} plan */
const bareScans = (plan) => plan.filter((d) => /^SCAN /.test(d) && !/\bUSING\b.*\bINDEX\b/.test(d)).map((d) => d.slice('SCAN '.length));

/** In boundedRead's child: one view read whole through the journal's query API. @param {{ file: string, view: string }} o */
export function readView({ file, view }) {
  const started = performance.now();
  const rows = benchRows({ file, sql: `SELECT * FROM ${view}` }).length;
  const seconds = (performance.now() - started) / 1000;
  const plan = benchRows({ file, sql: `EXPLAIN QUERY PLAN SELECT * FROM ${view}` }).map((r) => String(r.detail));
  return { view, seconds, rssMb: process.resourceUsage().maxRSS / 1024, rows, scans: bareScans(plan) };
}

/** @param {string[]} heavy @returns {string[]} every twin the heavy views read, each after those it reads, then the heavy views */
export function benchViews(heavy, all = twins()) {
  return [...new Set(heavy.flatMap((v) => viewsUnder(v, all)))];
}

/** @param {Measure} m */
const line = (m) =>
  'error' in m ? `${m.view.padEnd(28)} FAIL  ${m.error}` : `${m.view.padEnd(28)} ${m.seconds.toFixed(2).padStart(8)} s ${m.rssMb.toFixed(0).padStart(6)} MB ${String(m.rows).padStart(8)} rows  ${m.scans.length} scans with no index`;

/**
 * @param {{ file: string, views: string[], live: boolean, budget: import('../bounded-read.mjs').Budget, log?: (line: string) => void }} o
 * @returns {Promise<Measure[]>}
 */
async function bench({ file, views, live, budget, log = console.log }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-heavy-views-'));
  try {
    const copy = path.join(dir, 'journal.db');
    const { built, seconds } = benchCopy(file, copy, { live });
    log(live ? 'LIVE  every twin read by its own SQL' : `BUILT ${built.length} materialised twins in ${seconds.toFixed(1)} s, the most a pull adds: ${built.join(', ')}`);
    /** @type {Measure[]} */
    const out = [];
    for (const view of views) {
      /** @type {Measure} */
      let m;
      try {
        m = await boundedRead({ module: import.meta.url, name: 'readView', args: { file: copy, view }, budget });
      } catch (error) {
        m = { view, error: /** @type {Error} */ (error).message };
      }
      out.push(m);
      log(line(m));
    }
    return out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** @param {string[]} argv @param {{ log?: (line: string) => void }} [o] @returns {Promise<number>} */
export async function main(argv, { log = console.log } = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { file: { type: 'string' }, views: { type: 'string' }, live: { type: 'boolean' }, mb: { type: 'string' }, s: { type: 'string' } } }));
  } catch {
    log(`FAIL  ${USAGE}`);
    return 2;
  }
  const [mb, s] = [Number(values.mb ?? 2048), Number(values.s ?? 300)];
  if (!(mb > 0 && s > 0)) {
    log(`FAIL  ${USAGE}`);
    return 2;
  }
  const heavy = values.views ? values.views.split(',').map((v) => v.trim()).filter(Boolean) : heavyViewsOf(twins().map((t) => t.name).join(' '));
  await bench({ file: values.file ?? journalFile(), views: benchViews(heavy), live: Boolean(values.live), budget: { ms: s * 1000, rssMb: mb, heapMb: mb }, log });
  return 0;
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
