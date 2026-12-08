// #1648: the core's car road and each car's verified real P1/P2, on the Factory Center's fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../../lib/test-names.mjs';
import { trainDetail } from '../../train/ops/core/model.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));

const RUNNING = 9103;
/** The fixture's running train with its cars edited and the findings answer given. */
function withCars(edit, findings) {
  const copy = structuredClone(raw);
  const t = copy.calls.status.data.status.trains.find((x) => x.train === RUNNING);
  for (const c of t.cars) Object.assign(c, edit[c.car] ?? {});
  if (findings !== undefined) copy.calls.train_quality = { ...copy.calls.train_quality, [RUNNING]: { ...copy.calls.train_quality[RUNNING], findings } };
  return trainDetail(copy, RUNNING);
}
const roadOfCar = (d, n) => Object.fromEntries(d.cars.find((c) => c.n === n).road.steps.map((s) => [s.name, s.count ? `${s.mark} ${s.count}` : s.mark]));
const ev = (stage, at, o = {}) => ({ id: `${o.run ?? at}:${stage}`, stage, at: `2026-11-17T${at}:00.000Z`, reviewer: null, head: null, detail: null, ...o });

// protects: #1648 the car's road from car_events, test_runs and review_runs as the snapshot read them: a stage it cannot read is ○, a running one ◐, the train's reviewers in every car's road
test("#1648 each car's road on the fixture: build, tests with their counts, each reviewer, the gate", () => {
  const d = trainDetail(raw, RUNNING);
  assert.deepEqual(roadOfCar(d, 9126), { build: 'done', tests: 'done', Sonnet: 'done', Kimi: 'failed', gate: 'done' });
  assert.deepEqual(roadOfCar(d, 9128), { build: 'todo', tests: 'todo', Sonnet: 'todo', Kimi: 'todo', gate: 'todo' }, 'a car with nothing read is all ○, never unknown');
  const w = withCars({
    9128: { state: 'review', lane: '2', pr: 9138, tests: { verdict: 'PASSED', at: '2026-11-17T09:00:00.000Z', total: 12, passed: 12 }, review: { rounds: 1, verdicts: [{ round: 1, reviewer: 'sonnet', gate: 'PASS', kept: 0, real: 0, false: 0, failed: null }] }, events: [ev('review_start', '10:00', { reviewer: 'sonnet', run: 's' }), ev('review_landed', '10:20', { reviewer: 'sonnet', run: 's' }), ev('review_start', '10:30', { reviewer: 'codex' }), ev('tests_start', '10:40', { run: 'r1' }), ev('tests_end', '10:50', { run: 'r1' })] },
  });
  assert.deepEqual(roadOfCar(w, 9128), { build: 'done', tests: 'done 12/12', Sonnet: 'done', Kimi: 'todo', Codex: 'doing', gate: 'todo' });
  const again = withCars({ 9128: { state: 'working', lane: '2', pr: null, events: [] }, 9127: { events: [ev('tests_start', '11:00')] } });
  assert.deepEqual([roadOfCar(again, 9128).build, roadOfCar(again, 9127).tests], ['doing', 'doing'], 'a lane with no PR builds; a run started and not ended runs');
  const overlap = (events) => roadOfCar(withCars({ 9127: { events } }), 9127).tests;
  assert.equal(overlap([ev('tests_start', '10:00', { run: 'a' }), ev('tests_start', '10:05', { run: 'b' }), ev('tests_end', '10:10', { run: 'a' })]), 'doing', 'an older run ending leaves the newer one running');
  assert.equal(overlap([ev('tests_start', '10:00', { run: 'a' }), ev('tests_start', '10:05', { run: 'b' }), ev('tests_end', '10:10', { run: 'b' })]), 'done', 'a start that never ended, older than one that did, died');
});

