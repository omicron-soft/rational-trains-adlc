// @ts-check
/** A person's own state of the page in the browser, one key per project on the hub's one origin (#1424). No DOM: the storage is passed in. */

export const LEGACY_KEY = 'rt-cockpit-v1';
const KIND = 'rt-factory-center-state';

/** @typedef {{ getItem(k: string): string | null, setItem(k: string, v: string): void, removeItem(k: string): void }} Storage */
/** @typedef {Record<string, any>} State */

/** A server on its own keeps the one key it always had: its origin is its own. @param {string | null} project */
export const keyOf = (project) => (project == null ? LEGACY_KEY : `${LEGACY_KEY}:${project}`);

/** @param {Storage | null} storage @param {string} key @returns {State | null} */
export function readState(storage, key) {
  try {
    const v = JSON.parse(/** @type {Storage} */ (storage).getItem(key) ?? 'null');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** True only when the storage gives back what was written. @param {Storage | null} storage @param {string} key @param {State} state */
export function writeState(storage, key, state) {
  try {
    const text = JSON.stringify(state);
    /** @type {Storage} */ (storage).setItem(key, text);
    return /** @type {Storage} */ (storage).getItem(key) === text;
  } catch {
    return false;
  }
}

const idOf = (/** @type {any} */ x) => (x && typeof x === 'object' ? (x.id ?? JSON.stringify(x)) : x);
const plain = (/** @type {unknown} */ v) => v != null && typeof v === 'object' && !Array.isArray(v);

/** The destination's own state wins where both hold one: lists are joined (notes by id), maps joined key by key. @param {State} own @param {State} other @returns {State} */
function merged(own, other) {
  /** @type {State} */
  const out = { ...other };
  for (const [k, v] of Object.entries(own)) {
    const o = other[k];
    if (Array.isArray(v) && Array.isArray(o)) out[k] = [...v, ...o.filter((x) => !v.some((y) => idOf(y) === idOf(x)))];
    else if (plain(v) && plain(o)) out[k] = { ...o, ...v };
    else out[k] = v ?? o;
  }
  return out;
}

/** @param {Storage | null} storage @param {string} key @param {State} incoming */
function into(storage, key, incoming) {
  const s = /** @type {Storage} */ (storage);
  let before = null;
  try {
    before = s.getItem(key);
  } catch {
    return false;
  }
  const had = readState(storage, key);
  if (writeState(storage, key, had ? merged(had, incoming) : incoming)) return true;
  try {
    if (before == null) s.removeItem(key);
    else s.setItem(key, before);
  } catch {
    return false;
  }
  return false;
}

/**
 * The single-project page's state moves into `project` only once its source is known: the hub saw that project's
 * server on this address, or the person claimed it here. Opening a project first proves nothing; the original stays
 * until the destination holds it.
 * @param {Storage | null} storage @param {string} project @param {{ owner: string | null, claimed?: boolean }} o
 * @returns {{ moved: boolean, why: string }}
 */
export function moveLegacy(storage, project, { owner, claimed = false }) {
  const legacy = readState(storage, LEGACY_KEY);
  if (!legacy) return { moved: false, why: 'no state from before the hub' };
  if (!claimed && owner !== project) return { moved: false, why: owner ? `it is ${owner}'s` : 'whose it is is not known' };
  if (!into(storage, keyOf(project), legacy)) return { moved: false, why: 'this browser did not keep the write: the original stays' };
  try {
    /** @type {Storage} */ (storage).removeItem(LEGACY_KEY);
  } catch {
    return { moved: true, why: 'moved; the original could not be removed' };
  }
  return { moved: true, why: 'moved' };
}

/** The page's own `state` when given (#1496): a browser that refused the last write still exports what it shows. @param {Storage | null} storage @param {string | null} project @param {{ repo: string | null, origin: string, at: string, state?: State }} from */
export function exportState(storage, project, { repo, origin, at, state }) {
  return JSON.stringify({ kind: KIND, version: 1, from: { project, repo, origin }, at, state: state ?? readState(storage, keyOf(project)) ?? {} }, null, 1);
}

const str = (/** @type {unknown} */ v) => v == null || typeof v === 'string';
/** A note, or a seen or gone item as `diffItems` makes it: its train is drawn into the page. @param {any} g */
const item = (g) => plain(g) && typeof g.id === 'string' && str(g.text) && str(g.at) && (g.train == null || Number.isInteger(g.train) || (typeof g.train === 'string' && /^\d+$/.test(g.train)));
const list = (/** @type {(x: any) => boolean} */ each) => (/** @type {unknown} */ v) => Array.isArray(v) && v.every(each);
const ids = list((x) => typeof x === 'string');
const items = list(item);
/** A train's mark as the page sets it on a state change: the card draws each field. @param {any} m */
const mark = (m) => plain(m) && typeof m.from === 'string' && typeof m.to === 'string' && typeof m.at === 'string' && typeof m.seen === 'boolean';
const marks = (/** @type {unknown} */ v) => plain(v) && Object.values(/** @type {object} */ (v)).every(mark);
/** Only the well-formed marks, so one bad entry never breaks the page. @param {unknown} v @returns {Record<string, any>} */
export const keptMoved = (v) => (plain(v) ? Object.fromEntries(Object.entries(/** @type {object} */ (v)).filter(([, m]) => mark(m))) : {});
/** What the page reads each key as (#1489): an import holding any other shape for one is refused, never drawn. @type {Record<string, (v: unknown) => boolean>} */
const SHAPE = {
  ...Object.fromEntries(['qOpen', 'lane', 'doneMine', 'open', 'pulled', 'expanded', 'todoFolded', 'todoOpen'].map((k) => [k, plain])),
  ...Object.fromEntries(['seenAt', 'theme', 'laneTab', 'todoFilter', 'noticeSeen'].map((k) => [k, str])),
  moved: marks,
  order: ids,
  fresh: ids,
  notes: items,
  gone: items,
  seen: (v) => v === null || items(v),
};

/** Into the project this page shows, whatever origin the file came from. @param {Storage | null} storage @param {string | null} project @param {string} text @returns {{ ok: boolean, why: string }} */
export function importState(storage, project, text) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    return { ok: false, why: 'the file is not JSON' };
  }
  if (file?.kind !== KIND || !file.state || typeof file.state !== 'object' || Array.isArray(file.state)) return { ok: false, why: 'the file is not a Factory Center export' };
  const [bad] = Object.entries(SHAPE).find(([k, kept]) => k in file.state && !kept(file.state[k])) ?? [];
  if (bad) return { ok: false, why: `its "${bad}" is not what the page keeps there: nothing changed` };
  if (!into(storage, keyOf(project), file.state)) return { ok: false, why: 'this browser did not keep the write: nothing changed' };
  return { ok: true, why: `from ${file.from?.repo ?? file.from?.project ?? 'a project'} on ${file.from?.origin ?? 'another address'}` };
}

/**
 * The page's `store` becomes what the browser keeps for `key` over `base`, in place: at startup, and when another tab
 * wrote it, so this tab's next save never puts back what that tab moved or added (#1496).
 * @param {State} store @param {Storage | null} storage @param {string} key @param {State} base @returns {State}
 */
export function adopt(store, storage, key, base) {
  const now = { ...base, ...(readState(storage, key) ?? {}) };
  for (const k of Object.keys(store)) if (!(k in now)) delete store[k];
  return Object.assign(store, now, { moved: keptMoved(now.moved) });
}

/** A `storage` event another tab caused that this page must take in before it saves: its key, the old key's move, a clear. @param {{ key: string | null, newValue: string | null }} e @param {string} key */
export const touches = (e, key) => e.key == null || e.key === key || (e.key === LEGACY_KEY && e.newValue == null);
