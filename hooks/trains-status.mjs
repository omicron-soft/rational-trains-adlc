import { paneCommand, paneView, registerPane, reopenPane } from './train-pane.mjs';
import { hint } from './rt-setup-hint.mjs';
import { bandView, readBand, registerBand } from './train-band.mjs';
import { eventsView, registerEvents, watchEvents } from './train-events.mjs';
import { hubView } from './ui-kit.mjs';

export const EVERY_MS = 60_000;
export const TICK_MS = 1_000;
export const TURN_TICKS = 5;

/** @typedef {{ line: string, blink: string | null, holds: boolean }} Row */

/** The minute's one process: a row per deployment, the folder's product alone with the others' waits counted (#2012). @param {any} $ @param {string | null} cwd @returns {Promise<Row[]>} */
async function reader($, cwd) {
  const run = await $.process.run(['node', `${$.plugin.root}/train/watch/trains-line.mjs`, '--json', ...(cwd ? ['--folder', cwd] : [])], { timeoutMs: 10_000 });
  const rows = run.exitCode === 0 ? JSON.parse(run.stdout) : [];
  return Array.isArray(rows) ? rows.filter((r) => typeof r?.line === 'string') : [];
}

/** A deployment that waits for the person holds the line; the rest turn every TURN_TICKS, a riding cell blinking each tick. @param {Row[]} rows @param {number} tick */
export function shownAt(rows, tick) {
  const pool = rows.some((r) => r.holds) ? rows.filter((r) => r.holds) : rows;
  if (!pool.length) return undefined;
  const row = /** @type {Row} */ (pool[Math.floor(tick / TURN_TICKS) % pool.length]);
  return tick % 2 && row.blink ? row.blink : row.line;
}

/** @param {any} $ @param {{ rows: Row[], tick: number, shown: string | null | undefined }} view */
function draw($, view) {
  const text = shownAt(view.rows, view.tick);
  if (text === view.shown) return;
  view.shown = text;
  $.ui.status(text);
}

/** @param {any} $ @param {{ rows: Row[], tick: number, shown: string | null | undefined, cwd: string | null }} view */
async function read($, view) {
  try {
    view.rows = await reader($, view.cwd);
  } catch {
    view.rows = [];
  }
  draw($, view);
}

/** @param {any} $ @param {{ rows: Row[], tick: number, shown: string | null | undefined }} view */
function turn($, view) {
  view.tick += 1;
  draw($, view);
}

/** @param {(event: string, ...hook: any[]) => unknown} on */
export const register = (on) => {
  const hub = hubView();
  const pane = paneView();
  registerPane(on, hub, pane);
  const band = bandView(hub);
  registerBand(on, band);
  const events = eventsView(hub);
  registerEvents(on, events);
  on('session.start', async (/** @type {any} */ $, /** @type {any} */ e, /** @type {(e: any) => Promise<unknown>} */ next) => {
    const started = await next(e);
    band.cwd = typeof e.cwd === 'string' ? e.cwd : null;
    const view = { rows: /** @type {Row[]} */ ([]), tick: 0, shown: /** @type {string | null | undefined} */ (null), cwd: band.cwd };
    pane.headless = !e.isInteractive;
    // #1650: the line and the band from the snapshot on disk first, then the remembered pane, which reads the MCP.
    void Promise.all([read($, view), readBand($, band).catch(() => undefined)]).then(() => reopenPane($, pane, e)).catch(() => undefined);
    if (e.isInteractive) watchEvents($, events, band.cwd);
    void hint($, e).catch(() => undefined);
    void paneCommand($).catch(() => undefined);
    $.clock.every(EVERY_MS, () => {
      void read($, view);
      void readBand($, band).catch(() => undefined);
    });
    $.clock.every(TICK_MS, () => turn($, view));
    return started;
  });
};
