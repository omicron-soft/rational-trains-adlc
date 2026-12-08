import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { arrivalStep, closeOutChild } from '../../train/arrival.mjs';

const TRAIN = { number: 50, state: 'arrived', kind: 'standard', shortName: 'Proof Train', version: '0.5.26', cars: [] };

// protects: the closer runs as its own process on the one train, and its lines or its failure come back
test('#1858 closeOutChild runs close-out-close.mjs --train N and reads its exit', async () => {
  const calls = [];
  const ok = (r) => (cmd, argv) => (calls.push([cmd, ...argv]), r);
  const done = await closeOutChild({ train: 50 }, { run: ok({ status: 0, stdout: '== #51: closed; train #50: arrived -> closed\n', stderr: '' }) });
  assert.deepEqual(done, { lines: ['== #51: closed; train #50: arrived -> closed'] });
  assert.equal(calls[0][0], process.execPath);
  assert.equal(path.basename(calls[0][1]), 'close-out-close.mjs');
  assert.deepEqual(calls[0].slice(2), ['--train', '50']);
  await assert.rejects(closeOutChild({ train: 50 }, { run: ok({ status: 1, stdout: '!! #51: not closed (HTTP 502)\n', stderr: '' }) }), /--train 50 exited 1: !! #51: not closed \(HTTP 502\)/);
  await assert.rejects(closeOutChild({ train: 50 }, { run: ok({ status: null, signal: 'SIGTERM', error: new Error('spawnSync node ETIMEDOUT'), stdout: '', stderr: '' }) }), /ETIMEDOUT: no output/);
});

// protects: no closer passed (a test, a dry run) closes nothing; a passed one is asked only for a train with no manual step
test('#1858 arrivalStep asks the closer only when one is passed and the reading is false', async (t) => {
  const asked = [];
  const closeOut = async ({ train }) => (asked.push(train), { lines: ['== #51: closed'] });
  const step = (manual, o = {}) => arrivalStep([TRAIN], { manualImpl: async () => manual, cars: () => null, ...o });
  assert.deepEqual(await step(false, { closeOut }), ['#50 arrives: --post pushes, once: 🏁 #50 🚅 Proof Train arrived · v0.5.26.0 live'], 'a dry run');
  assert.deepEqual(asked, []);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arrival-child-1858-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'signal.json');
  const posted = await arrivalStep([TRAIN], { post: true, file, notify: () => true, manualImpl: async () => false, cars: () => null });
  assert.ok(!posted.some((w) => w.includes('close-out')), 'no closer passed');
  const closed = await arrivalStep([{ ...TRAIN, number: 52 }], { post: true, file, notify: () => true, manualImpl: async () => false, cars: () => null, closeOut });
  assert.ok(closed.includes('#52 arrived with no manual step, its close-out: == #51: closed'), closed.join('\n'));
  assert.deepEqual(asked, [52]);
});
