// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eventsOf } from '../../train/watch/trains-line.mjs';
import { LETS_THROUGH } from '../../train/watch/ui-settings.mjs';
import { eventsView, milestonesOf, readEvents, registerEvents, releaseMilestones } from '../../hooks/train-events.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';

const AT = '2026-11-27T12:00:00.000Z';
const car = (n, state) => ({ car: n, state });
const train = (o = {}) => ({ train: 16, state: 'running', kind: 'standard', version: '0.1.3', short_name: 'Analysers On', cars: [car(14, 'merged'), car(15, 'working'), car(17, 'planned')], lanes: [{ lane: '1', car: 15 }, { lane: '2', car: null }], gate: { verdict: 'GO' }, manual: null, ride: { release: { main: '0.1.2.0' } }, ...o });
const snap = (trains, waiting = []) => ({ at: AT, status: { deployment: { repo: 'acme/shop', system_name: 'Shop' }, trains, waiting } });

/** What trains-line.mjs --events prints for this reading, under this level. */
const factsOf = (trains, waiting = [], level = 'all') => ({ deployment: 'shop', checkout: '/work/shop', at: AT, lets: [...LETS_THROUGH[level]], trains: trains.map((t) => ({ train: t.train, title: `🚅 #${t.train} ${t.short_name}`, version: t.version, state: t.state, cars: t.cars.length, merged: t.cars.filter((c) => c.state === 'merged').map((c) => c.car), released: t.ride?.release?.main?.startsWith(`${t.version}.`) ?? false, manual: t.manual?.open?.length ?? 0, gate: t.gate?.verdict === 'STOP' ? { car: t.gate.car, at: t.gate.at } : null, lanes: t.lanes })), waits: waiting.map((w) => ({ train: w.train, kind: w.kind, what: w.what })) });

const linksFor = (n) => ({ deployment: 'shop', checkout: '/work/shop', issue: { url: `https://github.com/acme/shop/issues/${n}`, why: null }, guard: { url: 'https://github.com/orgs/acme/projects/7', why: null }, attach: `tmux -L rt-trains-shop attach -t train-${n}`, attach_why: null });
const E = new Proxy({}, { get: (_, type) => (props) => ({ type, ...props }) });
const flat = (node) => [node, ...(Array.isArray(node.children) ? node.children.flatMap(flat) : [])];
const LINKS = { deployment: 'shop', checkout: '/work/shop', issue: { url: 'https://github.com/acme/shop/issues/16', why: null }, guard: { url: 'https://github.com/orgs/acme/projects/7', why: null }, attach: 'tmux -L rt-trains-shop attach -t train-16', attach_why: null };

/** A fake `$`: a store kept in memory (shared when given), each toast and placed row recorded, the events command answering the reading of the moment. */
function fake(reading, store = new Map()) {
  const toasts = [];
  const placed = [];
  const asked = [];
  let now = Date.parse(AT);
  const $ = {
    plugin: { root: '/plugin', name: 'rational-trains' },
    clock: { now: async () => now, sleep: async (ms) => void (now += ms) },
    store: { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, structuredClone(v)), delete: async (k) => void store.delete(k) },
    ui: { toast: (text) => toasts.push(text), place: async (a) => (placed.push(a.id), { isPlaced: true, requestId: a.id }), invalidate: () => undefined, open: async () => ({ isPlaced: true }), resolve: () => E },
    process: { run: async (argv) => (asked.push(argv.at(-1)), { exitCode: 0, stdout: `${JSON.stringify(argv.includes('--events') ? reading.facts : argv.some((a) => a.endsWith('release-check.mjs')) ? (reading.release ?? null) : linksFor(Number(argv.at(-1))))}\n` }) },
  };
  const view = eventsView(hubView());
  view.cwd = '/work/shop';
  return { $, view, toasts, placed, store, asked, later: (ms) => (now += ms) };
}

/** Draws the placed card through the module's own Placed hook, then again once its ways are read. */
async function drawn($, view, n) {
  let hook;
  registerEvents((event, matcher, h) => (hook = h), view);
  const e = { props: { id: `start-${n}`, plugin: 'rational-trains' } };
  hook($, e, async () => null);
  await new Promise((r) => setImmediate(r));
  return flat(hook($, e, async () => null));
}

