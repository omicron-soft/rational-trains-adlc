import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { breakLease, leasesFile, localStore, objectName, release, storeOf, take } from '../../train/lease.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const fresh = () => localStore({ file: path.join(tmp('rt-213-leases-'), 'leases.db') });
const T0 = Date.parse('2026-11-03T12:00:00Z');
const clock = (ms) => () => ms;
const LEASE = path.join(systemRoot(), 'train/lease.mjs');

/** Its exit code and output. @param {string[]} args @param {NodeJS.ProcessEnv} env @returns {Promise<{ code: number | null, out: string }>} */
const run = (args, env) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [LEASE, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });

test('the local store: one create of two wins, a stale replace is 412, a gone object is 404', async () => {
  const store = fresh();
  const name = objectName('1');
  const both = await Promise.all([store.create(name, '{"a":1}'), store.create(name, '{"b":2}')]);
  assert.deepEqual(both.map((w) => w.ok).sort(), [false, true]);
  assert.deepEqual(both.find((w) => !w.ok), { ok: false, status: 412 });
  const first = /** @type {{ ok: true, generation: string }} */ (both.find((w) => w.ok));
  assert.match(first.generation, /^[0-9]+$/);
  const renewed = await store.replace(name, '{"a":2}', first.generation);
  assert.equal(renewed.ok, true);
  assert.deepEqual(await store.replace(name, '{"a":3}', first.generation), { ok: false, status: 412 });
  assert.deepEqual(await store.remove(name, first.generation), { ok: false, status: 412 });
  assert.equal((await store.read(name))?.body, '{"a":2}');
  assert.deepEqual(await store.list('lanes/'), [{ name, generation: /** @type {any} */ (renewed).generation }]);
  assert.deepEqual(await store.remove(name, /** @type {any} */ (renewed).generation), { ok: true, status: 204 });
  assert.deepEqual(await store.remove(name, /** @type {any} */ (renewed).generation), { ok: false, status: 404 });
  assert.equal(await store.read(name), null);

  const cars = [947, 948, 949, 950];
  const results = await Promise.all(cars.map((car) => take({ store, lane: '2', train: 940, car, now: clock(T0), deployment: null })));
  assert.equal(results.filter((r) => r.outcome === 'taken').length, 1);
  assert.equal(results.filter((r) => r.outcome === 'held').length, 3);
});

test('a lane released and taken again never gets a generation it had: the old holder and an old break both miss', async () => {
  const store = fresh();
  const name = objectName('1');
  const a = await take({ store, lane: '1', train: 940, car: 947, now: clock(T0), deployment: null });
  assert.equal(a.outcome, 'taken');
  assert.equal((await release({ store, lane: '1', train: 940, car: 947, deployment: null })).outcome, 'released');
  const b = await take({ store, lane: '1', train: 940, car: 948, now: clock(T0), deployment: null });
  assert.equal(b.outcome, 'taken');
  assert.ok(BigInt(/** @type {string} */ (b.generation)) > BigInt(/** @type {string} */ (a.generation)));
  assert.deepEqual(await store.remove(name, /** @type {string} */ (a.generation)), { ok: false, status: 412 });
  assert.equal((await breakLease({ store, lane: '1', generation: a.generation, deployment: null })).outcome, 'changed');
  assert.equal(JSON.parse(/** @type {any} */ (await store.read(name)).body).car, 948, "the new holder's lease stands");
});

test('a process killed inside a write leaves nothing held: the next take wins at once', async () => {
  const file = path.join(tmp('rt-213-killed-'), 'leases.db');
  const store = localStore({ file });
  const sqlite = JSON.stringify(pathToFileURL(path.join(systemRoot(), 'lib/sqlite.mjs')).href);
  const script = `const { openDatabase } = await import(${sqlite});
const db = openDatabase(${JSON.stringify(file)});
db.exec('BEGIN IMMEDIATE');
db.prepare('INSERT INTO objects (name, body, generation) VALUES (?, ?, ?)').run(${JSON.stringify(objectName('1'))}, '{}', '999');
console.log('held');
setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => child.stdout.on('data', (d) => String(d).includes('held') && resolve(null)));
  const gone = new Promise((resolve) => child.on('exit', resolve));
  child.kill('SIGKILL');
  await gone;
  const started = Date.now();
  const r = await take({ store, lane: '1', train: 940, car: 947, now: clock(T0), deployment: null });
  assert.equal(r.outcome, 'taken');
  assert.ok(Date.now() - started < 2000, 'no wait on a dead lock');
});

test('two lease.mjs take processes racing for one lane: one exit 0, one exit 2', async () => {
  const home = tmp('rt-213-race-home-');
  const { RT_LEASES_OFF: _off, GATE_LEASE_URL: _url, ...rest } = process.env;
  const env = { ...rest, HOME: home, RT_TEST_REAL_HOME: home, RT_GCP_PROJECT: 'none' };
  const codes = (await Promise.all([947, 948].map((car) => run(['take', '--lane', '1', '--train', '940', '--car', String(car)], env)))).map((r) => r.code);
  assert.deepEqual(codes.sort(), [0, 2]);
  assert.ok(fs.existsSync(path.join(home, '.rational-trains/leases.db')));
  const shown = await run(['show'], env);
  assert.equal(shown.code, 0);
  assert.match(shown.out, /lane 1.*: car #94[78] of train #940 until/);
});

test('storeOf: the local store only with Google Cloud off, the stand-in for a local URL, none when leases are off', async () => {
  const home = tmp('rt-213-store-');
  const db = path.join(home, '.rational-trains/leases.db');
  assert.equal(leasesFile({ HOME: home }), db);
  assert.equal(storeOf({ HOME: home, RT_LEASES_OFF: '1', RT_GCP_PROJECT: 'none' }), null);
  assert.ok(storeOf({ HOME: home, RT_GCP_PROJECT: 'example-project' }));
  assert.ok(storeOf({ HOME: home, RT_GCP_PROJECT: 'none', GATE_LEASE_URL: 'http://127.0.0.1:9' }));
  assert.equal(fs.existsSync(db), false, 'neither the bucket nor the stand-in opens the file');
  const local = /** @type {import('../../train/lease.mjs').Store} */ (storeOf({ HOME: home, RT_GCP_PROJECT: 'none' }));
  assert.equal((await local.create(objectName('1'), '{}')).ok, true);
  assert.equal(fs.existsSync(db), true);
});
