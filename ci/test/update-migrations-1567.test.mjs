import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ENV_FILE, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { CAR_REVIEWERS_LINE, ledgerFile, MIGRATIONS, migrateText, readLedger } from '../../lib/update-migrations.mjs';
import { migrateMachine, migrateSettings } from '../../train/update-migrate.mjs';

const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const KEY = 'RT_CAR_REVIEWERS';
const PAIR = 'sonnet,codex';
const [FROM, TO] = ['0.7.36', '0.7.37'];
const OTHERS = 'RT_GCP_PROJECT=none\nRT_TIME_ZONE=UTC\n';

/** @param {{ product: string, local: string }} o the product file's and rational-trains.env's text */
function standIn({ product, local }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'update-1567-')));
  const root = path.join(dir, 'checkout');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  fs.mkdirSync(root);
  execFileSync('git', ['init', '-q', root]);
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n`);
  fs.writeFileSync(path.join(root, PRODUCT_FILE), product);
  fs.writeFileSync(path.join(root, ENV_FILE), local);
  const env = () => fs.readFileSync(path.join(root, ENV_FILE), 'utf8');
  const update = () => migrateSettings({ root, from: FROM, to: TO, env: { HOME: home } });
  const read = () => loadSettings({ env: {}, root, repoRoot: root, localDir: null, probes: NO_PROBES }).resolve(KEY);
  return { dir, root, home, env, update, read, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// protects: the entry naming another line or another value than the factory's hand-set one
test('#1567 the 0.7.37 entry takes out the one line, sonnet,codex, and only by the product file', () => {
  const entry = MIGRATIONS.find((m) => m.version === TO);
  assert.ok(entry, 'an entry for the train');
  assert.deepEqual(entry.settings.dropped, [[KEY, PAIR]]);
  assert.deepEqual(CAR_REVIEWERS_LINE, [KEY, PAIR]);
  const file = path.join(os.tmpdir(), ENV_FILE);
  const local = `${KEY}=${PAIR}\nRT_TIME_ZONE=UTC\n`;
  assert.equal(migrateText(local, file, entry.settings, { project: { [KEY]: PAIR } }).text, 'RT_TIME_ZONE=UTC\n');
  for (const project of [{}, { [KEY]: 'sonnet,gemini' }]) assert.equal(migrateText(local, file, entry.settings, { project }).text, local, JSON.stringify(project));
  assert.equal(migrateText(`${KEY}=sonnet\n`, file, entry.settings, { project: { [KEY]: PAIR } }).text, `${KEY}=sonnet\n`, 'another local value is its override');
  assert.equal(migrateText(`${KEY}=${PAIR}\n`, PRODUCT_FILE, entry.settings, { project: { [KEY]: PAIR } }).text, `${KEY}=${PAIR}\n`, 'the product file keeps its own');
});

// protects: the hand-set line outliving the release that ships it, or another installation's own list deleted
test('#1567 the update: a matching product setting takes the local line out, an absent or different one keeps it, every other value stays', () => {
  const cases = [
    { what: 'matching', product: `RT_APP_DIR=.\n${KEY}=${PAIR}\n`, gone: true, level: 'project' },
    { what: 'absent', product: 'RT_APP_DIR=.\n', gone: false, level: 'local' },
    { what: 'different', product: `RT_APP_DIR=.\n${KEY}=sonnet,gemini\n`, gone: false, level: 'local' },
  ];
  for (const { what, product, gone, level } of cases) {
    const local = `${OTHERS}${KEY}=${PAIR}\n`;
    const s = standIn({ product, local });
    try {
      const r = s.update();
      assert.equal(s.env(), gone ? OTHERS : local, what);
      assert.equal(r.steps.some((l) => l.includes(`${TO} ${KEY} removed: ${PRODUCT_FILE} sets the same value`)), gone, `${what}: ${r.steps.join('\n')}`);
      assert.equal(s.read()?.value, PAIR, `${what}: the value read is the same`);
      assert.equal(s.read()?.level, level, what);
      assert.equal(fs.readFileSync(path.join(s.root, PRODUCT_FILE), 'utf8'), product, `${what}: the product file is not written`);
      s.update();
      assert.equal(s.env(), gone ? OTHERS : local, `${what}: a repeat changes nothing`);
    } finally {
      s.done();
    }
  }
});

// protects: the machine step after the merge reading no product value, so the line stays on the machine
test("#1567 the machine step after the merge takes the line out and records it, from the product's root", () => {
  const s = standIn({ product: `${KEY}=${PAIR}\n`, local: `${OTHERS}${KEY}=${PAIR}\n` });
  try {
    const env = { HOME: s.home, RT_PRODUCT_ROOT: s.root };
    const r = migrateMachine({ from: FROM, to: TO, env, run: () => ({ status: 0, stdout: 'done\n', stderr: '' }), list: MIGRATIONS.filter((m) => m.version === TO) });
    assert.equal(s.env(), OTHERS, r.why ?? r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l.startsWith(`${TO} settings: `) && l.includes(`${KEY} removed`)), r.lines.join('\n'));
    const ledger = readLedger(ledgerFile(s.home, null));
    assert.ok(ledger.applied[`${TO} settings`], 'applied once');
    assert.ok(ledger.history.some((h) => h.entry === TO && h.names.includes(KEY)), 'its record, for --restore');
  } finally {
    s.done();
  }
});