// protects: the producer reads the product's own trains, their merged cars, the release on main, the gate's STOP, the manual steps and what waits for a person, with the level's severities
test('#1652 trains-line.mjs --events reads the milestones from the product\'s snapshot', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'train-events-'));
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_SYSTEM_NAME=Shop\n');
    const keyed = [{ key: 'other', snap: { ...snap([train({ train: 3 })]), status: { deployment: { system_name: 'Other' }, trains: [] } } }, { key: 'shop', snap: snap([train({ gate: { verdict: 'STOP', car: 15, at: AT }, ride: { release: { main: '0.1.3.0' } } }), train({ train: 9, state: 'closed' })], [{ train: 16, kind: 'refused', what: 'car #15 refused' }, { train: 16, kind: 'gate', what: 'the gate waits' }, { train: 3, kind: 'go', what: 'not ours' }]) }];
    const facts = eventsOf(dir, keyed, LETS_THROUGH.important);
    assert.deepEqual({ ...facts, checkout: null }, { deployment: 'shop', checkout: null, at: AT, lets: ['action'], waits: [{ train: 16, kind: 'refused', what: 'car #15 refused' }], trains: [{ train: 16, title: '🚅 #16 Analysers On', version: '0.1.3', state: 'running', cars: 3, merged: [14], released: true, manual: 0, gate: { car: 15, at: AT }, lanes: [{ lane: '1', car: 15 }, { lane: '2', car: null }] }] });
    assert.equal(eventsOf(os.tmpdir(), keyed, LETS_THROUGH.all), null, 'outside a product: nothing');
    assert.equal(eventsOf(dir, [{ key: 'shop', snap: { at: AT, status: { deployment: { system_name: 'Shop' } } } }], LETS_THROUGH.all), null, 'a status with no trains is no reading');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: each transition between two readings gives its one toast with its words, and the same reading read again gives none
test('#1652 each milestone toasts once, and a second read of the same snapshot says nothing', async () => {
  const reading = { facts: factsOf([train()]) };
  const { $, view, toasts, placed } = fake(reading);
  await readEvents($, view);
  assert.deepEqual([toasts, placed], [[], []], 'the first reading is the start, said by nobody');
  const arrived = train({ state: 'arrived', cars: [car(14, 'merged'), car(15, 'merged'), car(17, 'merged')], manual: { open: [{}, {}, {}] }, ride: { release: { main: '0.1.3.0' } } });
  const steps = [
    [train({ cars: [car(14, 'merged'), car(15, 'merged'), car(17, 'planned')] }), [], ['🚅 #16 Analysers On: car #15 merged into the train · notifications: the train panel']],
    [train({ gate: { verdict: 'STOP', car: 17, at: AT } }), [], ['🚅 #16 Analysers On: the gate failed at car #17 · notifications: the train panel']],
    [train(), [{ train: 16, kind: 'refused', what: 'car #17 refused: a migration' }], ['🚅 #16 Analysers On waits for you: car #17 refused: a migration · notifications: the train panel']],
    [arrived, [], ['🚅 #16 Analysers On: car #15 merged into the train · notifications: the train panel', '🚅 #16 Analysers On: car #17 merged into the train · notifications: the train panel', '🚅 #16 Analysers On: v0.1.3 released to main · notifications: the train panel', '🚅 #16 Analysers On arrived: 3 manual steps are yours · notifications: the train panel']],
  ];
  for (const [t, waits, said] of steps) {
    toasts.length = 0;
    reading.facts = factsOf([t], waits);
    await readEvents($, view);
    assert.deepEqual(toasts, said);
    await readEvents($, view);
    assert.deepEqual(toasts, said, 'read again: nothing more');
  }
  assert.deepEqual(placed, [], 'a train already riding at the start places no start card');
});

// protects: the level is #1651's rule: important lets only what needs a person through, off lets nothing, and a toast held is still remembered as said
test('#1652 the notifications level holds the toasts: off gives none, important only what waits for a person', async () => {
  for (const [level, said] of [['off', 0], ['important', 1], ['all', 2]]) {
    const reading = { facts: factsOf([train()], [], level) };
    const { $, view, toasts } = fake(reading);
    await readEvents($, view);
    reading.facts = factsOf([train({ cars: [car(14, 'merged'), car(15, 'merged')], gate: { verdict: 'STOP', car: 17, at: AT } })], [], level);
    await readEvents($, view);
    assert.equal(toasts.length, said, level);
    await readEvents($, view);
    assert.equal(toasts.length, said, `${level}, read again`);
  }
});

