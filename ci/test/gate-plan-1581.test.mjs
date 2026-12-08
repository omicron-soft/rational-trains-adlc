import { FAKE } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main as planMain, readPlan } from '../../train/gate-plan.mjs';
import { capOf } from '../../train/lease.mjs';
import { valuesOf } from '../../train/ingest.mjs';
import { startFakeGcs } from '../../cloud-reviewer/test/fake-gcs.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const GATE = path.join(systemRoot(), 'train/gate.sh');
const BUCKET = `${FAKE.project}-train-locks`;
const TRAIN = 1595;
const input = (name, value) => ({ train_issue: TRAIN, input: name, value });
const move = (car, stage, ts) => ({ detail: `#${car}`, stage, ts });
/** The journal as gate-plan.mjs asks it: train_inputs for a dialect pair, car_events for plain SQL. */
const journal = ({ inputs, moves = [] }) => async (sql) => (typeof sql === 'object' ? inputs : moves);
const ROSTER = input('roster', '1581 1593 1596');

/** @param {string[]} argv @param {Parameters<typeof planMain>[1]} o */
async function plan(argv, o) {
  const out = [];
  const code = await planMain(argv, { store: null, ...o, out: (l) => out.push(l) });
  return { code, out };
}

// protects: a car starting before the car it depends on is Done, the journal's newest move deciding
test('#1581 a dependency not Done refuses the car by name; Done, or its sub-issue closed, lets it on', async () => {
  const inputs = [ROSTER, input('plan:1596:depends', '1581 1593'), input('lanes', '2')];
  const moves = [move(1581, 'status_in_progress', '2026-11-26T10:00:00Z'), move(1581, 'status_done', '2026-11-26T11:00:00Z'), move(1593, 'status_ready', '2026-11-26T11:30:00Z')];
  const held = await plan(['--train', String(TRAIN), '--car', '1596'], { ask: journal({ inputs, moves }) });
  assert.equal(held.code, 2);
  assert.deepEqual(held.out, ['plan: car #1596 depends on #1581: Done', 'plan: car #1596 depends on #1593: Ready for Deployment', 'WAIT: depends on: car #1596 waits for #1593 (Ready for Deployment); run the gate again once it is Done']);
  const closed = await plan(['--train', String(TRAIN), '--car', '1596'], { ask: journal({ inputs: [...inputs, input('subs_closed', '1593')], moves }) });
  assert.deepEqual([closed.code, closed.out.at(-1)], [0, 'cap: 2']);
  const none = await readPlan({ train: TRAIN, car: 1581, ask: journal({ inputs }) });
  assert.deepEqual(none, { recorded: true, depends: [], cap: 2 });
  const untold = await plan(['--train', String(TRAIN), '--car', '1596'], { ask: journal({ inputs: [input('plan:1596:depends', '1581')] }) });
  assert.deepEqual([untold.code, untold.out.at(-1)], [2, `WAIT: plan: train #${TRAIN}'s plan is not in the journal (no roster row): the station's next tick records it; run the gate again then`]);
  const down = await plan(['--train', String(TRAIN), '--car', '1596'], { ask: async () => { throw new Error('the journal could not be read: no such table'); } });
  assert.deepEqual([down.code, down.out], [1, ['plan: unreadable (the journal could not be read: no such table)']]);
});

// protects: the cap read from the issue body, or lost for a train ingested before the lanes input
test('#1581 the cap is the lanes input, else the ticked go box as the journal holds it; ingest records it', () => {
  assert.equal(capOf(new Map([['lanes', '3'], ['go:Lanes: 2', 'ticked']])), 3);
  assert.equal(capOf(new Map([['lanes', 'none'], ['go:Lanes: 2', 'ticked']])), null);
  assert.equal(capOf(new Map([['go:Lanes: 2', 'ticked']])), 2);
  assert.equal(capOf(new Map([['go:Lanes: 2', 'none'], ['go:Authority', 'ticked']])), null);
  const of = (go) => valuesOf([{ train: TRAIN, go, weekly: 'default', tails: [] }]).filter((v) => v.input === 'lanes').map((v) => v.value);
  assert.deepEqual(of([{ name: 'Authority', ticked: true }, { name: 'Lanes: 2', ticked: true }]), ['2']);
  assert.deepEqual(of([{ name: 'Lanes: 2', ticked: false }]), []);
});

function standIns(dir) {
  for (const [name, body] of [['nproc', 'echo 8'], ['pgrep', 'exit 1'], ['sleep', 'exit 0']]) fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_')));
  return { ...env, PATH: `${dir}:${process.env.PATH}`, GATE_NO_BOARD: '1', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50', GATE_LOADAVG: '0.5 0.5 0.5' };
}
const gate = (args, env) =>
  new Promise((resolve) => {
    const c = spawn('bash', [GATE, ...args], { env });
    let stdout = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.on('close', (status) => resolve({ status, stdout, last: stdout.trim().split('\n').at(-1) }));
  });
const rows = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// protects: gate.sh trusting --lanes-running for the cap, or starting a car whose dependency is not Done
test('#1581 gate.sh: a dependency not Done is a WAIT naming it; past the cap counted from leases, a WAIT naming the lanes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1581-gate-'));
  const fake = await startFakeGcs({ bucket: BUCKET });
  try {
    const standIn = path.join(dir, 'plan.json');
    fs.writeFileSync(standIn, JSON.stringify({ inputs: [ROSTER, input('plan:1596:depends', '1581'), input('lanes', '2')], moves: [move(1581, 'status_in_progress', '2026-11-26T10:00:00Z')] }));
    const runs = path.join(dir, 'runs.jsonl');
    const env = { ...standIns(dir), GATE_PLAN_STAND_IN: standIn, GATE_LEASE_URL: fake.url, GATE_RUNS_FILE: runs };
    const wait = await gate(['--train', String(TRAIN), '--car', '1596', '--lane', '3'], env);
    assert.equal(wait.status, 2);
    assert.equal(wait.last, 'GATE: WAIT (depends on: car #1596 waits for #1581 (In Progress); run the gate again once it is Done)');
    assert.deepEqual(Object.keys((await fake.state()).objects), [], 'a refused car takes no lease');

    for (const [car, lane] of [['1581', '1'], ['1593', '2']]) assert.equal((await gate(['--train', String(TRAIN), '--car', car, '--lane', lane], env)).last, 'GATE: GO');
    fs.writeFileSync(standIn, JSON.stringify({ inputs: [ROSTER, input('lanes', '2')] }));
    const full = await gate(['--train', String(TRAIN), '--car', '1596', '--lane', '3', '--lanes-running', '0'], env);
    assert.equal(full.status, 2);
    assert.match(full.stdout, /^plan: --lanes-running says 0, the leases hold 2 lane\(s\) of train #1595: the count decides the cap$/m);
    assert.equal(full.last, `GATE: WAIT (lanes: train #${TRAIN}'s cap of 2 lanes is full (lane 1: car #1581, lane 2: car #1593); run the gate again once one is free)`);
    assert.deepEqual(rows(runs).map((r) => [r.car_issue, r.verdict]), [[1596, 'WAIT'], [1581, 'GO'], [1593, 'GO'], [1596, 'WAIT']]);
    assert.match(rows(runs).at(-1).reason, /^lanes: train #1595's cap of 2 lanes is full/);
    assert.deepEqual(Object.keys((await fake.state()).objects).sort(), ['lanes/1.json', 'lanes/2.json']);
  } finally {
    fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
