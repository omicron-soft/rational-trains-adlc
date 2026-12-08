// @ts-check
// The status MCP's depot tool (#1113): the train-depot skill's list, from the snapshot alone; it closes nothing and writes nothing.
import { byVersion } from '../holds.mjs';

/** @typedef {Record<string, any>} Row */

const OWED = ['open', 'unread'];
const ON_THE_WAY = ['draft', 'ready', 'running'];
const NO_TAIL = Object.freeze({ state: 'unread', read_at: null, open: [], done: [], unread: [] });

/** @param {Row} t */
const inDepot = (t) => t.state === 'arrived' || (t.state === 'closed' && OWED.includes(t.manual?.state ?? 'unread'));

/**
 * The skill's order: the oldest train first, by version. A snapshot from before #1113 carries no holds: said, never empty.
 * @param {Row} status the snapshot's @param {number | null} only
 */
export function depotOf(status, only = null) {
  const dispatch = /** @type {Row[] | null} */ (status.dispatch ?? null);
  const trains = status.trains.filter((/** @type {Row} */ t) => inDepot(t) && (only == null || t.train === only)).sort(byVersion);
  return {
    trains: trains.map((/** @type {Row} */ t) => ({
      train: t.train,
      state: t.state,
      version: t.version,
      short_name: t.short_name,
      kind: t.kind,
      depot: t.manual?.state ?? 'unread',
      manual: t.manual ?? NO_TAIL,
      closeout: t.closeout ? { ...t.closeout, open: t.ride?.closeout_open ?? null } : null,
      holds_next: dispatch ? dispatch.filter((d) => d.previous === t.train) : null,
    })),
    on_the_way: only == null ? status.trains.filter((/** @type {Row} */ t) => ON_THE_WAY.includes(t.state)).map((/** @type {Row} */ t) => ({ train: t.train, state: t.state, version: t.version, short_name: t.short_name, waiting: status.waiting.filter((/** @type {Row} */ w) => w.train === t.train) })) : [],
    dispatch,
    ledger: status.ledger ?? null,
    ...(dispatch && status.ledger ? {} : { why: 'the snapshot carries no dispatch holds or ledger reading yet: a newer snapshot writes them' }),
  };
}
