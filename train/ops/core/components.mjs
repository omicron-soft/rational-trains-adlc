// @ts-check
/** #1865: what each component of an installation runs against the copy on main, judged once for the page's header, tw and the pane. No DOM, no node. */

/**
 * @typedef {{ name: string, label: string, version: string | null, applies: boolean, why?: string | null, differs?: boolean }} Reading
 *   applies false: this installation has no such component; differs: no version read, yet not the copy's
 * @typedef {Reading & { state: 'ok' | 'behind' | 'unreadable' | 'n/a' }} Component
 * @typedef {{ version: string | null, code: string | null }} Code
 */

/** This page's server waits this long behind its copy for the hub's own restart, a minute apart (#1862), before the strip. */
export const STAYS_MS = 90_000;
export const SERVER_LABEL = "this project's Factory Center";
const HUB_LABEL = 'the hub';

/** A hub's /hub.json, or null where none answers. @param {any} hub @returns {Reading} */
export const hubReading = (hub) =>
  hub ? { name: 'hub', label: HUB_LABEL, version: typeof hub.version === 'string' ? hub.version : null, applies: true, why: 'version' in hub ? null : 'a hub older than its report of it' } : { name: 'hub', label: HUB_LABEL, version: null, applies: false, why: 'no hub answers' };

/** What the page reads now of its own server (/code.json) and of the hub (/hub.json), over the snapshot's. @param {any} served @param {any} hub @param {boolean} underHub */
export function liveReadings(served, hub, underHub) {
  /** @type {Reading[]} */
  const out = served ? [{ name: 'server', label: SERVER_LABEL, version: typeof served.version === 'string' ? served.version : null, applies: true }] : [];
  return hub || !underHub ? [...out, hub ? hubReading(hub) : { ...hubReading(null), why: 'this page is served by its own server' }] : out;
}

/** @param {Reading} r @param {string | null} reference @returns {Component['state']} */
function stateOf(r, reference) {
  if (!r.applies) return 'n/a';
  if (reference == null) return 'unreadable';
  if (r.version == null) return r.differs ? 'behind' : 'unreadable';
  return r.version === reference ? 'ok' : 'behind';
}

/** A live reading takes the place of the snapshot's of its name. @param {Reading[]} readings @param {Reading[]} live */
export function withLive(readings, live) {
  const named = new Map(live.map((r) => [r.name, r]));
  return [...readings.map((r) => named.get(r.name) ?? r), ...live.filter((r) => !readings.some((x) => x.name === r.name))];
}

const MARK = Object.freeze({ ok: '✓', behind: '⚠', unreadable: '⚠', 'n/a': '–' });

/** @param {Component} c */
function lineOf(c) {
  const why = c.why ? ` (${c.why})` : '';
  const said = c.state === 'n/a' ? `not applicable${why}` : (c.version ?? (c.state === 'behind' ? c.why : `not read${why}`));
  return `${MARK[c.state]} ${c.label}: ${said}`;
}

/**
 * The one judgement: the copy on main is the reference; an unread component is ⚠, never ✓; one not applicable is not counted.
 * @param {Reading[]} readings
 */
export function components(readings) {
  const reference = readings.find((r) => r.name === 'copy')?.version ?? null;
  const list = readings.map((r) => /** @type {Component} */ ({ ...r, state: stateOf(r, reference) }));
  const behind = list.filter((c) => c.state === 'behind' || c.state === 'unreadable').length;
  const mark = reference == null ? '⚠ the copy on main not read' : behind ? `⚠ ${behind} behind` : `✓ all on ${reference}`;
  return { reference, list, behind, mark, lines: list.map(lineOf) };
}

/** @param {Code} c */
const shortOf = (c) => `${c.version ?? 'no version'}${c.code ? ` (${c.code.slice(0, 8)})` : ''}`;

/** What this page's server runs beside its copy on disk, or null when they match or either is unread. @param {(Code & { copy?: Code }) | null} served */
export function serverGap(served) {
  const copy = served?.copy;
  if (!served || !copy || copy.code == null || served.code == null) return null;
  if (served.version === copy.version && served.code === copy.code) return null;
  const same = served.version === copy.version;
  return { running: same ? shortOf(served) : (served.version ?? 'no version'), copy: same ? shortOf(copy) : (copy.version ?? 'no version'), version: copy.version ?? 'its copy' };
}

/**
 * The one strip due, never one this browser has shown before (`seen`): this page's server still behind its copy past STAYS_MS,
 * with the restart where a hub serves the page; else a session's status MCP behind, with what helps and no button.
 * @param {{ gap: ReturnType<typeof serverGap>, since: number | null, now: number, hub: boolean, list: Component[], reference: string | null, seen: (key: string) => boolean }} o
 * @returns {{ key: string, text: string, button: string | null } | null}
 */
export function stripOf({ gap, since, now, hub, list, reference, seen }) {
  if (gap && since != null && now - since >= STAYS_MS) {
    const key = `server:${gap.running}>${gap.copy}`;
    if (!seen(key)) return { key, text: `This page's server runs ${gap.running}, its copy is ${gap.copy}${hub ? '.' : ': restart it where it runs.'}`, button: hub ? `Restart on ${gap.version}` : null };
  }
  for (const c of list.filter((x) => x.name === 'mcp' && x.state === 'behind')) {
    const key = `mcp:${c.version}>${reference}`;
    if (!seen(key)) return { key, text: `${c.label[0].toUpperCase()}${c.label.slice(1)} runs ${c.version}, the copy is ${reference}: open a new session here, or Rewind.`, button: null };
  }
  return null;
}
