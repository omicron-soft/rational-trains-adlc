import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FAKE } from '../../lib/test-names.mjs';
import { ConfigError, loadSettings, MACHINE_DIR, REGISTRY } from '../../lib/settings.mjs';
import { loadConfig } from '../../lib/config.mjs';
import { breakLease, deploymentOf, gcsStore, laneOf, leaseBody, leases, main as leaseMain, objectName, releaseCar, syncLeases, take } from '../../train/lease.mjs';
import { startFakeGcs } from './fake-gcs.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const GATE = path.join(systemRoot(), 'train/gate.sh');
const BUCKET = `${FAKE.project}-train-locks`;
const MIN = 60_000;
const T0 = Date.parse('2026-10-25T12:00:00Z');
const clock = (ms) => () => ms;
const B = 'rational-delivery';

async function withStore(fn) {
  const fake = await startFakeGcs({ bucket: BUCKET });
  try {
    return await fn({ fake, store: gcsStore({ bucket: BUCKET, base: fake.url }) });
  } finally {
    fake.close();
  }
}

function sandbox({ envFile = null, dispatchEnv = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deployment-1635-'));
  const checkout = path.join(dir, 'checkout');
  const local = path.join(dir, 'home', '.config', MACHINE_DIR);
  fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
  fs.mkdirSync(local, { recursive: true });
  if (envFile != null) fs.writeFileSync(path.join(checkout, 'rational-trains.env'), envFile);
  if (dispatchEnv != null) fs.writeFileSync(path.join(local, 'dispatch.env'), dispatchEnv);
  return { checkout, local, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function quietly(fn) {
  const out = [];
  const write = process.stdout.write;
  const werr = process.stderr.write;
  process.stdout.write = (s) => (out.push(String(s)), true);
  process.stderr.write = (s) => (out.push(String(s)), true);
  try {
    return { value: await fn(), text: out.join('') };
  } finally {
    process.stdout.write = write;
    process.stderr.write = werr;
  }
}

async function withDeployment(value, fn) {
  const was = process.env.RT_DEPLOYMENT;
  if (value === undefined) delete process.env.RT_DEPLOYMENT;
  else process.env.RT_DEPLOYMENT = value;
  try {
    return await fn();
  } finally {
    if (was === undefined) delete process.env.RT_DEPLOYMENT;
    else process.env.RT_DEPLOYMENT = was;
  }
}

// protects: [2085-da582c] the first deployment's line of config.mjs --show, in the words that name no product
test('#1635: RT_DEPLOYMENT is a registered setting, an invalid value refused by name', () => {
  const entry = REGISTRY.find((e) => e.variable === 'RT_DEPLOYMENT');
  assert.ok(entry, 'registered');
  assert.deepEqual([entry.key, [...entry.levels], entry.checkoutOnly], ['deployment', ['local'], true]);
  assert.ok(entry.readers.includes('rational-trains/lib/config.mjs') && entry.readers.includes('rational-trains/train/lease.mjs'));

  const s = sandbox();
  try {
    const settings = (env) => loadSettings({ env, root: s.checkout, repoRoot: s.checkout, localDir: s.local });
    assert.equal(settings({}).get('deployment'), null, 'unset: the first deployment');
    for (const good of ['rational-delivery', 'rational-trains', 'b', 'x2']) assert.equal(settings({ RT_DEPLOYMENT: good }).get('deployment'), good, good);
    for (const bad of ['Rational', 'a/b', '../x', 'rational_delivery', '-x', 'x-', '1st', 'a b', 'x'.repeat(41)]) {
      assert.throws(() => settings({ RT_DEPLOYMENT: bad }).get('deployment'), (e) => e instanceof ConfigError && /\(RT_DEPLOYMENT\) is not a deployment's short name/.test(e.message), bad);
      assert.throws(() => deploymentOf({ RT_DEPLOYMENT: bad, HOME: path.dirname(path.dirname(s.local)) }), /\(RT_DEPLOYMENT\)/, `lease.mjs: ${bad}`);
    }
    assert.equal(loadConfig({ env: {}, root: s.checkout }).deployment, null);
    assert.equal(loadConfig({ env: { RT_DEPLOYMENT: B }, root: s.checkout }).sourceOf('deployment'), 'RT_DEPLOYMENT in the environment');
    const show = (extra) => spawnSync(process.execPath, [path.join(systemRoot(), 'lib/config.mjs'), '--show'], { env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'RT_DEPLOYMENT')), ...extra }, encoding: 'utf8', timeout: 60_000 });
    assert.match(show({}).stdout, /^RT_DEPLOYMENT +\(not set: the first deployment, the first product's; its lane leases where they always were\)$/m);
    assert.match(show({ RT_DEPLOYMENT: B }).stdout, /^RT_DEPLOYMENT +rational-delivery +from RT_DEPLOYMENT in the environment$/m);
  } finally {
    s.done();
  }

  const file = sandbox({ envFile: `RT_DEPLOYMENT=${B}\n` });
  try {
    const settings = loadSettings({ env: {}, root: file.checkout, repoRoot: file.checkout, localDir: file.local });
    assert.equal(settings.get('deployment'), B, "from the checkout's rational-trains.env");
  } finally {
    file.done();
  }

  const badFile = sandbox({ envFile: 'RT_DEPLOYMENT=Not/A/Slug\n' });
  try {
    assert.throws(() => loadSettings({ env: {}, root: badFile.checkout, repoRoot: badFile.checkout, localDir: badFile.local }).get('deployment'), /rational-trains\.env, line 1: .*\(RT_DEPLOYMENT\) is not a deployment's short name/);
  } finally {
    badFile.done();
  }

  const machine = sandbox({ dispatchEnv: `RT_DEPLOYMENT=${B}\n` });
  try {
    assert.throws(() => loadSettings({ env: {}, root: machine.checkout, repoRoot: machine.checkout, localDir: machine.local }).get('deployment'), /dispatch\.env, line 1: RT_DEPLOYMENT is .*only rational-trains\.env at the checkout's root \(or the environment\) may set it/);
    fs.writeFileSync(path.join(machine.local, 'dispatch.env'), 'RT_DEPLOYMENT=\n');
    assert.equal(loadSettings({ env: {}, root: machine.checkout, repoRoot: machine.checkout, localDir: machine.local }).get('deployment'), null);
  } finally {
    machine.done();
  }
});

test('#1635: unset, every lease name and body is what it was; set, the deployment has its own', async () => {
  assert.equal(objectName('1'), 'lanes/1.json');
  assert.equal(objectName('1', null), 'lanes/1.json');
  assert.equal(objectName('1', B), 'lanes/rational-delivery/1.json');
  assert.throws(() => objectName('1', '../x'), /a deployment is a short name/);
  assert.deepEqual(laneOf('lanes/1.json'), { lane: '1', deployment: null });
  assert.deepEqual(laneOf('lanes/rational-delivery/2.json'), { lane: '2', deployment: B });
  assert.equal(laneOf('lanes/a/b/3.json'), null, 'deeper than one folder: no lane');
  assert.equal(laneOf('lanes/Not_A_Name/3.json'), null);

  const before = leaseBody({ lane: '1', train: 940, car: 947, holder: 'h', nowMs: T0, ttlMs: 60 * MIN });
  assert.deepEqual(Object.keys(before), ['lease_id', 'lane', 'train', 'car', 'holder', 'taken_at', 'renewed_at', 'expires_at', 'ttl_s']);
  assert.equal(JSON.stringify(before), `{"lease_id":"940-947-1-${T0}","lane":"1","train":940,"car":947,"holder":"h","taken_at":"2026-10-25T12:00:00.000Z","renewed_at":"2026-10-25T12:00:00.000Z","expires_at":"2026-10-25T13:00:00.000Z","ttl_s":3600}`);
  const theirs = leaseBody({ lane: '1', train: 940, car: 947, holder: 'h', nowMs: T0, ttlMs: 60 * MIN, deployment: B });
  assert.deepEqual([theirs.lease_id, theirs.deployment], [`${B}-940-947-1-${T0}`, B]);

  await withStore(async ({ store, fake }) => {
    await withDeployment(undefined, async () => {
      const r = await take({ store, lane: '1', train: 940, car: 947, ttlMs: 60 * MIN, now: clock(T0), holder: 'h' });
      assert.equal(r.outcome, 'taken');
    });
    const objects = (await fake.state()).objects;
    assert.deepEqual(Object.keys(objects), ['lanes/1.json']);
    assert.equal(objects['lanes/1.json'].body, JSON.stringify(before), 'byte for byte');
    const { value: code } = await quietly(() => withDeployment(B, () => leaseMain(['take', '--lane', '1', '--train', '12', '--car', '34'], { store, now: clock(T0) })));
    assert.equal(code, 0);
    assert.deepEqual(Object.keys((await fake.state()).objects).sort(), ['lanes/1.json', 'lanes/rational-delivery/1.json']);
    assert.equal(JSON.parse((await fake.state()).objects['lanes/rational-delivery/1.json'].body).deployment, B);
  });
});

test('#1635: a gate of deployment B GOes on lane 1 while the first deployment holds lane 1', async () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-1635-'));
  for (const [name, body] of [['nproc', 'echo 8'], ['pgrep', 'exit 1'], ['sleep', 'exit 0']]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_') && !k.startsWith('BQ_TRAP') && k !== 'RT_DEPLOYMENT'));
  const fake = await startFakeGcs({ bucket: BUCKET });
  const gate = (args, env) =>
    new Promise((resolve) => {
      const c = spawn('bash', [GATE, ...args], { env });
      let stdout = '';
      c.stdout.on('data', (d) => (stdout += d));
      c.stderr.on('data', () => {});
      c.on('close', (status) => resolve({ status, stdout, last: stdout.trim().split('\n').at(-1) }));
    });
  try {
    const env = { ...base, PATH: `${bin}:${process.env.PATH}`, GATE_NO_BOARD: '1', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50', GATE_LOADAVG: '0.5 0.5 0.5', GATE_LEASE_URL: fake.url };
    const first = await gate(['--train', '940', '--car', '947', '--lane', '1'], env);
    assert.deepEqual([first.status, first.last], [0, 'GATE: GO'], first.stdout);
    const second = await gate(['--train', '12', '--car', '34', '--lane', '1'], { ...env, RT_DEPLOYMENT: B });
    assert.deepEqual([second.status, second.last], [0, 'GATE: GO'], second.stdout);
    assert.match(second.stdout, /^lease: lane 1 taken for car #34 of train #12 until /m);
    const objects = (await fake.state()).objects;
    assert.deepEqual(Object.keys(objects).sort(), ['lanes/1.json', 'lanes/rational-delivery/1.json']);
    assert.equal(JSON.parse(objects['lanes/1.json'].body).car, 947, "the first deployment's lease untouched");
    const waits = await gate(['--train', '940', '--car', '948', '--lane', '1'], env);
    assert.equal(waits.status, 2, waits.stdout);
    assert.match(waits.last, /^GATE: WAIT \(lane 1 is held by car #947 of train #940 until /);
    const waitsB = await gate(['--train', '12', '--car', '35', '--lane', '1'], { ...env, RT_DEPLOYMENT: B });
    assert.equal(waitsB.status, 2, waitsB.stdout);
    assert.match(waitsB.last, /^GATE: WAIT \(lane 1 is held by car #34 of train #12 until /);
    const bad = await gate(['--train', '12', '--car', '36', '--lane', '2'], { ...env, RT_DEPLOYMENT: 'Not/A/Slug' });
    assert.equal(bad.status, 2, bad.stdout);
    assert.match(bad.stdout, /^lease: unreadable \(.*\(RT_DEPLOYMENT\) is not a deployment's short name/m);
    assert.equal(bad.last, 'GATE: WAIT (lane lease unreadable: run the gate again in 5 minutes or more)');
    assert.deepEqual(Object.keys((await fake.state()).objects).sort(), ['lanes/1.json', 'lanes/rational-delivery/1.json'], 'nothing taken for it');
  } finally {
    fake.close();
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test('#1635: show lists both deployments; sync, car end and break keep to their own', async () => {
  await withStore(async ({ store, fake }) => {
    for (const deployment of [null, B]) {
      for (const [lane, car] of [['1', 947], ['2', 948]]) await take({ store, lane, train: 940, car, ttlMs: 60 * MIN, now: clock(T0), holder: 'h', deployment });
    }
    const all = await leases({ store });
    assert.deepEqual(all.map((l) => [l.deployment, l.lane, l.lease?.car]), [[null, '1', 947], [null, '2', 948], [B, '1', 947], [B, '2', 948]]);

    const shown = await quietly(() => withDeployment(undefined, () => leaseMain(['show'], { store, now: clock(T0 + MIN) })));
    assert.equal(shown.value, 0);
    assert.match(shown.text, /^lease: lane 1: car #947 of train #940 until .+ \(generation \d+\)$/m);
    assert.match(shown.text, /^lease: lane 1 \(deployment rational-delivery\): car #947 of train #940 until .+ \(generation \d+\)$/m);
    assert.match(shown.text, /^lease: lane 2 \(deployment rational-delivery\): car #948 /m);
    assert.equal(shown.text.trim().split('\n').length, 4);

    const bodyOf = async (name) => (await fake.state()).objects[name]?.body ?? null;
    const theirs = await bodyOf('lanes/rational-delivery/2.json');
    const r = await syncLeases({ store, train: 940, statuses: { 947: 'Done', 948: 'In Progress' }, ttlMs: 60 * MIN, now: clock(T0 + 5 * MIN), deployment: null });
    assert.deepEqual(r.lines, ['lane 1: released (car #947 is Done)', 'lane 2: renewed for car #948 until 2026-10-25 13:05 UTC']);
    assert.equal(await bodyOf('lanes/1.json'), null);
    assert.notEqual(await bodyOf('lanes/rational-delivery/1.json'), null, "B's car 947 keeps its lane");
    assert.equal(await bodyOf('lanes/rational-delivery/2.json'), theirs, "B's lease not renewed by the first deployment's beat");

    const ended = await releaseCar({ store, train: 940, car: 948, deployment: B });
    assert.deepEqual(ended.map((d) => [d.lane, d.outcome]), [['2', 'released']]);
    assert.notEqual(await bodyOf('lanes/2.json'), null, "the first deployment's car 948 keeps its lane");

    const broken = await quietly(() => withDeployment(B, () => leaseMain(['break', '--lane', '1'], { store, now: clock(T0) })));
    assert.equal(broken.value, 0, broken.text);
    assert.deepEqual(Object.keys((await fake.state()).objects), ['lanes/2.json'], "only the first deployment's lane 2 is left");
    assert.equal((await breakLease({ store, lane: '1', deployment: B })).outcome, 'gone');
  });
});
