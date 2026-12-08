// @ts-check

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { dispatcherCheckout, formatLine, productVersionFile, readVersions, runningTrain, systemCheckout, tickAfter } from '../../train/watch/rt-version.mjs';
import { releaseThrough, unsetRelease } from './release-facts.mjs';
import { SYSTEM_FOLDER, systemPrefix } from '../../lib/system-root.mjs';

const TAG = '# #706 train dispatcher';
/** The world is a product holding the system as a folder, whatever layout runs the test. */
const FOLDER = `${SYSTEM_FOLDER}/`;
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function world({ rtVersion = /** @type {string | null} */ (null), versionFile = 'VERSION' } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-version-'));
  const origin = path.join(base, 'origin.git');
  const seed = path.join(base, 'seed');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  const commit = (/** @type {string} */ version) => {
    fs.mkdirSync(path.dirname(path.join(seed, versionFile)), { recursive: true });
    fs.writeFileSync(path.join(seed, versionFile), `${version}\n`);
    if (rtVersion) {
      fs.mkdirSync(path.join(seed, FOLDER), { recursive: true });
      fs.writeFileSync(path.join(seed, `${FOLDER}VERSION`), `${rtVersion}\n`);
    }
    git(seed, 'add', '-A');
    git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', version);
    git(seed, 'push', '-q', origin, 'main');
  };
  commit('0.5.1');
  const reader = path.join(base, 'reader');
  const dispatcher = path.join(base, 'rt-dispatcher');
  execFileSync('git', ['clone', '-q', origin, reader]);
  execFileSync('git', ['clone', '-q', origin, dispatcher]);
  const as = { system: { root: reader, prefix: FOLDER }, versionFile };
  return { base, reader, dispatcher, commit, as, fetch: () => git(reader, 'fetch', '-q', 'origin') };
}

const cron = (/** @type {string} */ wt, deployment = '') => `4-59/20 * * * * ${wt}/${systemPrefix()}train/dispatch.sh --tick >> /x.log 2>&1  ${TAG}${deployment ? `, deployment ${deployment}` : ''}`;
const RUNNING = { ok: true, at: '', trains: [{ train: 1628, state: 'running', stateAt: '2026-10-27T10:00:00Z', version: '0.5.35', kind: 'cart' }, { train: 1600, state: 'arrived', version: '0.5.30' }] };

test('in step: main, the dispatcher with ✓, the running train with its kind mark; no RT while its VERSION is absent', () => {
  const w = world();
  const v = readVersions({ ...w.as, root: w.reader, crontabText: cron(w.dispatcher), deployment: null, reading: RUNNING });
  assert.equal(v.rt, null);
  assert.equal(formatLine(v, false), `main 0.5.1 @${git(w.reader, 'rev-parse', 'origin/main').slice(0, 8)} · dispatcher 0.5.1 ✓ · 🛒 #1628 0.5.35`);
});

