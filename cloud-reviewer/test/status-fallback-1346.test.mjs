// Imported first: the made-up names and this file's own HOME, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { build } from '../../train/snapshot.mjs';

const AT = '2026-11-01T10:00:00.000Z';
const ROOT = systemRoot();
const OWNER = REPO.split('/')[0];

const product = fs.mkdtempSync(path.join(os.tmpdir(), 'status-1346-'));
fs.mkdirSync(path.join(product, '.git'));
for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(product, 'rational-trains', part), { recursive: true });
fs.writeFileSync(path.join(product, 'rational-trains.env'), `RT_DEPLOYMENT=fallback\nRT_GCP_PROJECT=none\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=fallback\n`);
const env = /** @type {Record<string, string>} */ ({ ...process.env, W: product });
for (const k of ['RT_GCP_PROJECT', 'RT_REPO_OWNER', 'RT_REPO_NAME', 'RT_DEPLOYMENT', 'RT_PRODUCT_ROOT']) delete env[k];

const trains = [{ train_issue: 890, state: 'arrived', state_at: AT, kind: 'standard', short_name: 'Owed', version: '0.8.9', arrived_at: AT }];
const input = (/** @type {string} */ name, /** @type {string} */ value) => ({ train_issue: 890, input: name, value, said_at: AT });
const rows = { trains, cars: [], reviews: [], tests: [], costs: [], gates: [], handbacks: [], steps: [{ step_id: '890:m1', train_issue: 890, status: 'open', title: 'Apply the migration', ts: AT, kind: 'migration' }], inputs: [input('go', 'x'), input('closeout', '#895'), input('manual', 'open'), input('closeout_boxes', '15 boxes, open 3')] };
const state = { by: /** @type {const} */ ('reader'), at: AT, repo: `${OWNER}/fallback`, deployment: 'fallback', rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, inputs: null, inputsAt: null, status: { rows, error: null }, inbox: { rows: [], at: AT, error: null }, productLabel: null, telemetry: null, previous: null };
const stateDir = path.join(/** @type {string} */ (process.env.HOME), '.rational-trains', 'deployments', 'fallback');
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'snapshot.json'), JSON.stringify(build({ trains }, state)));

const skill = (/** @type {string} */ name) => fs.readFileSync(path.join(ROOT, 'skills', name, 'SKILL.md'), 'utf8');
const run = (/** @type {string} */ line) => spawnSync('bash', ['-c', line], { env, cwd: product, encoding: 'utf8' });

// protects: a skill's fallback command broken by a sweep that cannot read prose, the way #1173 broke the `statusTools` import
test('#1346 each skill\'s fallback, run as its SKILL.md writes it, answers with the server\'s own tools', () => {
  const server = run(`echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"depot","arguments":{}}}' | node rational-trains/train/status/mcp-server.mjs`);
  const served = JSON.parse(server.stdout).result.structuredContent;
  assert.deepEqual(served.trains.map((/** @type {any} */ t) => [t.train, t.depot]), [[890, 'open']]);
  const depot = skill('train-depot').match(/^ *(cd "\$W" && node rational-trains\/train\/status\/mcp-server\.mjs --call .+)$/m)?.[1];
  const weekly = skill('train-weekly-report').match(/`(node rational-trains\/train\/status\/mcp-server\.mjs --call [^`]+)`/)?.[1];
  for (const [line, names] of /** @type {const} */ ([[depot, ['depot', 'waiting', 'status']], [weekly, ['status', 'waiting', 'manual_tail']]])) {
    assert.ok(line, 'each skill writes its fallback command');
    const got = run(line);
    assert.equal(got.status, 0, `${line}: ${got.stderr}`);
    const answers = JSON.parse(got.stdout);
    assert.deepEqual(Object.keys(answers), names);
    for (const name of names) assert.equal(answers[name].error, undefined, `${name} answered`);
    if (answers.depot) assert.deepEqual(answers.depot.trains, served.trains);
  }
});

// protects: a refusal printed as an answer with exit 0, or an unknown tool started as a server waiting on stdin
test('#1346 --call: a refusal is its tool\'s error and exit 1; an unknown tool is a usage error, exit 2', () => {
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'status-1346-bare-'));
  const refused = spawnSync(process.execPath, [path.join(ROOT, 'train', 'status', 'mcp-server.mjs'), '--product', bare, '--call', 'status'], { env, encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(JSON.parse(refused.stdout).status.error, /holds no copy of Rational Trains/);
  const unknown = spawnSync(process.execPath, [path.join(ROOT, 'train', 'status', 'mcp-server.mjs'), '--call', 'depot,nope'], { env, encoding: 'utf8' });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /--call: no tool named "nope"/);
});
