import { PANE, linksView, readLinks, unreadOf, wayOf } from './train-pane.mjs';
import { factoryOf, nodeJson } from './ui-kit.mjs';

const EVERY_MS = 60_000;
/** trains-line.mjs's SAME.SNAPSHOT_STALE_MIN: a session back after a longer gap takes the reading as its new start, silently. */
const GAP_MS = 45 * 60_000;
const TOAST_MS = 8_000;
const CARD = 'start-';
const SAID = ' · notifications: the train panel';
const TEXT_LIMIT = 300;
/** #1652 C1: the store has no compare-and-set, so a session claims each new milestone, waits, and says only those it still holds. */
const CLAIM_MS = 2_000;
const VERSION = 'version:';
/** #1653: a release is the account's, not a folder's: the versions said, under one key of the plugin's store. */
const RELEASES = 'events:releases';
const RELEASES_KEPT = 20;

/** @typedef {{ id: string, train: number, severity: string, text: string }} Milestone */
/** @typedef {{ train: number, title: string, version: string | null, state: string, cars: number, merged: number[], released: boolean, manual: number, gate: { car: number | null, at: string | null } | null, lanes: { lane: string, car: number | null }[] }} TrainFacts */
/** @typedef {{ deployment: string, checkout: string | null, at: string | null, lets: string[], trains: TrainFacts[], waits: { train: number, kind: string, what: string }[] }} Facts */
/** @typedef {{ cwd: string | null, facts: Facts | null, reading: boolean, hub: import('./ui-kit.mjs').Hub, cards: Map<number, import('./train-pane.mjs').LinksView> }} EventsView */

/** @param {import('./ui-kit.mjs').Hub} hub shared with the band and the pane @returns {EventsView} */
export const eventsView = (hub) => ({ cwd: null, facts: null, reading: false, hub, cards: new Map() });

/** #1652 S1: each card keeps its own train's ways, read again when drawn after a reload. @param {EventsView} view @param {number} n */
function cardLinks(view, n) {
  if (!view.cards.has(n)) view.cards.set(n, linksView());
  return /** @type {import('./train-pane.mjs').LinksView} */ (view.cards.get(n));
}