test('behind: the dispatcher reads ✗ with the count, red', () => {
  const w = world();
  w.commit('0.5.2');
  w.commit('0.5.3');
  w.fetch();
  const unfetched = readVersions({ ...w.as, root: w.reader, crontabText: cron(w.dispatcher), deployment: null, reading: null });
  assert.match(formatLine(unfetched, false), /dispatcher 0\.5\.1 ✗ \? behind/);
  git(w.dispatcher, 'fetch', '-q', 'origin');
  const v = readVersions({ ...w.as, root: w.reader, crontabText: cron(w.dispatcher), deployment: null, reading: null });
  assert.deepEqual(v.dispatcher, { installed: true, version: '0.5.1', behind: 2, sha: git(w.dispatcher, 'rev-parse', 'HEAD').slice(0, 8), movedAt: git(w.reader, 'log', '-1', '--format=%cI', 'origin/main'), endedAt: null, minutes: [4, 24, 44] });
  assert.match(formatLine(v), /\x1b\[31mdispatcher 0\.5\.1 ✗ 2 behind\x1b\[0m/);
  assert.match(formatLine(v, false), /^main 0\.5\.3 @\w{8} · dispatcher 0\.5\.1 ✗ 2 behind · no train running$/);
});

// protects: the normal lag until the next tick drawn red, or a tick that passed and did not move it drawn calm (#1106, #1096 item 11)
test('#1106 behind: neutral until a tick that should move it has run, red after; a running train holds it', () => {
  const at = (/** @type {number} */ h, /** @type {number} */ m) => new Date(2026, 10, 13, h, m).getTime();
  const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();
  const v = { rt: null, main: { version: '0.5.3', sha: 'abcdef12' }, dispatcher: { installed: true, version: '0.5.1', behind: 2, movedAt: iso(at(18, 10)), endedAt: null, minutes: [4, 24, 44] }, train: null };
  assert.equal(tickAfter([4, 24, 44], at(18, 10)), at(18, 24));
  assert.equal(tickAfter([4, 24, 44], at(18, 44)), at(19, 4), 'strictly after');
  assert.equal(tickAfter(null, at(18, 10)), null);
  const line = (/** @type {any} */ x, /** @type {number} */ tick, /** @type {number} */ now) => formatLine(x, true, { tickAt: iso(tick), now });
  assert.equal(line(v, at(18, 4), at(18, 12)), 'main 0.5.3 @abcdef12 · dispatcher 0.5.1: 2 behind, catches up at 18:24 · no train running', 'no colour: never red');
  assert.match(line(v, at(18, 24), at(18, 25)), /\x1b\[31mdispatcher 0\.5\.1 ✗ 2 behind\x1b\[0m/, 'the 18:24 tick ran and it did not move');
  assert.match(line({ ...v, train: { number: 1109, version: '0.7.28', mark: '🚅' } }, at(18, 44), at(18, 45)), /dispatcher 0\.5\.1: 2 behind, catches up once #1109 ends · 🚅 #1109 0\.7\.28$/, 'a running train keeps its versions');
  const ended = { ...v, dispatcher: { ...v.dispatcher, movedAt: iso(at(17, 0)), endedAt: iso(at(18, 30)) } };
  assert.match(line(ended, at(18, 44), at(18, 45)), /2 behind, catches up at 19:04/, 'the 18:44 tick released the arrived train\'s lock after its activation was skipped');
  assert.match(line(ended, at(19, 4), at(19, 5)), /✗ 2 behind/);
  assert.match(line({ ...v, dispatcher: { ...v.dispatcher, minutes: null } }, at(18, 4), at(18, 12)), /2 behind, catches up at its next tick/);
  assert.match(formatLine(v, false), /✗ 2 behind/, 'no tick known: as before');
});

// protects: a stuck dispatcher, whose ticks stopped, read calm for ever because no tick ran to miss its catch-up (#1142)
test('#1142 behind: red once the tick after the due one has come and the due one never ran', () => {
  const at = (/** @type {number} */ h, /** @type {number} */ m) => new Date(2026, 10, 13, h, m).getTime();
  const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();
  const v = { rt: null, main: { version: '0.5.3', sha: 'abcdef12' }, dispatcher: { installed: true, version: '0.5.1', behind: 2, movedAt: iso(at(18, 10)), endedAt: null, minutes: [4, 24, 44] }, train: null };
  const line = (/** @type {any} */ x, /** @type {number} */ now) => formatLine(x, true, { tickAt: iso(at(18, 4)), now });
  assert.match(line(v, at(18, 30)), /2 behind, catches up at 18:44/, 'the 18:24 tick may still be recording itself');
  for (const now of [at(18, 44), at(20, 0), at(23, 59)]) assert.match(line(v, now), /\x1b\[31mdispatcher 0\.5\.1 ✗ 2 behind\x1b\[0m/, new Date(now).toTimeString());
  const ended = { ...v, dispatcher: { ...v.dispatcher, movedAt: iso(at(17, 0)), endedAt: iso(at(18, 0)) } };
  assert.match(line(ended, at(18, 30)), /catches up at 18:44/, 'due at 18:24, the second tick after the arrival');
  assert.match(line(ended, at(18, 44)), /✗ 2 behind/);
  assert.match(line({ ...v, train: { number: 1109, version: '0.7.28', mark: '🚅' } }, at(20, 0)), /catches up once #1109 ends/, 'a running train still holds it');
});

test('not installed, and RT shown once rational-trains/VERSION exists', () => {
  const w = world({ rtVersion: '0.1.0' });
  const v = readVersions({ ...w.as, root: w.reader, crontabText: '', deployment: null, reading: { ok: false } });
  assert.match(formatLine(v, false), /^RT 0\.1\.0 · main 0\.5\.1 @\w{8} · dispatcher: not installed · no train running$/);
});

test("two deployments' lines: each reads its own, never the first it finds", () => {
  const text = `${cron('/a/rt-dispatcher')}\n${cron('/b/rt-dispatcher-rd', 'rd').replace(`/b/rt-dispatcher-rd/${systemPrefix()}train/dispatch.sh`, `'/b/rt dispatcher-rd/${systemPrefix()}train/dispatch.sh'`)}\n`;
  assert.equal(dispatcherCheckout(text, null), '/a/rt-dispatcher');
  assert.equal(dispatcherCheckout(text, 'rd'), '/b/rt dispatcher-rd');
  assert.equal(dispatcherCheckout(text, 'other'), null);
  const quoted = `4-59/20 * * * * '/c/andy'\\''s/${systemPrefix()}train/dispatch.sh' --tick >> /x.log 2>&1  ${TAG}`;
  assert.equal(dispatcherCheckout(quoted, null), "/c/andy's");
  const atRoot = `4-59/20 * * * * /d/rt-dispatcher/train/dispatch.sh --tick >> /x.log 2>&1  ${TAG}\n4-59/20 * * * * '/e/rt x/train/dispatch.sh' --tick  ${TAG}, deployment rd`;
  assert.equal(dispatcherCheckout(atRoot, null, ''), '/d/rt-dispatcher');
  assert.equal(dispatcherCheckout(atRoot, 'rd', ''), '/e/rt x');
  assert.equal(dispatcherCheckout(atRoot, null, FOLDER), null, "a folder of the product: the root's line is not its own");
  assert.equal(dispatcherCheckout(text, null, null), null, 'the system outside the product: no line read');
});

test('the newest running train; a standard train without a kind takes the train mark', () => {
  const t = runningTrain({ ok: true, trains: [{ train: 1, state: 'running', stateAt: '2026-10-01' }, { train: 2, state: 'running', stateAt: '2026-10-02' }] });
  assert.equal(t?.train, 2);
  const w = world();
  const v = readVersions({ ...w.as, root: w.reader, crontabText: '', deployment: null, reading: { ok: true, trains: [{ train: 9, state: 'running', version: null }] } });
  assert.match(formatLine(v, false), / · 🚅 #9$/);
});

test("#2155 the system at its own repository's root: RT reads its root VERSION, and RT and main coincide", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-version-root-'));
  const origin = path.join(base, 'origin.git');
  const seed = path.join(base, 'seed');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'VERSION'), '0.8.0\n');
  fs.mkdirSync(path.join(seed, 'lib'));
  fs.writeFileSync(path.join(seed, 'lib/system-root.mjs'), '');
  git(seed, 'add', '-A');
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'system');
  git(seed, 'push', '-q', origin, 'main');
  const checkout = path.join(base, 'rational-trains-checkout');
  execFileSync('git', ['clone', '-q', origin, checkout]);
  const system = systemCheckout(checkout);
  assert.deepEqual(system, { root: git(checkout, 'rev-parse', '--show-toplevel'), prefix: '' });
  const v = readVersions({ root: checkout, system, versionFile: 'VERSION', crontabText: '', deployment: null, reading: null });
  assert.equal(v.rt, '0.8.0');
  assert.match(formatLine(v, false), /^RT 0\.8\.0 · main 0\.8\.0 @\w{8} · dispatcher: not installed · no train running$/);
});

test('#2155 the system a folder of the product: its prefix is rational-trains/, and the first product reads as before', () => {
  const w = world({ rtVersion: '0.7.1' });
  const system = systemCheckout(path.join(w.reader, SYSTEM_FOLDER));
  assert.deepEqual(system, { root: git(w.reader, 'rev-parse', '--show-toplevel'), prefix: FOLDER });
  const v = readVersions({ root: w.reader, system, versionFile: productVersionFile(unsetRelease), crontabText: cron(w.dispatcher), deployment: null, reading: null });
  assert.match(formatLine(v, false), /^RT 0\.7\.1 · main 0\.5\.1 @\w{8} · dispatcher 0\.5\.1 ✓ · no train running$/);
  assert.equal(systemCheckout(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-version-nogit-'))), null, 'outside a checkout: no RT, never a guess');
});

test('#2155 a product whose RT_VERSION_FILE is not VERSION: main and the dispatcher show its own version', () => {
  assert.equal(productVersionFile(unsetRelease), 'VERSION', 'unset: VERSION');
  assert.equal(productVersionFile(releaseThrough), 'meta/REL', "another product's file");
  assert.equal(productVersionFile(() => { throw new Error('refused'); }), null, 'a product file the loader refuses: unread');
  const w = world({ versionFile: 'meta/REL' });
  const v = readVersions({ ...w.as, root: w.reader, crontabText: cron(w.dispatcher), deployment: null, reading: null });
  assert.match(formatLine(v, false), /^main 0\.5\.1 @\w{8} · dispatcher 0\.5\.1 ✓ · no train running$/);
  const none = readVersions({ ...w.as, versionFile: null, root: w.reader, crontabText: cron(w.dispatcher), deployment: null, reading: null });
  assert.match(formatLine(none, false), /^main \? @\w{8} · dispatcher \? ✓ · no train running$/);
});
