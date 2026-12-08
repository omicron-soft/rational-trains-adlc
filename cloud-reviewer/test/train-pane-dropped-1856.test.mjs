import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linksView, trainPane } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { changedTrains, mergeHeavy, refreshHeavy, refreshQuick } from '../../train/ops/core/refresh.mjs';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const E = Object.fromEntries(['Box', 'Text', 'Markdown', 'Link', 'Button', 'Code'].map((type) => [type, (props) => ({ type, props })]));
const nodesOf = (n) => (n == null || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodesOf) : [n, ...nodesOf(n.props?.children)]);
const textOf = (tree) => nodesOf(tree).flatMap(({ props }) => [props?.children, props?.text, props?.label].filter((x) => typeof x === 'string')).join('\n');
const ok = (data) => ({ ok: true, data, ms: 1 });

const train = (n, name, state, car) => ({
  train: n, short_name: name, state, kind: 'standard', version: `0.7.${n}`, go: 'x',
  cars: [{ car, title: `${name} car`, state: 'merged', place: 1, pr: car + 100, merged_at: '2026-11-29T10:00:00Z', events: [] }],
  progress: { done: 10, of: 10, pct: 100, current: null, stages: [{ name: 'cars', dots: '●' }] },
});
const boardRow = (t, state) => ({ train: t.train, state, version: t.version, short_name: t.short_name, cars: t.cars.map((c) => ({ car: c.car, title: c.title, values: { Status: 'Done' } })) });
const statusOf = (trains) => ok({ status: { trains }, snapshot: { at: new Date(NOW).toISOString() } });

// protects: [1856-c3f90d] a train the status drops on its close is read again at once, so the pane never falls back to the older arrived one
test('[1856-c3f90d] the status dropping the newest train on its close names it closed on the next tick, not after the next full read', async () => {
  const [old, newest] = [train(3, 'Proof', 'arrived', 2), train(12, 'By Helpers', 'arrived', 11)];
  assert.deepEqual(changedTrains({ trains: [old, newest] }, { trains: [old] }), [12]);
  const prev = { fetched_at: new Date(NOW).toISOString(), heavy_at: new Date(NOW).toISOString(), health_at: new Date(NOW).toISOString(), calls: { status: statusOf([old, newest]), board: ok({ trains: [boardRow(old, 'arrived'), boardRow(newest, 'arrived')] }) } };
  const callTool = async (name, args) => {
    if (name === 'status') return statusOf([old]);
    if (name === 'train_figures') return ok({ board: { trains: [boardRow(newest, 'closed')] }, ride_check: { why: 'closed' }, cost_per_car: { cars: [] }, review_yield: { reviewers: [] }, railgun: { trains: [], cars: [] }, car_facts: { cars: [] } });
    if (name === 'ride_check') return ok({ rungs: [], verdict: 'arrived' });
    assert.ok(name !== 'board', `a moved train needs no full board read (${name} ${JSON.stringify(args ?? {})})`);
    return ok({ findings: [], checked: [], notifications: [] });
  };
  const raw = await refreshQuick(callTool, prev, { now: NOW + 30_000 });
  assert.deepEqual(raw.heavy_due.trains, [12]);
  mergeHeavy(raw, await refreshHeavy(callTool, raw, { now: NOW + 30_000 }));
  const text = textOf(trainPane({ plugin: { root: '/plugin' } }, E, { views: allViews(raw), cols: 100, now: NOW + 30_000, error: null, hub: hubView(), links: linksView() }));
  assert.match(text, /🚅 #12 By Helpers/);
  assert.match(text, /#12 closed · nothing rides/);
  assert.doesNotMatch(text, /🚅 #3 Proof| ARRIVED /);
});

const render = (raw) => textOf(trainPane({ plugin: { root: '/plugin' } }, E, { views: allViews(raw), cols: 100, now: NOW, error: null, hub: hubView(), links: linksView() }));

// protects: [1856-c3f90d] the newest by number wins over a version sort, for closed and arrived trains alike
test('[1856-c3f90d] a cart numbered after a train but versioned before it is the one the pane names', () => {
  const [formed, cart] = [{ ...train(100, 'Formed', 'closed', 90), version: '0.7.20' }, { ...train(200, 'Cart', 'closed', 190), version: '0.7.19.1' }];
  const text = render({ fetched_at: new Date(NOW).toISOString(), calls: { status: statusOf([]), board: ok({ trains: [boardRow(formed, 'closed'), boardRow(cart, 'closed')] }) } });
  assert.match(text, /#200 Cart/);
  assert.doesNotMatch(text, /#100 Formed/);
});

// protects: [1856-19d3f7] findings kept from an earlier read leave a car merged after it unread, never zero
test('[1856-19d3f7] a car merged after the kept findings read reads not read, beside the kept count', () => {
  const t = train(12, 'By Helpers', 'arrived', 11);
  t.cars.push({ car: 13, title: 'Late car', state: 'merged', place: 2, pr: 113, merged_at: '2026-11-29T11:30:00Z', events: [] });
  const finding = { car_issue: 11, pr: 111, head: 'h1', round: 1, finding_id: 'S1', reviewer: 'sonnet', kind: 'kept', severity: 'P2', verdict: 'real', finding_key: 'Fbbbbbbbbbbbbbbb' };
  const findings = { ok: true, data: { train: 12, findings: [finding] }, ms: 1, kept_from: '2026-11-29T11:00:00Z' };
  const raw = { fetched_at: new Date(NOW).toISOString(), calls: { status: statusOf([t]), board: ok({ trains: [boardRow(t, 'arrived')] }), train_quality: { 12: { findings, read_at: new Date(NOW).toISOString() } } } };
  const merged = allViews(raw).details[12].cars.filter((c) => c.state === 'merged');
  assert.deepEqual(merged.map((c) => [c.n, c.findings?.P2 ?? null]), [[11, 1], [13, null]]);
  assert.match(render(raw), /1 with real findings, 1 not read yet/);
});