// protects: the reading is kept in $.store, so a reloaded module or a second session of the folder says nothing again; after a long gap the reading is a new start
test('#1652 the store keeps what was said across a reload, and a long gap starts again silently', async () => {
  const reading = { facts: factsOf([train()]) };
  const first = fake(reading);
  await readEvents(first.$, first.view);
  reading.facts = factsOf([train({ cars: [car(14, 'merged'), car(15, 'merged')] })]);
  await readEvents(first.$, first.view);
  const reloaded = eventsView(hubView());
  reloaded.cwd = '/work/shop';
  await readEvents(first.$, reloaded);
  assert.equal(first.toasts.length, 1);
  reading.facts = factsOf([train({ cars: [car(14, 'merged'), car(15, 'merged'), car(17, 'merged')] })]);
  first.later(46 * 60_000);
  await readEvents(first.$, first.view);
  assert.equal(first.toasts.length, 1, 'a session back after 46 minutes takes the reading as its start');
  reading.facts = [];
  await readEvents(first.$, first.view);
  assert.deepEqual(first.store.get('events:/work/shop').ids.filter((id) => id.startsWith('merged')), ['merged:16:14', 'merged:16:15', 'merged:16:17'], 'an unread reading keeps the last');
});

// protects: a train that starts places one start card, never again on the next read; its card holds the train, its lanes and every way to watch it
test('#1652 a train that starts places the start card once, with every link', async () => {
  const reading = { facts: factsOf([train({ state: 'ready' })]) };
  const { $, view, placed } = fake(reading);
  await readEvents($, view);
  reading.facts = factsOf([train()]);
  await readEvents($, view);
  await readEvents($, view);
  assert.deepEqual(placed, ['start-16']);
  const nodes = await drawn($, view, 16);
  const texts = nodes.filter((n) => n.type === 'Text').map((n) => n.children);
  assert.deepEqual(texts, ['🚅 #16 Analysers On v0.1.3 started · 3 cars · 2 lanes', 'lane 1: car #15', 'lane 2: free', 'Factory Center: the Factory Center link is not read yet', 'tw   ·   tmux -L rt-trains-shop attach -t train-16']);
  assert.deepEqual(nodes.filter((n) => n.type === 'Link').map((n) => [n.label, n.href]), [['Train #16 ↗', LINKS.issue.url], ['Train Guard ↗', LINKS.guard.url]]);
  assert.deepEqual(nodes.filter((n) => n.type === 'Button').map((n) => n.label), ['Details']);
  assert.deepEqual(milestonesOf(factsOf([train({ state: 'arrived' })])).find((m) => m.id === 'arrived:16'), { id: 'arrived:16', train: 16, severity: 'info', text: '🚅 #16 Analysers On arrived' }, 'an arrival with no manual step needs nobody');
});

// protects: #1652 C1 two sessions of one folder reading the same change at once say it once between them
test('#1652 two sessions reading the same change at once toast it once', async () => {
  const reading = { facts: factsOf([train()]) };
  const store = new Map();
  const [a, b] = [fake(reading, store), fake(reading, store)];
  await readEvents(a.$, a.view);
  reading.facts = factsOf([train({ cars: [car(14, 'merged'), car(15, 'merged')] })]);
  await Promise.all([readEvents(a.$, a.view), readEvents(b.$, b.view)]);
  assert.equal(a.toasts.length + b.toasts.length, 1);
});

// protects: #1652 S1 C2 each start card keeps its own train's links when another train starts, and a card drawn after a reload reads its links again
test('#1652 each start card keeps its own links, and reads them again after a reload', async () => {
  const reading = { facts: factsOf([train({ state: 'ready' }), train({ train: 17, state: 'ready' })]) };
  const { $, view } = fake(reading);
  const linkOf = (nodes) => nodes.find((n) => n.type === 'Link' && n.label.startsWith('Train #'))?.href;
  assert.equal(linkOf(await drawn($, view, 16)), 'https://github.com/acme/shop/issues/16');
  assert.equal(linkOf(await drawn($, view, 17)), 'https://github.com/acme/shop/issues/17');
  assert.equal(linkOf(await drawn($, view, 16)), 'https://github.com/acme/shop/issues/16', '#17 never takes #16\'s card');
  const reloaded = eventsView(hubView());
  assert.equal(linkOf(await drawn($, reloaded, 16)), 'https://github.com/acme/shop/issues/16');
});