/** @param {number} n @param {string} one @param {string} many */
const counted = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** @param {TrainFacts} t @returns {Milestone[]} */
function trainMilestones(t) {
  const at = (/** @type {string} */ id, /** @type {string} */ severity, /** @type {string} */ text) => ({ id: `${id}:${t.train}`, train: t.train, severity, text });
  return [
    ...t.merged.map((car) => ({ ...at('merged', 'info', `${t.title}: car #${car} merged into the train`), id: `merged:${t.train}:${car}` })),
    ...(t.released ? [at('released', 'info', `${t.title}: v${t.version} released to main`)] : []),
    ...(t.state === 'arrived' ? [at('arrived', t.manual ? 'action' : 'info', t.manual ? `${t.title} arrived: ${counted(t.manual, 'manual step is', 'manual steps are')} yours` : `${t.title} arrived`)] : []),
    ...(t.gate ? [{ ...at('gate', 'action', `${t.title}: the gate failed${t.gate.car ? ` at car #${t.gate.car}` : ''}`), id: `gate:${t.train}:${t.gate.car}:${t.gate.at}` }] : []),
    ...(t.state === 'running' ? [at('started', 'card', '')] : []),
  ];
}

/** Every milestone the reading holds now, each keyed so the same reading read again says nothing. @param {Facts} facts @returns {Milestone[]} */
export function milestonesOf(facts) {
  const title = new Map(facts.trains.map((t) => [t.train, t.title]));
  const waits = facts.waits.map((w) => ({ id: `wait:${w.train}:${w.kind}:${w.what}`, train: w.train, severity: 'action', text: `${title.get(w.train) ?? `#${w.train}`} waits for you: ${w.what}` }));
  return [...facts.trains.flatMap(trainMilestones), ...waits];
}

/**
 * #1653: a newer release of the plugin, said once per version unless notifications are off (`action`, as LETS_THROUGH
 * lets it through at `important`); a marketplace the product pins is the copy offer's to push (train/copy-offer.mjs).
 * @param {any} r train/watch/release-check.mjs's reading @returns {Milestone[]}
 */
export const releaseMilestones = (r) => (r?.state === 'newer' && !r.pinned ? [{ id: `${VERSION}${r.latest}`, train: 0, severity: 'action', text: `Rational Trains ${r.latest} is available · you run ${r.running}: ${r.outside ? 'outside its supported range, reinstall keeping the journal (the pane says how)' : 'trains keep running, update between trains'}` }] : []);

/** The release's milestone the account has not said yet, recorded as said before it is said. @param {any} $ @param {any} release */
async function freshReleases($, release) {
  const ms = releaseMilestones(release);
  if (!ms.length) return [];
  const kept = /** @type {any} */ (await $.store.get(RELEASES));
  /** @type {string[]} */
  const said = Array.isArray(kept?.ids) ? kept.ids : [];
  const fresh = ms.filter((m) => !said.includes(m.id));
  if (fresh.length) await $.store.set(RELEASES, { ids: [...said, ...fresh.map((m) => m.id)].slice(-RELEASES_KEPT) });
  return fresh;
}

/** @param {string} s */
const cut = (s) => (s.length <= TEXT_LIMIT ? s : `${s.slice(0, TEXT_LIMIT - 1)}…`);

/** @param {any} f @returns {f is Facts} */
const factsOk = (f) => Boolean(f) && typeof f === 'object' && Array.isArray(f.trains) && Array.isArray(f.waits) && Array.isArray(f.lets);

/** @param {any} $ @param {EventsView} view @param {Milestone} m @param {Facts} facts */
async function say($, view, m, facts) {
  if (m.severity !== 'card') {
    if (facts.lets.includes(m.severity)) $.ui.toast(cut(`${m.text}${SAID}`), { timeoutMs: TOAST_MS });
    return;
  }
  if (view.hub.key == null) Object.assign(view.hub, { key: facts.deployment, checkout: facts.checkout });
  await $.ui.place({ id: `${CARD}${m.train}` });
}

/**
 * #1652: the change between this folder's last reading and this one, each milestone once: the reading is kept in
 * `$.store` before anything is said, so another read, a reload or a second session in the folder says nothing again.
 * @param {any} $ @param {EventsView} view
 */
export async function readEvents($, view) {
  if (!view.cwd || view.reading) return;
  view.reading = true;
  try {
    const [facts, release] = await Promise.all([
      nodeJson($, [`${$.plugin.root}/train/watch/trains-line.mjs`, '--events', view.cwd], 10_000),
      nodeJson($, [`${$.plugin.root}/train/watch/release-check.mjs`, '--json'], 20_000),
    ]);
    if (!factsOk(facts)) return;
    view.facts = facts;
    $.ui.invalidate('ui.render');
    const key = `events:${view.cwd}`;
    const now = await $.clock.now();
    const kept = /** @type {any} */ (await $.store.get(key));
    const all = milestonesOf(facts);
    await $.store.set(key, { ids: all.map((m) => m.id), at: now });
    const seen = new Set(Array.isArray(kept?.ids) && now - kept.at <= GAP_MS ? kept.ids : all.map((m) => m.id));
    const fresh = [...all.filter((m) => !seen.has(m.id)), ...(await freshReleases($, release))];
    if (!fresh.length) return;
    const by = crypto.randomUUID();
    const claim = (/** @type {Milestone} */ m) => (m.id.startsWith(VERSION) ? `said:${m.id}` : `said:${view.cwd}:${m.id}`);
    await Promise.all(fresh.map((m) => $.store.set(claim(m), by)));
    await $.clock.sleep(CLAIM_MS);
    for (const m of fresh) {
      if ((await $.store.get(claim(m))) !== by) continue;
      await say($, view, m, facts);
      await $.store.delete(claim(m));
    }
  } finally {
    view.reading = false;
  }
}

/** @param {TrainFacts} t */
const headOf = (t) => [`${t.title}${t.version ? ` v${t.version}` : ''} started`, counted(t.cars, 'car', 'cars'), counted(t.lanes.length, 'lane', 'lanes')].join(' · ');

/** The spike's card, which the owner approved: the train and its lanes, then every way to watch it. @param {any} $ @param {any} E @param {EventsView} view @param {number} n */
export function startCard($, E, view, n) {
  const t = view.facts?.trains.find((x) => x.train === n);
  const own = cardLinks(view, n);
  const links = own.train === n ? own.data : null;
  const unread = unreadOf(own);
  const lanes = (t?.lanes ?? []).map((l) => E.Text({ size: 'footnote', dimColor: true, children: `lane ${l.lane}: ${l.car == null ? 'free' : `car #${l.car}`}` }));
  const details = E.Button({ key: 'details', label: 'Details', onPress: () => void $.ui.open({ id: PANE, title: 'Train' }) });
  const ways = [details, factoryOf($, E, view.hub), wayOf(E, links?.issue, `Train #${n} ↗`, unread), wayOf(E, links?.guard, 'Train Guard ↗', unread)];
  const attach = links?.attach ?? `the attach command: ${links?.attach_why ?? unread}`;
  return E.Box({ key: 'start', flexDirection: 'column', borderStyle: 'round', borderColor: 'success', paddingX: 1, gap: 'xs', children: [
    E.Text({ weight: 'semibold', children: t ? headOf(t) : `#${n} started` }),
    ...lanes,
    E.Box({ key: 'ways', flexDirection: 'row', gap: 'sm', flexWrap: 'wrap', alignItems: 'center', children: ways }),
    E.Text({ size: 'footnote', mono: true, dimColor: true, children: `tw   ·   ${attach}` }),
  ] });
}

/** Only in sessions of the product: a folder outside it reads no facts, so it says and places nothing. @param {(event: string, ...hook: any[]) => unknown} on @param {EventsView} view */
export function registerEvents(on, view) {
  on('ui.render', { component: 'Placed' }, (/** @type {any} */ $, /** @type {any} */ e, /** @type {(e: any) => Promise<unknown>} */ next) => {
    const n = Number(String(e.props?.id ?? '').slice(CARD.length));
    if (e.props?.plugin !== $.plugin.name || !String(e.props?.id).startsWith(CARD) || !Number.isInteger(n)) return next(e);
    void $.clock.now().then((/** @type {number} */ now) => readLinks($, { links: cardLinks(view, n), hub: view.hub }, n, now)).catch(() => undefined);
    return startCard($, $.ui.resolve(e), view, n);
  });
}

/** @param {any} $ @param {EventsView} view @param {string | null} cwd */
export function watchEvents($, view, cwd) {
  view.cwd = cwd;
  void readEvents($, view).catch(() => undefined);
  $.clock.every(EVERY_MS, () => void readEvents($, view).catch(() => undefined));
}
