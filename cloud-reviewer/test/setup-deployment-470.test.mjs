import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ENV_FILE, loadSettings, parseEnvFile, PRODUCT_FILE } from '../../lib/settings.mjs';
import { choicesOf, main } from '../../train/setup/wizard.mjs';
import { deploymentStep, questions } from '../../train/setup/steps/30-deployment.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { loadConfig } from '../../lib/config.mjs';
import { repoEnv } from '../../train/signal.mjs';

const NO_GCLOUD = { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } };
const KEYS = { claude: 'found', codex: 'missing', deepseek: 'missing', kimi: 'missing', gemini: 'missing', via: { claude: 'the subscription' } };

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-470-'));
  for (const args of [['init', '-q'], ['remote', 'add', 'origin', 'https://github.com/acme/shop-app.git']]) assert.equal(spawnSync('git', ['-C', root, ...args]).status, 0);
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n`);
  return { root, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const factsStep = (id, facts) => ({ id, title: id, detect: () => facts, questions: () => [], apply: () => ({ lines: [], status: 0, commands: [] }) });

async function wizard(root, answers = null) {
  const said = [];
  const io = {
    root,
    home: root,
    env: {},
    dryRun: false,
    tty: false,
    run: (file, args) => {
      const r = file === 'git' ? spawnSync(file, args, { encoding: 'utf8' }) : { status: 0, stdout: '', stderr: '' };
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    gh: () => assert.fail('gh was asked'),
    say: (line) => said.push(line),
    ask: async () => false,
    settings: () => loadSettings({ env: {}, root, localDir: null, repoRoot: root }),
  };
  const argv = [];
  if (answers) {
    const file = path.join(root, '.answers.json');
    fs.writeFileSync(file, JSON.stringify(answers));
    argv.push('--answers', file);
  }
  const status = await main(argv, { io, steps: [factsStep('machine', NO_GCLOUD), factsStep('keys', KEYS), deploymentStep(() => ({ lines: [], status: 0 }))] });
  return { status, text: said.join('\n') };
}

const envOf = (root) => parseEnvFile(fs.readFileSync(path.join(root, ENV_FILE), 'utf8'));
const productOf = (root) => parseEnvFile(fs.readFileSync(path.join(root, PRODUCT_FILE), 'utf8'), PRODUCT_FILE);
const nameOf = (root) => loadSettings({ env: {}, root, localDir: null, repoRoot: root }).resolve('systemName');

// protects: an answers file without the key writes the repository's name into the product file, read back by the loader
test("#470 #1415 the wizard asks the display name, free text, and writes the repository's name into the product file by default", async () => {
  const { root, done } = scratch();
  try {
    const f = deploymentStep().detect({ root, env: {}, run: (file, args) => spawnSync(file, args, { encoding: 'utf8' }), settings: () => loadSettings({ env: {}, root, localDir: null, repoRoot: root }) }, { facts: { machine: NO_GCLOUD, keys: KEYS } });
    const q = questions(f).find((x) => x.id === 'RT_SYSTEM_NAME');
    assert.match(q?.text ?? '', /^The name your trains go by: in the notices to your phone, on the board/);
    assert.equal(q?.default, 'shop-app');
    assert.equal(choicesOf(q), null, 'free text (#590)');
    const { status, text } = await wizard(root, { 'deployment.RT_DEPLOYMENT': 'shop-app' });
    assert.equal(status, 0, text);
    assert.deepEqual([productOf(root).RT_SYSTEM_NAME, envOf(root).RT_SYSTEM_NAME, nameOf(root)?.level], ['shop-app', undefined, 'project']);
    assert.equal(nameOf(root)?.value, 'shop-app');
  } finally {
    done();
  }
});

// protects: an answered name is written as given and a kept one is proposed again; a name no header holds is refused
test('#470 #1415 an answered display name is written into the product file, kept on the next run, and a backtick is refused', async () => {
  const { root, done } = scratch();
  try {
    const { status, text } = await wizard(root, { 'deployment.RT_SYSTEM_NAME': 'Acme Shop' });
    assert.equal(status, 0, text);
    assert.equal(productOf(root).RT_SYSTEM_NAME, 'Acme Shop');
    assert.match(text, /its trains' name Acme Shop/);
    const again = await wizard(root);
    assert.equal(again.status, 0, again.text);
    assert.equal(productOf(root).RT_SYSTEM_NAME, 'Acme Shop', 'kept, not the repository name again');
    const bad = await wizard(root, { 'deployment.RT_SYSTEM_NAME': 'a `b`' });
    assert.notEqual(bad.status, 0, bad.text);
    assert.deepEqual([productOf(root).RT_SYSTEM_NAME, envOf(root).RT_SYSTEM_NAME], ['Acme Shop', undefined]);
  } finally {
    done();
  }
});

// protects: #1415 a machine's own name written over by the product's, or the product's name renamed from one machine's override
test("#1415 a machine that keeps a name of its own: its answer stays in rational-trains.env, over the product's, and the product file keeps its own", async () => {
  const { root, done } = scratch();
  try {
    fs.writeFileSync(path.join(root, PRODUCT_FILE), 'RT_SYSTEM_NAME=Acme Shop\n');
    fs.writeFileSync(path.join(root, ENV_FILE), 'RT_SYSTEM_NAME=Acme Shop here\n', { mode: 0o600 });
    const { status, text } = await wizard(root, { 'deployment.RT_DEPLOYMENT': 'shop-app', 'deployment.RT_SYSTEM_NAME': 'Acme laptop' });
    assert.equal(status, 0, text);
    assert.deepEqual([envOf(root).RT_SYSTEM_NAME, productOf(root).RT_SYSTEM_NAME, nameOf(root)?.level], ['Acme laptop', 'Acme Shop', 'local'], text);
    assert.match(text, /its trains' name Acme laptop, this machine's own, kept in rational-trains\.env over the product's/);
  } finally {
    done();
  }
});

// protects: the push title of a fixture deployment reads the name the wizard wrote
test("#470 a fixture deployment's push title reads its display name", async () => {
  const { root, done } = scratch();
  try {
    assert.equal((await wizard(root, { 'deployment.RT_SYSTEM_NAME': 'Acme Shop' })).status, 0);
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const log = path.join(root, 'curl-args');
    fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ${JSON.stringify(log)}\ncat > /dev/null\n`, { mode: 0o755 });
    const probes = { gcloud: () => null, metadata: () => null };
    const names = repoEnv(() => loadConfig({ env: {}, root, probes, settings: loadSettings({ env: {}, root, repoRoot: root, localDir: null, probes }) }));
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: root, NTFY_TOPIC: 'stand-in-topic-470', RT_NOTIFY_ENV: path.join(root, 'none.env'), ...names };
    const r = spawnSync('bash', [path.join(systemRoot(), 'train/notify.sh')], { input: 'train #470: x', env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.readFileSync(log, 'utf8').split('\n').includes('Title: Acme Shop trains'));
  } finally {
    done();
  }
});
