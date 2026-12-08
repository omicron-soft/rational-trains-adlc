import { FAKE } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { releaseArgs } from '../../cloud-reviewer/codex-train.mjs';
import { runAgy } from '../../cloud-reviewer/lib/agy.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { ACTIONS, probes } from '../../train/ops/core/messages.mjs';
import { cronLine } from '../../train/dispatch-cron.mjs';
import { MACHINE } from '../../train/update-migrate.mjs';
import { pushEnv } from '../../train/watchdog.mjs';
import { FIXTURE, fixtureServer } from '../ops-layout.mjs';

const made = [];
const tmp = (/** @type {string} */ prefix) => made[made.push(fs.mkdtempSync(path.join(os.tmpdir(), prefix))) - 1];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

// protects: the layout check's stand-in answers #2091's probe as the hub's server does, so the page it measures keeps Refresh on and #tabRf takes its click
test('[2189-10613b] the layout check\'s server answers the action probe with 204 for each action and 400 for another word: no action reads off, so the Refresh button stays on', async () => {
  const server = await fixtureServer(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));
  try {
    for (const action of Object.keys(ACTIONS)) assert.equal((await fetch(`${server.hub}can-post?action=${action}`, { method: 'POST' })).status, 204, action);
    assert.equal((await fetch(`${server.hub}can-post?action=delete`, { method: 'POST' })).status, 400);
    const answered = await probes((u, i) => fetch(new URL(u, server.hub), i), Object.keys(ACTIONS));
    assert.deepEqual(answered.filter((p) => !p.ok && p.off), [], 'what the page turns off');
  } finally {
    server.close();
  }
  const page = fs.readFileSync(path.join(systemRoot(), 'train', 'ops', 'index.html'), 'utf8');
  assert.match(page, /void probes\(\(u, i\) => fetch\(u, i\), SHOWN\)\.then\(\(all\) => turnOff\(all\.filter\(\(p\) => !p\.ok && p\.off\)\)\);/, 'the page turns off only what its probes read off');
  assert.match(page, /\$\('#tabRf'\)\.disabled = busyNow \|\| !!\(jr && tab\.mode === 'full'\) \|\| OFF\.has\('refresh'\);/, 'Refresh is off only while busy, a full read runs, or its probe read it off');
});

// protects: releaseArgs's four answers, its CRAP under 30 (#2117's --release, #1430)
test('[2189-bfc9d8] releaseArgs: the release PR and the train as numbers, refused for a PR that is not one, a missing train, or a range given beside it', () => {
  assert.deepEqual(releaseArgs({ release: '2200', train: '2098' }), { pr: 2200, train: 2098 });
  for (const release of ['x', '0', '-3', '1.5']) assert.throws(() => releaseArgs({ release, train: '2098' }), new RegExp(`^Error: --release is the release PR's number, not "${release.replace('.', '\\.')}"$`), release);
  assert.throws(() => releaseArgs({ release: '2200' }), /^Error: --release takes --train <the train issue>/);
  assert.throws(() => releaseArgs({ release: '2200', train: '0' }), /^Error: --release takes --train/);
  for (const range of [{ from: 'abc' }, { prs: '1,2' }]) assert.throws(() => releaseArgs({ release: '2200', train: '2098', ...range }), /^Error: --release reads its own range: give neither --from nor --prs$/, JSON.stringify(range));
});

// protects: the push's environment, split out of pushOf for its CRAP (#1430): the repository, the deployment and a system name that reads as one
test('[2189-bfc9d8] pushEnv: the repository\'s owner and name, the deployment and the system\'s name where each is given, the severity always action', () => {
  const base = { PATH: '/bin', RT_REPO_OWNER: 'kept' };
  assert.deepEqual(pushEnv(`${FAKE.repoOwner}/${FAKE.repoName}`, 'second', 'Example Works', base), { PATH: '/bin', RT_REPO_OWNER: FAKE.repoOwner, RT_REPO_NAME: FAKE.repoName, RT_NOTICE_SEVERITY: 'action', RT_DEPLOYMENT: 'second', RT_SYSTEM_NAME: 'Example Works' });
  assert.deepEqual(pushEnv(null, null, null, base), { PATH: '/bin', RT_REPO_OWNER: 'kept', RT_NOTICE_SEVERITY: 'action' });
  for (const name of ['', 'two\nlines', 'a `tick`', 'x'.repeat(101), 7]) assert.equal(pushEnv(null, null, /** @type {any} */ (name), base).RT_SYSTEM_NAME, undefined, JSON.stringify(name));
  assert.equal(pushEnv(null, null, null).PATH, process.env.PATH, 'the process environment by default');
});

function install() {
  const dir = tmp('rt-2189-agy-');
  const bin = path.join(dir, 'agy');
  fs.writeFileSync(bin, '#!/bin/false\n', { mode: 0o555 });
  const credentials = path.join(dir, 'sa.json');
  fs.writeFileSync(credentials, JSON.stringify({ type: 'service_account', project_id: FAKE.project, private_key_id: 'f'.repeat(40), private_key: '' }));
  return { bin, version: '1.5.24', credentials, project: FAKE.project, model: 'gemini-4-neon', effort: 'high' };
}

