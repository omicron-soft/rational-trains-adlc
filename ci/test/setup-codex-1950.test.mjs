import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ENV_FILE, loadSettings, PRODUCT_FILE, stateFolder } from '../../lib/settings.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { KEPT_ANSWERS, main as wizard } from '../../train/setup/wizard.mjs';

const MACHINE = { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } };
const factsStep = (id, facts) => ({ id, title: id, detect: () => facts, questions: () => [], apply: () => ({ lines: [], status: 0 }) });

function installation(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-codex-1950-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  Object.assign(env, { HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'no-config') });
  const git = (...args) => {
    const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    return r;
  };
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/example-owner/example-app.git');
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n`);
  fs.writeFileSync(path.join(root, PRODUCT_FILE), 'RT_PRODUCT_DOC=none\nRT_PRINCIPLES_DOC=none\n');
  const settings = () => loadSettings({ env: {}, root, localDir: null, repoRoot: root, probes: { metadata: () => null, gcloud: () => null } });
  async function round({ available = false, planLogin = true, tty = false, answer = 'no', argv = [] } = {}) {
    const said = [];
    let codexAsked = 0;
    let prompts = 0;
    const keys = {
      claude: 'found', codex: available ? 'found' : 'missing', deepseek: 'missing', kimi: 'missing', gemini: 'missing',
      via: { claude: 'the subscription', ...(available ? { codex: 'the Codex login' } : {}) },
    };
    const io = {
      root, home: root, env: {}, dryRun: false, tty,
      run: (file, args) => {
        if (file === 'git') {
          const r = spawnSync(file, args, { encoding: 'utf8', env });
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        }
        assert.equal(file, 'codex', 'no account or cloud tool may run');
        assert.deepEqual(args, ['login', 'status']);
        return { status: 0, stdout: planLogin ? 'Logged in using ChatGPT\n' : 'Logged in using an API key\n', stderr: '' };
      },
      gh: () => assert.fail('no GitHub request may run'),
      say: (line) => said.push(line), ask: async () => true,
      prompt: async () => {
        assert.ok(prompts++ < 20, `the conversation did not advance: ${said.slice(-5).join('\n')}`);
        if (said.slice(-4).some((line) => line.startsWith('Add Codex as a reviewer:'))) {
          codexAsked += 1;
          return answer;
        }
        return '';
      },
      settings,
    };
    const steps = [factsStep('machine', MACHINE), factsStep('keys', keys), deploymentStep(() => ({ lines: [], status: 0 }))];
    const status = await wizard(['--quick', ...argv], { io, steps });
    return { status, said: said.join('\n'), codexAsked, report: argv.includes('--json') ? JSON.parse(said.at(-1)) : null };
  }
  const reviewers = () => ['carReviewers', 'closeoutReviewers'].map((key) => settings().get(key).split(',').map((name) => name.trim()));
  const assertOff = () => assert.ok(reviewers().every((names) => !names.includes('codex')), 'Codex stays off in both reviewer lists');
  const assertFinished = (result) => {
    assert.equal(result.status, 0, result.said);
    assert.ok(!fs.existsSync(path.join(stateFolder(root, settings().get('deployment')), KEPT_ANSWERS)), 'a finished installation has no unfinished answers to remember its choice');
  };
  return { root, round, reviewers, assertOff, assertFinished };
}

test('[1950-1a07dc] installing Codex after a completed quick start asks the Codex question on the next quick start', async (t) => {
  const p = installation(t);
  const first = await p.round({ tty: true });
  p.assertFinished(first);
  assert.equal(first.codexAsked, 0, 'unavailable Codex was never offered');
  p.assertOff();
  const next = await p.round({ available: true, tty: true, answer: 'yes' });
  p.assertFinished(next);
  assert.equal(next.codexAsked, 1, 'a completed install is not evidence that the person declined Codex');
  assert.ok(p.reviewers().every((names) => names.includes('codex')), 'the explicit yes enables both reviewer roles');
});

test('[1950-1a07dc] an unattended rerun with newly available Codex leaves its first offer pending for an interactive rerun', async (t) => {
  const p = installation(t);
  p.assertFinished(await p.round());
  await p.round({ available: true });
  p.assertOff();
  const planned = await p.round({ available: true, argv: ['--plan', '--json'] });
  assert.equal(planned.status, 0, planned.said);
  const question = planned.report.steps.find((s) => s.id === 'deployment').questions.find((q) => q.name === 'deployment.codex');
  assert.ok(question, 'an unavailable or unasked question must not be recorded as declined');
  assert.equal(question.current, undefined, 'the first Codex offer requires an explicit answer');
  const next = await p.round({ available: true, tty: true, answer: 'no' });
  p.assertFinished(next);
  assert.equal(next.codexAsked, 1);
  p.assertOff();
});

for (const planLogin of [false, true]) {
  test(`[1950-1a07dc] an explicit no ${planLogin ? 'against' : 'matching'} the default survives completion and later interactive and unattended quick starts`, async (t) => {
    const p = installation(t);
    const declined = await p.round({ available: true, planLogin, tty: true, answer: 'no' });
    p.assertFinished(declined);
    assert.equal(declined.codexAsked, 1);
    p.assertOff();
    const interactive = await p.round({ available: true, tty: true });
    p.assertFinished(interactive);
    assert.equal(interactive.codexAsked, 0, 'a recorded no is kept without asking again');
    p.assertOff();
    p.assertFinished(await p.round({ available: true }));
    p.assertOff();
  });
}

test('[1950-1a07dc] an explicit yes matching the ChatGPT-plan default survives completed-install reruns', async (t) => {
  const p = installation(t);
  const accepted = await p.round({ available: true, tty: true, answer: 'yes' });
  p.assertFinished(accepted);
  assert.equal(accepted.codexAsked, 1);
  const next = await p.round({ available: true, tty: true });
  p.assertFinished(next);
  assert.equal(next.codexAsked, 0);
  p.assertFinished(await p.round({ available: true }));
  assert.ok(p.reviewers().every((names) => names.includes('codex')));
});
