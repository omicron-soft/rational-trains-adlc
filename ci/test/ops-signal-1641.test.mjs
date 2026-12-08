// Signal and queue's sentences and the health strip's checks that do not apply here (#1641).
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { healthLines, queueLines } from '../../hooks/train-pane.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { healthOf } from '../../train/status/health-view.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OPS = path.join(here, '../../train/ops');
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));

/** The fixture with only `trains` in the status and the dispatcher's one `dispatch` row. */
function queued(trains, row) {
  const s = structuredClone(raw);
  const status = s.calls.status.data.status;
  const of = new Map(status.trains.map((t) => [t.train, t]));
  status.trains = trains.map(([n, state, version, go = 'xx']) => ({ ...structuredClone(of.get(n) ?? of.get(9104)), train: n, state, version, go }));
  status.dispatch = [{ train: null, version: null, previous: null, holds: [], unread: [], ...row }];
  return s;
}

// protects: #1641 "Then #null: waits for #null" in Signal and queue, on the web and in the pane alike
test('#1641 each queued train has its sentence: nothing waits, next, its go boxes, the train ahead; never #null', () => {
  const cases = [
    ['an empty queue', queued([], {}), 'Nothing waits', 'Nothing waits'],
    ['a running train, nothing queued', queued([[9103, 'running', '0.9.3']], { previous: 9103 }), 'Nothing waits', 'Nothing waits'],
    ['a draft alone', queued([[9104, 'draft', null]], { train: 9104, unread: ['#9104 has no version'] }), 'waits for its go boxes', 'Then #9104: waits for its go boxes, 1 unread'],
    ['a draft behind a running train', queued([[9103, 'running', '0.9.3'], [9104, 'draft', '0.9.4']], { train: 9104, version: '0.9.4', previous: 9103 }), 'waits for its go boxes, then for #9103', 'Then #9104: waits for its go boxes, then for #9103'],
    ['a ready train before the start', queued([[9104, 'ready', '0.9.4']], { train: 9104, version: '0.9.4' }), 'next', 'Then #9104: next'],
    ['the fixture: a ready train behind the running one, one go box open', raw, 'waits for its go boxes, then for #9103', 'Then #9104: waits for its go boxes, then for #9103'],
    ['a ready train, its go complete, behind the running one', queued([[9103, 'running', '0.9.3'], [9104, 'ready', '0.9.4']], { train: 9104, version: '0.9.4', previous: 9103 }), 'waits for #9103', 'Then #9104: waits for #9103'],
  ];
  for (const [what, world, says, line] of cases) {
    const v = allViews(world);
    assert.deepEqual(v.line.signal.dispatch.map((d) => d.says), [says], what);
    const pane = queueLines(v.line.signal.dispatch).map((r) => r.text);
    assert.ok(pane.includes(line), `${what}: ${pane.join(' | ')}`);
    assert.ok(!JSON.stringify(v.line.signal).includes('#null') && !pane.some((t) => t.includes('#null')), what);
  }
  const page = fs.readFileSync(path.join(OPS, 'index.html'), 'utf8');
  assert.ok(page.includes('${d.train == null ? esc(d.says) : `Then ${name(d.train)}: ${esc(d.says)}`}'), "the web draws the core's sentence");
  assert.equal(page.split('#${d.waits_for}').length - 1, 1, 'the one other #${d.waits_for} is the go line, behind its guard');
  assert.ok(page.includes('${d.waits_for ? `<span class="u">waits for #${d.waits_for}</span>` : \'\'}'));
});

// protects: [1829-f650ea] "Nothing waits, held by 2": the next train's holds drawn on the row of no train
test('[1829-f650ea] with no train forming the dispatcher row reads Nothing waits, never held by', () => {
  const holds = [{ from: 'blocks:9200', train: 9103, issue: 9200, env: null, files: null, since: null }, { from: 'migration-ledger', train: null, issue: null, env: 'prod', files: ['x.sql'], since: null }];
  const v = allViews(queued([[9103, 'arrived', '0.9.3']], { previous: 9103, holds }));
  assert.deepEqual(queueLines(v.line.signal.dispatch).map((r) => r.text), ['Nothing waits']);
  const page = fs.readFileSync(path.join(OPS, 'index.html'), 'utf8');
  assert.ok(page.includes("${d.holds ? `, held by ${d.holds}` : ''}"), 'the web draws held by from the same count');
  const held = allViews(queued([[9103, 'arrived', '0.9.3'], [9104, 'ready', '0.9.4']], { train: 9104, version: '0.9.4', previous: 9103, holds }));
  assert.deepEqual(queueLines(held.line.signal.dispatch).map((r) => r.text), ['Then #9104: waits for #9103, held by 2'], 'a forming train keeps its holds');
});

// protects: #1641 a cloud check a local deployment never feeds reading as "not read", a failure
test("#1641 a local journal's cloud checks are not this deployment's; a real failure to read stays not read", () => {
  const off = { from: 'off', why: 'not read here' };
  const none = { from: 'journal.sqlite', value: [], why: null };
  const reads = { now: new Date('2026-11-26T10:00:00Z'), clock: null, health: { from: 'health.json', value: null, why: null }, versions: off, lastTick: null, beats: off, log: off, paused: off, journal: { from: 'journal' }, lastGood: null, reviewers: off, costs: none, nightly: none, usage: off, trains: off, newest: off, probes: none, rides: off, reserves: null, repo: null };
  const localPull = { from: 'RT_GCP_PROJECT', value: { local: true }, why: null };
  const local = healthOf({ ...reads, pull: localPull });
  const cloud = healthOf({ ...reads, pull: { from: 'pull', value: { record: null }, why: null } });
  const elsewhere = (h) => h.checked.filter((c) => c.applies === false).map((c) => c.signal);
  assert.deepEqual(elsewhere(local), ['test_cost', 'nightly_coverage']);
  assert.deepEqual(elsewhere(cloud), []);
  assert.ok(local.checked.filter((c) => c.applies === false).every((c) => c.ok === null && /a local deployment/.test(c.why)));
  for (const signal of ['probe', 'deployment_health']) assert.equal(local.checked.find((c) => c.signal === signal).applies, undefined, `${signal} runs on a local deployment too`);
  const locked = healthOf({ ...reads, costs: { from: 'journal.sqlite', why: 'the journal is locked' }, pull: localPull });
  assert.equal(locked.checked.find((c) => c.signal === 'test_cost').applies, undefined, 'a failed read is not read, local or not');

  const s = structuredClone(raw);
  s.calls.health.data.checked.push({ signal: 'test_cost', ok: null, why: 'no priced runs (a local deployment)', applies: false });
  const v = allViews(s);
  assert.deepEqual(v.health.checked.map((c) => [c.signal, c.applies]), [['deployment_health', true], ['nightly_coverage', true], ['probe_down', true], ['test_cost', false]]);
  const lines = healthLines(v.health).map((r) => r.text);
  const [strip, second] = [lines[0], lines.at(-1)];
  assert.match(strip, /^no red · checked .* · not read: probe_down · \d\d:\d\d$/, 'the fixture has amber and info: never all quiet (#1812)');
  assert.equal(second, "➖ not this deployment's: test_cost", '#1647: a line of its own, always shown');
  const page = fs.readFileSync(path.join(OPS, 'index.html'), 'utf8');
  assert.ok(page.includes('c.ok == null && c.applies !== false') && page.includes(" · ➖ not this deployment's: "), 'the web tells the two apart too');
});