// protects: #1648 a passing gate never reads as merged: a queue stop after the hand-back stops the car, a later hand-back or the merge clears it, a block fails the gate
test('#1648 a queue failure after a passing gate stops the car, never merges it', () => {
  const handed = { at: '2026-11-17T12:00:00.000Z', status: 'ready', block: null, refused: [] };
  const stopped = withCars({ 9127: { hand_back: handed, events: [ev('queue_stopped', '12:30', { detail: 'tests' })] } }).cars.find((c) => c.n === 9127);
  assert.deepEqual([stopped.state, stopped.road.steps.at(-1).mark, stopped.road.queue?.step], ['ready', 'done', 'tests']);
  const handedAgain = withCars({ 9127: { hand_back: { ...handed, at: '2026-11-17T13:00:00.000Z' }, events: [ev('queue_stopped', '12:30', { detail: 'tests' })] } }).cars.find((c) => c.n === 9127);
  assert.equal(handedAgain.road.queue, null);
  const merged = withCars({ 9126: { events: [ev('queue_stopped', '12:30', { detail: 'start' })] } }).cars.find((c) => c.n === 9126);
  assert.equal(merged.road.queue, null);
  const blocked = withCars({ 9127: { state: 'blocked', hand_back: { ...handed, status: 'blocked', block: 'no key' } } }).cars.find((c) => c.n === 9127);
  assert.equal(blocked.road.steps.at(-1).mark, 'failed');
});

// protects: #1648 the merged table's real P1/P2: verified real only, one defect once by its finding_key, the close-out's and P3 left out, a known issue beside its finding, unread findings unread and never zero
test("#1648 each car's verified real P1 and P2 from the findings answer, by finding identity", () => {
  const f = (o) => ({ train_issue: RUNNING, car_issue: 9126, pr: 9136, head: 'h1', round: 1, finding_id: 'S1', reviewer: 'sonnet', kind: 'kept', severity: 'P2', verdict: 'real', train_run_at: null, finding_key: null, ...o });
  const findings = { ok: true, data: { findings: [
    f({ finding_id: 'S1', finding_key: 'Faaaaaaaaaaaaaaa' }),
    f({ finding_id: 'S1', head: 'h2', round: 2, finding_key: 'Faaaaaaaaaaaaaaa' }),
    f({ finding_id: 'C1', reviewer: 'codex', finding_key: 'Faaaaaaaaaaaaaaa', severity: 'P1' }),
    f({ finding_id: 'S2', severity: 'P2', head: 'h2', round: 2 }),
    f({ finding_id: 'S3', severity: 'P1', verdict: 'false' }),
    f({ finding_id: 'S4', severity: 'P3' }),
    f({ finding_id: 'S5', severity: 'P1', verdict: 'pending' }),
    f({ finding_id: 'X1', car_issue: null, pr: 9137, severity: 'P2' }),
    f({ finding_id: 'K1', car_issue: null, train_run_at: '2026-11-17T12:00:00.000Z', severity: 'P1' }),
  ] } };
  const events = [{ id: 'k', stage: 'known_issue_filed', at: 'x', reviewer: 'sonnet', head: 'h2', detail: 'train #9103 · S2 · P2 · #31', link: 'https://github.com/acme/system/issues/31' }];
  const d = withCars({ 9126: { events } }, findings);
  const by = Object.fromEntries(d.cars.map((c) => [c.n, c.findings]));
  assert.deepEqual(by[9126], { P1: 1, P2: 1, backlog: [{ severity: 'P2', issue: 31, link: 'https://github.com/acme/system/issues/31' }] }, 'one keyed defect seen three times is one finding, at its most severe');
  assert.deepEqual(by[9127], { P1: 0, P2: 1, backlog: [] }, 'a finding found by its PR when the row names no car');
  assert.deepEqual(by[9128], { P1: 0, P2: 0, backlog: [] });
  assert.equal(d.findings_read, true);
  const again = [f({ finding_id: 'S1', head: 'h1', round: 1 }), f({ finding_id: 'S1', head: 'h3', round: 3, finding_key: 'Fbbbbbbbbbbbbbbb' })];
  const filedOnH3 = [{ id: 'k3', stage: 'known_issue_filed', at: 'x', reviewer: 'sonnet', head: 'h3', detail: 'train #9103 · S1 · P2 · #44' }];
  assert.deepEqual(withCars({ 9126: { events: filedOnH3 } }, { ok: true, data: { findings: again } }).cars[0].findings.backlog, [{ severity: 'P2', issue: 44, link: null }], "round 1's reused id never takes round 3's known issue; a filing with no address is no link");
  for (const unread of [{ ok: false, error: 'journal unreachable' }, undefined]) {
    const u = withCars({}, unread);
    assert.deepEqual([u.findings_read, u.cars.map((c) => c.findings)], [false, [null, null, null]], 'a failed read is unread, never zero');
  }
});
