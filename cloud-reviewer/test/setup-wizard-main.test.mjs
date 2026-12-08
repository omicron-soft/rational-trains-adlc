import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PRODUCT } from '../../ci/test/fixtures/product.mjs';
import { ConfigError, loadSettings } from '../../lib/settings.mjs';
import { main } from '../../train/setup/wizard.mjs';

/** @param {string} home @param {string[]} said @param {() => any} [settings] */
const ioOf = (home, said, settings = () => loadSettings({ env: {}, root: null, localDir: null, repoRoot: PRODUCT })) =>
  /** @type {any} */ ({ root: null, home, env: {}, dryRun: false, tty: false, run: () => assert.fail('a command ran'), gh: () => assert.fail('gh was asked'), say: (/** @type {string} */ line) => said.push(line), ask: async () => false, prompt: async () => null, settings });

const STEP = { id: 'deployment', title: 'The deployment', detect: () => ({}), questions: () => [], apply: () => assert.fail('a step was applied') };

// protects: #1234 the refusals before any step, which no other test runs through main(): their exit codes and their one fix
test('#1234 usage is 64; an unreadable answers file, an unknown --only step and a broken setting are refused with 2', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-main-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const error = t.mock.method(console, 'error', () => {});
  assert.equal(await main(['--nope'], { io: ioOf(home, []) }), 64);
  assert.match(String(error.mock.calls[0].arguments[0]), /^usage: node \S*train\/setup\/wizard\.mjs \[--plan\]/);

  const file = path.join(home, 'answers.json');
  fs.writeFileSync(file, '{ not json');
  const unread = [];
  assert.equal(await main(['--answers', file], { io: ioOf(home, unread), steps: [STEP] }), 2);
  assert.deepEqual(unread, [`❌ the answers file ${file} cannot be read as JSON (its text is not shown)`, 'Nothing ran: write it as one JSON object, { "<step>.<question>": <answer> }, then run the wizard again.']);

  const unknown = [];
  assert.equal(await main(['--only', 'deploymnt'], { io: ioOf(home, unknown), steps: [STEP] }), 2);
  assert.equal(unknown[0], '❌ --only deploymnt: no such step; the nearest known one is deployment');
  assert.match(unknown[1], /^Nothing ran: `node \S*train\/setup\/wizard\.mjs --plan` lists every step and question, then run the wizard again\.$/);

  const broken = [];
  const refusing = () => {
    throw new ConfigError('RT_X is not valid\nmore');
  };
  assert.equal(await main([], { io: ioOf(home, broken, refusing), steps: [STEP] }), 2);
  assert.deepEqual(broken, ['❌ the settings: RT_X is not valid', 'Nothing ran: correct that line, then run the wizard again.']);
});