// protects: #1652 a session that reads inside another's claim window, with nothing new or with a milestone of its own, never silences the other's
test('#1652 a second session reading during the claim keeps the first one\'s milestone said', async () => {
  const reading = { facts: factsOf([train()]) };
  const store = new Map();
  const [a, b] = [fake(reading, store), fake(reading, store)];
  let release;
  const held = new Promise((r) => (release = r));
  a.$.clock.sleep = () => held;
  await readEvents(a.$, a.view);
  reading.facts = factsOf([train({ cars: [car(14, 'merged'), car(15, 'merged')] })]);
  const first = readEvents(a.$, a.view);
  await new Promise((r) => setImmediate(r));
  await readEvents(b.$, b.view);
  reading.facts = factsOf([train({ cars: [car(14, 'merged'), car(15, 'merged'), car(17, 'merged')] })]);
  await readEvents(b.$, b.view);
  release();
  await first;
  assert.deepEqual([a.toasts.map((t) => t.split(':')[1]), b.toasts.map((t) => t.split(':')[1])], [[' car #15 merged into the train · notifications'], [' car #17 merged into the train · notifications']]);
  assert.deepEqual([...store.keys()].filter((k) => k.startsWith('said:')), [], 'a claim said is cleared');
});

const newer = (latest, o = {}) => ({ state: 'newer', running: '0.7.37', latest, summary: null, whatsNew: null, update: 'claude plugin update rational-trains@rational-delivery', pinned: null, ...o });

// protects: #1653 a newer release is said once per version through the events' own dedupe, at important, never at off, never again after a reload, a gap or a reading that failed
test('#1653 one notification per new version, unless notifications are off', async () => {
  const reading = { facts: factsOf([train()], [], 'important'), release: { ...newer('0.7.37'), state: 'current' } };
  const { $, view, toasts, later } = fake(reading);
  await readEvents($, view);
  reading.release = newer('0.7.38');
  await readEvents($, view);
  await readEvents($, view);
  assert.deepEqual(toasts, ['Rational Trains 0.7.38 is available · you run 0.7.37: trains keep running, update between trains · notifications: the train panel']);
  reading.release = null;
  await readEvents($, view);
  reading.release = newer('0.7.38');
  later(46 * 60_000);
  await readEvents($, view);
  const reloaded = eventsView(hubView());
  reloaded.cwd = '/work/shop';
  await readEvents($, reloaded);
  assert.equal(toasts.length, 1, 'a failed read, a 46-minute gap and a reload say 0.7.38 no more');
  reading.release = newer('0.7.38.1');
  await readEvents($, view);
  assert.equal(toasts.length, 2, 'the next version, a fourth-part one, is said once');
  const off = { facts: factsOf([train()], [], 'off'), release: { ...newer('0.7.37'), state: 'current' } };
  const quiet = fake(off);
  await readEvents(quiet.$, quiet.view);
  off.release = newer('0.7.38');
  await readEvents(quiet.$, quiet.view);
  assert.deepEqual(quiet.toasts, [], 'off: nothing');
  assert.deepEqual(releaseMilestones(newer('0.7.38', { pinned: 'v0.7.37' })), [], 'a pinned marketplace is the copy offer\'s to push');
  const first = fake({ facts: factsOf([train()], [], 'important'), release: newer('0.7.38') });
  await readEvents(first.$, first.view);
  assert.equal(first.toasts.length, 1, 'a folder with no reading kept yet still hears of a release once');
});

// protects: #1653 R1 a release is the account's: another folder, or a session already updated beside one that is not, never says it again
test('#1653 a release said in one folder is not said in another, nor again after an updated session reads current', async () => {
  const store = new Map();
  const shop = { facts: factsOf([train()], [], 'important'), release: newer('0.7.38') };
  const a = fake(shop, store);
  await readEvents(a.$, a.view);
  const b = fake({ ...shop }, store);
  b.view.cwd = '/work/shop-b';
  await readEvents(b.$, b.view);
  const updated = fake({ ...shop, release: { ...newer('0.7.38'), state: 'current', running: '0.7.38' } }, store);
  await readEvents(updated.$, updated.view);
  await readEvents(a.$, a.view);
  assert.equal(a.toasts.length + b.toasts.length + updated.toasts.length, 1);
});