// protects: every refusal of agy's install checks (checked, #2095), each a FAIL gate before anything is made
test('[2189-bfc9d8] the agy install\'s checks: the model and effort given or the install\'s, each refused by name, then the timeout, the version and the project', async () => {
  const run = (/** @type {object} */ o) => runAgy({ workspace: tmp('rt-2189-ws-'), prompt: 'the task', timeoutMs: 1_800_000, canWrite: () => false, spawn: () => ({ status: 1, stdout: '', stderr: '' }), install: install(), ...o });
  const cases = [
    ['a model that is not a Vertex name', { model: 'Gemini 4' }, /^FAIL \(the model "Gemini 4" is not a Vertex model's name\)$/],
    ['no model anywhere', { install: { ...install(), model: null } }, /^FAIL \(the model "" is not a Vertex model's name\)$/],
    ['an effort it does not know', { model: 'gemini-4-neon', effort: 'max' }, /^FAIL \(the effort "max" is not low, medium, high, xhigh\)$/],
    ['no effort anywhere', { install: { ...install(), effort: null } }, /^FAIL \(the effort "" is not low, medium, high, xhigh\)$/],
    ['a timeout under a second', { timeoutMs: 999 }, /^FAIL \(the timeout 999 ms is not a number of seconds\)$/],
    ['a timeout that is no number', { timeoutMs: Number.NaN }, /^FAIL \(the timeout NaN ms is not a number of seconds\)$/],
    ['no version', { install: { ...install(), version: null } }, /^FAIL \(RT_AGY_VERSION is not set/],
    ['no project', { install: { ...install(), project: null } }, /^FAIL \(no Google Cloud project for Vertex/],
    ['every check passed, the copy of a folder with no commit refused next', {}, /^FAIL \(Command failed: git ls-tree /],
  ];
  for (const [name, o, gate] of cases) assert.match((await run(o)).gate, gate, name);
});

/** @param {{ crontab?: { status: number, stdout?: string, stderr?: string }, list?: string }} o */
function stub({ crontab = { status: 0, stdout: '' }, list = '' } = {}) {
  const calls = [];
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    calls.push([cmd, ...args]);
    if (args[0] === '-l') return { stdout: '', stderr: '', ...crontab };
    if (args.includes('list')) return { status: 0, stdout: list, stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

// protects: every answer of the update's dispatcher-lock step (dispatcherLock, #2094), its CRAP under 30 (#1430)
test('[2189-bfc9d8] the dispatcher-lock step: an unread schedule, no scheduled worktree, a lock made, and a dry run that finds one or would make one', () => {
  const was = process.env.RT_PLATFORM_STANDIN;
  process.env.RT_PLATFORM_STANDIN = 'linux';
  try {
    const home = tmp('rt-2189-home-');
    const root = tmp('rt-2189-root-');
    const wt = path.join(tmp('rt-2189-wt-'), 'dispatcher');
    fs.mkdirSync(wt);
    const env = { RT_PRODUCT_ROOT: root, DISPATCH_WORKTREE: wt };
    const line = `${cronLine({ worktree: wt, cronLog: path.join(home, 'cron.log'), deployment: null })}\n`;
    const step = (/** @type {ReturnType<typeof stub>} */ s, o = {}) => MACHINE['dispatcher-lock']({ home, deployment: null, env, run: s.run, ...o });

    const unread = stub({ crontab: { status: 1, stderr: 'crontab: permission denied' } });
    assert.match(step(unread, { env: { ...env, DISPATCH_CRONTAB: '/stand/in/crontab' } }), /^the dispatcher's worktree not locked: the schedule could not be read \(crontab -l failed \(crontab: permission denied\)\); dispatch\.sh --install locks it$/);
    assert.deepEqual(unread.calls[0], ['/stand/in/crontab', '-l']);

    const none = stub();
    assert.equal(step(none), `no scheduled dispatcher worktree at ${wt}: nothing locked`);
    assert.deepEqual(none.calls[0], ['crontab', '-l']);
    assert.equal(step(stub({ crontab: { status: 0, stdout: line } }), { env: { ...env, DISPATCH_WORKTREE: path.join(wt, 'gone') } }), `no scheduled dispatcher worktree at ${path.join(wt, 'gone')}: nothing locked`);

    const lock = stub({ crontab: { status: 0, stdout: line }, list: `worktree ${wt}\nHEAD ${'a'.repeat(40)}\ndetached\n` });
    assert.match(step(lock), /^locked the dispatcher's worktree against removal: git worktree remove refuses it/);
    assert.ok(lock.calls.some((c) => c.includes('lock') && c.at(-1) === wt), 'git worktree lock ran');

    const held = stub({ crontab: { status: 0, stdout: line }, list: `worktree ${wt}\nHEAD ${'a'.repeat(40)}\nlocked a person's reason\n` });
    assert.equal(step(held, { dry: true }), `the dispatcher's worktree ${wt} is locked already: left as it is`);
    const free = stub({ crontab: { status: 0, stdout: line }, list: `worktree ${wt}\nHEAD ${'a'.repeat(40)}\n` });
    assert.equal(step(free, { dry: true }), `would lock the dispatcher's worktree ${wt} against removal`);
    for (const s of [held, free]) assert.ok(!s.calls.some((c) => c.includes('lock')), 'a dry run locks nothing');
  } finally {
    if (was === undefined) delete process.env.RT_PLATFORM_STANDIN;
    else process.env.RT_PLATFORM_STANDIN = was;
  }
});
