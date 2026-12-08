import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linksView, trainPane } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { mergeHeavy, refreshHeavy } from '../../train/ops/core/refresh.mjs';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const E = Object.fromEntries(['Box', 'Text', 'Markdown', 'Link', 'Button', 'Code'].map((type) => [type, (props) => ({ type, props })]));
const nodesOf = (n) => n == null || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodesOf) : [n, ...nodesOf(n.props?.children)];
const textOf = (tree) => nodesOf(tree).flatMap(({ props }) => [props?.children, props?.text, props?.label].filter((x) => typeof x === 'string')).join('\n');
const ok = (data) => ({ ok: true, data, ms: 1 });

function train(n, name, state, car) {
  return {
    train: n, short_name: name, state, kind: 'standard', version: `0.7.${n}`, go: 'x',
    cars: [{ car, title: `${name} car`, state: 'merged', place: 1, pr: car + 100, merged_at: '2026-11-29T10:00:00Z', events: [] }],
    progress: { done: 10, of: 10, pct: 100, current: null, stages: [{ name: 'cars', dots: '●' }] },
  };
}

function world(state = 'arrived') {
  const trains = [train(3, 'Proof', 'arrived', 2), train(12, 'By Helpers', state, 11)];
  return {
    fetched_at: new Date(NOW).toISOString(),
    calls: {
      status: ok({ status: { trains: trains.filter((t) => t.state !== 'closed') }, snapshot: { at: new Date(NOW).toISOString() } }),
      board: ok({ trains: trains.map((t) => ({ train: t.train, state: t.state, version: t.version, short_name: t.short_name, cars: t.cars.map((c) => ({ car: c.car, title: c.title, values: { Status: 'Done' } })) })) }),
    },
  };
}

function render(raw, links = linksView()) {
  return trainPane({ plugin: { root: '/plugin' } }, E, { views: allViews(raw), cols: 100, now: NOW, error: null, hub: hubView(), links });
}

// protects: [1856-44d277] [1856-c3f90d] title, badge and cars stay on the newest train when it closes beside an older arrived train
test('[1856-f556f2] the open pane keeps naming the newest train after its close-out closes', () => {
  const links = linksView();
  for (const state of ['running', 'arrived']) {
    const tree = render(world(state), links);
    const text = textOf(tree);
    assert.match(text, /🚅 #12 By Helpers/);
    assert.match(text, state === 'running' ? / RUNNING / : / ARRIVED /);
    assert.match(text, /#11 By Helpers car/);
    assert.doesNotMatch(text, /🚅 #3 Proof|#2 Proof car/);
  }

  const tree = render(world('closed'), links);
  const text = textOf(tree);
  assert.match(text, /#12\b/, 'closing #12 must not replace it with #3, whose close-out is still open');
  assert.doesNotMatch(text, /🚅 #3 Proof|#2 Proof car/, 'the title and the cars block must never come from the older arrived train');
  const closedMessage = /#12[^\n]*closed[^\n]*nothing rides/i.test(text);
  assert.ok(closedMessage || (/🚅 #12 By Helpers/.test(text) && /\bclosed\b/i.test(text)), text);
  assert.doesNotMatch(text, / ARRIVED | RUNNING /, 'the badge must describe the closed train named by the pane');
});

// protects: [1856-19d3f7] a later journal read cannot turn a previously read real P2 into not read in the merged summary or cell
test('[1856-19d3f7] the pane retains already read findings when the next findings read fails', async () => {
  const raw = world();
  const finding = { train_issue: 12, car_issue: 11, pr: 111, head: 'h1', round: 1, finding_id: 'S1', reviewer: 'sonnet', kind: 'kept', severity: 'P2', verdict: 'real', train_run_at: null, finding_key: 'Faaaaaaaaaaaaaaa' };
  let findings = ok({ train: 12, findings: [finding] });
  const callTool = async (name) => {
    if (name === 'findings') return findings;
    if (name === 'train_figures') return ok({
      board: raw.calls.board.data,
      ride_check: { rungs: [], verdict: 'arrived' },
      cost_per_car: { cars: [] }, review_yield: { reviewers: [] },
      railgun: { trains: [], cars: [] }, car_facts: { cars: [] },
    });
    if (name === 'health') return ok({ findings: [], checked: [] });
    if (name === 'notifications') return ok({ notifications: [] });
    assert.fail(`unexpected tool ${name}`);
  };
  const reread = async (now) => {
    raw.heavy_due = { all: false, trains: [12], why: 'train moved' };
    mergeHeavy(raw, await refreshHeavy(callTool, raw, { now }));
    return render(raw);
  };

  const before = textOf(await reread(NOW));
  assert.match(before, /1 with real findings/);
  assert.match(before, /1 P2/);
  findings = { ok: false, error: 'journal temporarily unavailable', ms: 1 };
  const after = await reread(NOW + 30_000);
  const text = textOf(after);
  assert.match(text, /1 with real findings/, 'a failed reread must retain the findings already displayed');
  assert.match(text, /1 P2/);
  const merged = nodesOf(after).find((n) => n.props?.key === 'merged');
  assert.doesNotMatch(textOf(merged), /real findings not read yet|\bnot read\b/);
});
