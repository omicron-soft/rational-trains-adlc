import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CLOSED_BY, closeOutClose } from '../../train/close-out-close.mjs';
import { run, stateFile } from '../../train/signal.mjs';

const NOW = new Date('2026-11-29T12:00:00.000Z');
const TRAIN = { number: 50, state: 'arrived', kind: 'standard', shortName: 'Proof Train', version: '0.5.26', cars: [] };
const LINE = '🏁 #50 🚅 Proof Train arrived · v0.5.26.0 live';
const BODY = [
  '- [x] **0. Mobile sweep**',
  '- [x] **1. Review**',
  '- [x] **2. Triage**',
  '- [x] **3. Migrations**',
  '- [x] **4. Functions**',
  '- [x] **5. Production**',
  '- [x] **6. The train report**',
  "- [x] **7. The owner's steps between trains**:",
  '  - [x] none, nothing machine-wide',
  '- [x] **8. The retrospective**',
].join('\n');
const SEAM = Symbol.for('arrival-close-out-1858');

function world(t, { manual = false, body = BODY, failure = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arrival-close-out-1858-'));
  const w = { body, closeOut: 'OPEN', state: 'running', calls: [], closes: [], moves: [], rows: [], sent: [], readings: [] };
  const gh = (args, input) => {
    if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify([{ number: 51, title: 'Close-out: train #50 (v0.5.26)', body: w.body, state: w.closeOut }]);
    if (args[0] === 'issue' && args[1] === 'view') return JSON.stringify({ body: w.body });
    if (args[0] === 'issue' && args[1] === 'edit') return (w.body = input), '';
    if (args[0] === 'issue' && args[1] === 'close') {
      w.closes.push(args);
      w.closeOut = 'CLOSED';
      return '';
    }
    assert.fail(`unexpected gh ${args.join(' ')}`);
  };
  const recordImpl = async (rows) => (w.rows.push(rows), { ok: true });
  globalThis[SEAM] = async (options) => {
    w.calls.push(options.train);
    if (failure === 'throw') throw new Error('fixture close-out unavailable');
    return closeOutClose({
      ...options,
      gh,
      repo: 'example-owner/example-repo',
      token: 'fixture-token',
      queryImpl: async (sql) => {
        if (failure === 'read') throw new Error('fixture journal unavailable');
        return sql.includes('manual_steps_latest') ? [] : [{ train_issue: '50', state: w.state }];
      },
      recordImpl,
      moveImpl: async (issue, status) => (w.moves.push([issue, status]), { ok: true }),
      setStateImpl: (train, state, options) => {
        w.state = state;
        return { journal: options.write({ trains: [{ train_issue: train, state }] }) };
      },
      now: NOW.toISOString(),
    });
  };
  t.after(() => {
    delete globalThis[SEAM];
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const tickImpl = () => ({
    outcome: 'idle',
    arrivals: [50],
    arrivedTrains: [{ ...TRAIN }],
    unposted: [],
    warnings: [],
    journal: Promise.resolve().then(() => { w.state = 'arrived'; }),
  });
  const go = (post = true) => run({
    post, dir, now: NOW, gh, tickImpl,
    closeOut: (options) => globalThis[SEAM](options),
    manualImpl: async (train) => {
      w.readings.push(train);
      assert.equal(w.state, 'arrived', 'manual work is read after the arrival row is written');
      if (manual === 'throw') throw new Error('fixture manual reading unavailable');
      return manual;
    },
    notify: (line) => (w.sent.push(line), true),
  });
  return { w, go, file: stateFile(dir) };
}

test('[1858-6270cd] an arrival with no manual work closes its completed close-out in the same tick', async (t) => {
  const { w, go, file } = world(t);
  await go();
  assert.deepEqual(w.readings, [50]);
  assert.deepEqual(w.sent, [LINE]);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[50].notifiedAt, NOW.toISOString());
  assert.equal(w.closeOut, 'CLOSED', 'the arrival tick must close the completed close-out');
  assert.deepEqual(w.calls, [50], 'close only the train that just arrived');
  assert.deepEqual(w.closes, [['issue', 'close', '51', '--repo', 'example-owner/example-repo', '--reason', 'completed', '--comment', CLOSED_BY]]);
});

test('[1858-43710d] the arrived train closes in the journal with its close-out', async (t) => {
  const { w, go } = world(t);
  await go();
  assert.equal(w.state, 'closed', 'a train without manual work must not remain arrived');
  assert.equal(w.closeOut, 'CLOSED');
  assert.deepEqual(w.moves, [[51, 'Done']]);
  assert.ok(w.rows.some((rows) => rows.trains?.some((row) => row.train_issue === 50 && row.state === 'closed')), 'closed must be written to the journal');
});

for (const manual of [true, null, 'throw']) {
  test(`[1858-f412b3] manual work ${String(manual)} keeps the close-out open at arrival`, async (t) => {
    const { w, go } = world(t, { manual });
    await go();
    assert.deepEqual(w.readings, [50]);
    assert.deepEqual(w.calls, [], 'only an explicit false manual reading permits close-out');
    assert.equal(w.closeOut, 'OPEN');
    assert.equal(w.state, 'arrived');
    assert.deepEqual(w.sent, [manual === true ? `${LINE} · 🫵⛏️` : LINE]);
  });
}

for (const failure of ['read', 'throw']) {
  test(`[1858-e39007] close-out failure (${failure}) warns and still pushes the arrival`, async (t) => {
    const { w, go, file } = world(t, { failure });
    const result = await go();
    assert.equal(result.outcome, 'idle');
    assert.deepEqual(w.sent, [LINE]);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).arrivals[50].notifiedAt, NOW.toISOString());
    assert.equal(w.closeOut, 'OPEN');
    assert.equal(w.state, 'arrived');
    assert.ok(result.warnings.some((line) => line.includes(failure === 'read' ? 'fixture journal unavailable' : 'fixture close-out unavailable')), result.warnings.join('\n'));
    assert.deepEqual(w.calls, [50]);
  });
}

test('[1858-6270cd] no manual work does not bypass an unticked close-out stage', async (t) => {
  const { w, go } = world(t, { body: BODY.replace('[x] **6.', '[ ] **6.') });
  await go();
  assert.deepEqual(w.calls, [50], 'the real closer must decide whether all numbered boxes are ticked');
  assert.equal(w.closeOut, 'OPEN');
  assert.equal(w.state, 'arrived');
  assert.deepEqual(w.closes, []);
  assert.deepEqual(w.sent, [LINE]);
});

test('[1858-6270cd] a dry arrival does not close or push', async (t) => {
  const { w, go, file } = world(t);
  await go(false);
  assert.equal(w.closeOut, 'OPEN');
  assert.deepEqual(w.closes, []);
  assert.deepEqual(w.rows, []);
  assert.deepEqual(w.sent, []);
  assert.equal(fs.existsSync(file), false);
});
