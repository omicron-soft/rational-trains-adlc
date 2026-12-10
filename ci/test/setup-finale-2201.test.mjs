// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REGISTRY } from '../../lib/settings.mjs';
import { proofStep } from '../../train/setup/steps/95-proof.mjs';
import { main } from '../../train/setup/wizard.mjs';

const VALUES = { repoOwner: 'example-owner', repoName: 'example-repo', project: 'none', boardNumber: 'none' };
/** @type {any} */
const SETTINGS = { get: (/** @type {string} */ k) => VALUES[/** @type {keyof typeof VALUES} */ (k)] ?? null, entry: (/** @type {string} */ k) => REGISTRY.find((e) => e.key === k), atLevel: () => null };

/** A product root holding a copy of the system; every command and GitHub read refused. @param {import('node:test').TestContext} t */
function standIn(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-finale-2201-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'rational-trains', 'train'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rational-trains', 'train', 'dispatch.sh'), '');
  /** @type {string[]} */
  const said = [];
  const io = {
    root,
    home: root,
    env: {},
    dryRun: false,
    tty: false,
    run: () => ({ status: 1, stdout: 'not in this test', stderr: '' }),
    gh: () => {
      throw new Error('no GitHub in this test');
    },
    say: (/** @type {string} */ line) => said.push(line),
    ask: async () => false,
    settings: () => SETTINGS,
  };
  return { io: /** @type {any} */ (io), text: () => said.join('\n') };
}

/** The trains' records with the proof train in `state`, or none. @param {string | null} state */
const journal = (state) => (/** @type {string} */ sql) => (state && sql.includes('trains_latest') ? [{ train_issue: 42, state, version: '0.5.4' }] : []);

/** @param {string[]} bad */
const checkStepOf = (bad) => ({ id: 'check', title: 'The check', detect: () => ({}), questions: () => [], apply: () => ({ lines: bad.map((text) => ({ mark: '❌', text })), status: bad.length ? 1 : 0, commands: [] }) });

const finales = (/** @type {string} */ text) => text.match(/🎉 Congratulations/g)?.length ?? 0;

test('[2201-f93d20] a green check with the proof train filed but not arrived prints the "installed and checked" finale', async (t) => {
  const s = standIn(t);
  assert.equal(await main(['--only', 'proof'], { io: s.io, steps: [proofStep({ read: journal('running'), check: async () => [] })] }), 1);
  const text = s.text();
  assert.match(text, /⏳ not proved yet/);
  assert.match(text, /🎉 Congratulations: Rational Trains is installed and checked\. The proof train 42 still rides: `node \S+wizard\.mjs --only proof` says it proved once it arrives/);
  assert.equal(finales(text), 1, text);
  assert.match(text, /Enjoy building!\nWatch it: /, 'the finale, then the watch block the reading ends with (#1181)');
  assert.match(text, /^installed and checked, the proof still to come: 1 left, below$/m, 'the round said in place of "not finished"');
});

test('[2201-e27328] the train\'s arrival prints the "proved" finale once, never twice', async (t) => {
  const s = standIn(t);
  assert.equal(await main(['--only', 'proof'], { io: s.io, steps: [proofStep({ read: journal('arrived'), check: async () => [] })] }), 0);
  const text = s.text();
  assert.match(text, /🎉 Congratulations: Rational Trains is installed and proved\. Train 42 arrived, version 0\.5\.4 released/);
  assert.equal(finales(text), 1, text);
  assert.equal(text.match(/Enjoy building!/g)?.length, 1, text);
  assert.doesNotMatch(text, /installed and checked|still rides|Watch it/);

  const again = standIn(t);
  const ticked = (/** @type {string} */ sql) => (sql.includes('train_inputs') ? [{ input: 'go', value: 'xxxxxx', said_at: '2026-12-08T09:00:00Z' }] : journal('draft')(sql));
  assert.equal(await main(['--only', 'proof', '--yes', 'proof.ready'], { io: again.io, steps: [proofStep({ read: ticked, check: async () => [] })] }), 1);
  assert.match(again.text(), /proof\.ready[^\n]*\n\s+❌ failed[\s\S]*the train: still a draft/, 'the step read again after its command');
  assert.equal(finales(again.text()), 1, again.text());
});

test('[2201-b543b7] a red check prints no finale and names the red item, saying what to do', async (t) => {
  const inRun = standIn(t);
  const steps = [/** @type {any} */ (checkStepOf(['gh logged in: `gh auth login` signs gh in, then run the check again'])), proofStep({ read: journal(null) })];
  assert.equal(await main([], { io: inRun.io, steps }), 1);
  assert.match(inRun.text(), /➖ not offered while the check reports a ❌ \(gh logged in\), so no finale yet: the check above says what fixes each; run the wizard again once it reads green/);
  assert.equal(finales(inRun.text()), 0, inRun.text());

  const alone = standIn(t);
  assert.equal(await main(['--only', 'proof'], { io: alone.io, steps: [proofStep({ read: journal('running'), check: async () => [{ label: 'the Claude Code folder trust' }, { label: 'the billing views' }] })] }), 0);
  assert.match(alone.text(), /not offered while the check reports a ❌ \(the Claude Code folder trust; the billing views\), so no finale yet: `node \S+wizard\.mjs --only check` says what fixes each, then `node \S+wizard\.mjs --only proof` again/);
  assert.equal(finales(alone.text()), 0, alone.text());
  assert.doesNotMatch(alone.text(), /Enjoy building!/);
});

test('[2201-0de679] a quick start with its defaults ends with a finale', async (t) => {
  const s = standIn(t);
  assert.equal(await main(['--quick'], { io: s.io, steps: [/** @type {any} */ (checkStepOf([])), proofStep({ read: journal(null) })] }), 1);
  const text = s.text();
  assert.match(text, /not run: it waits for your yes \(--yes proof\.file\)/, 'the proof car still waits for the yes');
  assert.match(text, /🎉 Congratulations: Rational Trains is installed and checked\n/);
  assert.equal(finales(text), 1, text);
  assert.match(text, /Enjoy building!/);
});
