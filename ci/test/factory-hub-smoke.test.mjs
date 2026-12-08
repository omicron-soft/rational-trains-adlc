import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { ENV_FILE, loadSettings, parseEnvFile, PRODUCT_FILE } from '../../lib/settings.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { NAME_BRIDGE } from '../../lib/update-migrations.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { insertRows, readyJournal } from '../../quality/sqlite-journal.mjs';
import { exportState, importState, keyOf, LEGACY_KEY, moveLegacy, readState, writeState } from '../../train/ops/core/browser-state.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { main as wizard } from '../../train/setup/wizard.mjs';
import { readInbox, writeSnapshot } from '../../train/snapshot.mjs';
import { migrateMachine, migrateSettings } from '../../train/update-migrate.mjs';
import { NARROW } from '../ops-layout.mjs';
import { copySystem } from './fixtures/product.mjs';

const FIXTURES = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures');
const NOW = new Date().toISOString();
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `factory-hub-smoke-${name}-`));
const HOME = tmp('home');
const ROOT = path.join(HOME, '.rational-trains');
const BIN = tmp('bin');
const BOX = tmp('inbox');
const IDS = /** @type {const} */ (['alpha', 'beta', 'gamma', 'delta']);
const DIR = Object.fromEntries(IDS.map((d) => [d, tmp(d)]));
const MADE = [HOME, BIN, BOX, ...Object.values(DIR)];
const REAL_HOME = fs.realpathSync(os.userInfo().homedir);
for (const dir of MADE) assert.ok(path.relative(REAL_HOME, fs.realpathSync(dir)).startsWith('..'), `#1348: a temp folder, never under ${REAL_HOME}: ${dir}`);
// #1494: the machine step runs the service managers: stand-ins first on PATH, never this machine's.
const MANAGERS = path.join(BIN, 'managers.log');
for (const cmd of ['systemctl', 'launchctl']) fs.writeFileSync(path.join(BIN, cmd), `#!/bin/sh\necho "${cmd} $@" >> '${MANAGERS}'\n`, { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'gh'), '#!/bin/sh\necho "a stand-in gh (HTTP 503)" >&2\nexit 1\n', { mode: 0o755 });
Object.assign(process.env, { HOME, RT_GCP_PROJECT: 'none', DISPATCH_TMUX: path.join(BIN, 'no-tmux'), PATH: `${BIN}${path.delimiter}${process.env.PATH}` });

const OWN = { alpha: { name: 'Alpha Works', install: 'a1a1a1a1' }, beta: { name: 'Beta Works', install: 'b2b2b2b2' } };
const repoOf = (/** @type {'alpha' | 'beta'} */ d) => `${d}-owner/${d}-repo`;
const stampOf = (/** @type {'alpha' | 'beta'} */ d) => `${repoOf(d)}@${OWN[d].install}`;
const state = (/** @type {string} */ d) => path.join(ROOT, 'deployments', d);
const read = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const nameIn = (/** @type {string} */ root, /** @type {string} */ file) => parseEnvFile(read(path.join(root, file)) ?? '', file).RT_SYSTEM_NAME;
const ownName = (/** @type {string} */ root) => loadSettings({ env: {}, root, localDir: null, repoRoot: root }).resolve('systemName');
const PARTS = ['lib', 'quality', 'train', 'cloud-reviewer/lib', 'VERSION', 'settings.defaults.conf'];
const inParts = (/** @type {string} */ rel) => rel === '' || PARTS.some((p) => rel === p || rel.startsWith(`${p}/`) || p.startsWith(`${rel}/`));

/** @param {string} d */
function checkout(d) {
  const dir = DIR[d];
  for (const args of [['init', '-q', '-b', 'main', dir], ['-C', dir, 'remote', 'add', 'origin', `https://github.com/${d}-owner/${d}-repo.git`]]) assert.equal(spawnSync('git', args).status, 0);
  fs.writeFileSync(path.join(dir, '.gitignore'), `${ENV_FILE}\n`);
  copySystem(path.join(dir, 'rational-trains'), { tests: false, skip: (rel) => !inParts(rel) });
  return dir;
}

/** @param {string} root @param {Record<string, string>} answers */
async function freshInstall(root, answers) {
  const said = [];
  const facts = (/** @type {string} */ id, /** @type {object} */ f) => ({ id, title: id, detect: () => f, questions: () => [], apply: () => ({ lines: [], status: 0, commands: [] }) });
  const file = path.join(BIN, 'answers.json');
  fs.writeFileSync(file, JSON.stringify(answers));
  const io = {
    root, home: HOME, env: {}, dryRun: false, tty: false,
    run: (/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'git' ? spawnSync(cmd, args, { encoding: 'utf8' }) : { status: 0, stdout: '', stderr: '' }),
    gh: () => assert.fail('gh was asked'),
    say: (/** @type {string} */ line) => said.push(line),
    ask: async () => false,
    settings: () => loadSettings({ env: {}, root, localDir: null, repoRoot: root }),
  };
  const machine = { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } };
  const keys = { claude: 'found', codex: 'missing', deepseek: 'missing', kimi: 'missing', gemini: 'missing', via: { claude: 'the subscription' } };
  const status = await wizard(['--answers', file], { io, steps: [facts('machine', machine), facts('keys', keys), deploymentStep(() => ({ lines: [], status: 0 }))] });
  return { status, said: said.join('\n') };
}

/** The update's PR writes the product file and never the machine's file, which its machine step edits after the merge. @param {string} root */
function upgrade(root) {
  const env = path.join(root, ENV_FILE);
  const machineFile = read(env) ?? '';
  const vars = { HOME, RT_PRODUCT_ROOT: root };
  const pr = migrateSettings({ root, from: '0.7.34', to: NAME_BRIDGE, env: vars });
  fs.writeFileSync(env, machineFile, { mode: 0o600 });
  const merged = migrateMachine({ from: '0.7.34', to: NAME_BRIDGE, env: vars, run: () => ({ status: 0, stdout: 'done\n', stderr: '' }) });
  return { steps: pr.steps.join('\n'), ok: merged.ok, why: merged.why };
}

const FIXTURE = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'status-source', 'journal.json'), 'utf8'));
const ARRIVED = ['draft', 'ready', 'running', 'arrived'].map((s, i) => ({ event_id: `899:state:${s}`, train_issue: 899, recorded_at: new Date(Date.now() - (5 - i) * 3_600_000).toISOString(), source: 't', state: s, forced: false, from_state: null, kind: null, short_name: 'Arrived', version: '0.8.9', detail: null }));
const BASE = { ...FIXTURE, trains: [...FIXTURE.trains, ...ARRIVED] };
const stamped = (/** @type {string} */ repo) => Object.fromEntries(Object.entries(BASE).map(([t, rows]) => [t, /** @type {any[]} */ (rows).map((r) => ({ ...r, repo }))]));

/** @param {'alpha' | 'beta'} d */
function journal(d) {
  const dir = state(d);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'install.json'), JSON.stringify({ id: OWN[d].install, repo: repoOf(d), at: NOW }));
  const note = (/** @type {'alpha' | 'beta'} */ of) => ({ notification_id: `smoke:${d}:${of}`, recorded_at: NOW, source: 'dispatch', kind: 'report', severity: 'action', train_issue: 900, text: `${of}'s note`, pushed: true, repo: stampOf(of) });
  const db = openDatabase(path.join(dir, 'journal.db'));
  readyJournal(db);
  let n = 0;
  for (const [table, list] of Object.entries({ ...stamped(stampOf(d)), notifications: [note(d), note(d === 'alpha' ? 'beta' : 'alpha')] })) insertRows(table, list, { idOf: () => String((n += 1)), db });
  db.close();
}

/** Written in this process, so its fixture journal is stamped with the test's names. @param {'alpha' | 'beta'} d @param {string} version */
async function snapshot(d, version) {
  const fx = fixtureJournal({ rows: stamped(REPO) });
  try {
    return await writeSnapshot({ by: 'heartbeat', train: 900, dir: state(d), env: { RT_INBOX: 'folder:/nowhere' }, send: () => true, warn: () => {}, queryImpl: (sql) => Promise.resolve(fx.query(sql)), now: () => new Date(NOW), versionsImpl: () => null, closeoutImpl: () => null, cfg: () => ({ repo: repoOf(d), deployment: d, systemName: ownName(DIR[d])?.value }), labelImpl: () => null, inboxImpl: () => readInbox({ box: () => inbox(folderTransport(BOX)) }), telemetryImpl: () => ({ consent: 'off', salted: false, cars: [] }), writerImpl: () => ({ version, sha: null }) });
  } finally {
    fx.close();
  }
}

const lines = IDS.map((d) => `4-59/20 * * * * ${DIR[d]}/rational-trains/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher, deployment ${d}`);
fs.writeFileSync(path.join(BIN, 'crontab'), `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(`${lines.join('\n')}\n`)});\n`, { mode: 0o755 });

/** @param {number} port @param {{ method?: string, pathname?: string, headers?: Record<string, string> }} [o] @returns {Promise<{ status: number | undefined, headers: http.IncomingHttpHeaders, body: string }>} */
const ask = (port, { method = 'GET', pathname = '/', headers = { host: `127.0.0.1:${port}` } } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (c) => (body += c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', reject);
  req.end();
});
const own = (/** @type {number} */ port) => ({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` });
const listedAt = async (/** @type {number} */ port) => JSON.parse((await ask(port, { pathname: '/deployments.json' })).body).deployments;
const redOf = (/** @type {any} */ views) => views.health.findings.filter((/** @type {any} */ f) => f.severity === 'red').length;

/** @param {() => string} out @param {RegExp} line @param {number} [ms] */
async function said(out, line, ms = 90_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((res) => setTimeout(res, 100))) {
    const m = line.exec(out());
    if (m) return m;
  }
  throw new Error(`not said in ${ms / 1000} s: ${line}\n${out()}`);
}

/** @param {string} script @param {string[]} args @param {NodeJS.ProcessEnv} env */
function started(script, args, env) {
  const child = spawn(process.execPath, [script, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout?.on('data', (c) => (out += c));
  child.stderr?.on('data', (c) => (out += c));
  const ended = new Promise((res) => child.on('exit', (code) => res(code)));
  return { child, out: () => out, ended };
}

/** @param {number} port @param {string} d @param {(views: any[]) => boolean} until */
function pageEvents(port, d, until) {
  return new Promise((resolve, reject) => {
    /** @type {any[]} */
    const views = [];
    let text = '';
    const timer = setTimeout(() => (req.destroy(), reject(new Error(`no journal read through the stream in 120 s: ${views.length} views`))), 120_000);
    const req = http.request({ host: '127.0.0.1', port, path: `/d/${d}/events`, headers: own(port) }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c) => {
        text += c;
        const parts = text.split('\n\n');
        text = parts.pop() ?? '';
        for (const ev of parts) {
          const m = /^event: view\ndata: (.*)$/m.exec(ev);
          if (m) views.push(JSON.parse(m[1]));
        }
        if (until(views)) {
          clearTimeout(timer);
          req.destroy();
          resolve({ status: res.statusCode, type: res.headers['content-type'], views });
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function storage() {
  const m = new Map();
  return { m, getItem: (/** @type {string} */ k) => m.get(k) ?? null, setItem: (/** @type {string} */ k, /** @type {string} */ v) => void m.set(k, v), removeItem: (/** @type {string} */ k) => void m.delete(k) };
}

/** As index.html's readProjects loads `/d/<d>/`. @param {ReturnType<typeof storage>} s @param {string} d @param {any} list the hub's /deployments.json */
function opened(s, d, list) {
  const moved = list.legacy?.owner === d && readState(s, LEGACY_KEY) ? moveLegacy(s, d, { owner: d }).moved : false;
  /** @type {{ notes: { id: string, text: string }[], lane: Record<string, string> }} */
  const shown = { notes: [], lane: {}, ...(readState(s, keyOf(d)) ?? {}) };
  const add = (/** @type {string} */ id, /** @type {string} */ lane) => assert.ok(writeState(s, keyOf(d), { ...shown, notes: [...shown.notes, { id, text: id }], lane: { ...shown.lane, [id]: lane } }));
  return { moved, notes: shown.notes.map((n) => n.id), lane: shown.lane, add };
}

/** @param {number} port @param {string} d */
async function journalRead(port, d) {
  assert.equal((await ask(port, { method: 'POST', pathname: `/d/${d}/refresh?mode=full`, headers: own(port) })).status, 202);
  for (let i = 0; i < 1200; i += 1) {
    const r = await ask(port, { pathname: `/d/${d}/view.json` });
    const v = r.status === 200 ? JSON.parse(r.body) : null;
    if (v?.refresh?.mode === 'journal') return v.views;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error(`${d}: no journal read in 120 s`);
}

/** @type {ReturnType<typeof started>[]} */
const running = [];
/** @param {string} script @param {string[]} args @param {NodeJS.ProcessEnv} env */
const kept = (script, args, env) => {
  const r = started(script, args, env);
  running.push(r);
  return r;
};
const portSaid = async (/** @type {() => string} */ out, /** @type {RegExp} */ line) => Number((await said(out, line))[1]);

async function install() {
  const alpha = checkout('alpha');
  const installed = await freshInstall(alpha, { 'deployment.RT_DEPLOYMENT': 'alpha', 'deployment.RT_SYSTEM_NAME': OWN.alpha.name });
  assert.equal(installed.status, 0, installed.said);
  assert.deepEqual([nameIn(alpha, PRODUCT_FILE), nameIn(alpha, ENV_FILE), ownName(alpha)?.level], [OWN.alpha.name, undefined, 'project'], `#1415: a fresh install names its trains in ${PRODUCT_FILE}\n${installed.said}`);

  const beta = checkout('beta');
  fs.writeFileSync(path.join(beta, ENV_FILE), `RT_DEPLOYMENT=beta\nRT_REPO_OWNER=beta-owner\nRT_REPO_NAME=beta-repo\nRT_SYSTEM_NAME="${OWN.beta.name}"\nRT_GCP_PROJECT=none\nRT_TODO_LIST=none\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(beta, PRODUCT_FILE), 'RT_APP_DIR=.\n');
  const up = upgrade(beta);
  assert.equal(up.ok, true, up.why);
  assert.match(read(MANAGERS) ?? '', process.platform === 'darwin' ? /^launchctl /m : /^systemctl /m, '#1494: the upgrade reached the stand-in service manager, not the machine\'s');
  assert.deepEqual([nameIn(beta, PRODUCT_FILE), nameIn(beta, ENV_FILE), ownName(beta)?.level], [OWN.beta.name, undefined, 'project'], `#1415: the 0.7.35 update moves an installed name into ${PRODUCT_FILE}\n${up.steps}`);

  for (const d of ['gamma', 'delta']) {
    spawnSync('git', ['init', '-q', DIR[d]]);
    fs.mkdirSync(path.join(DIR[d], 'rational-trains', 'train', 'ops'), { recursive: true });
    fs.mkdirSync(state(d), { recursive: true });
  }
  fs.writeFileSync(path.join(DIR.delta, 'rational-trains', 'train', 'ops', 'server.mjs'), '');
  fs.writeFileSync(path.join(DIR.delta, 'rational-trains', 'train', 'ops', 'index.html'), "<script>fetch('/view.json')</script>");

  const version = read(path.join(alpha, 'rational-trains', 'VERSION'))?.trim() ?? '';
  for (const d of /** @type {const} */ (['alpha', 'beta'])) {
    journal(d);
    assert.equal((await snapshot(d, version)).local, path.join(state(d), 'snapshot.json'));
  }
  const newer = read(path.join(state('beta'), 'snapshot.json'));
  const older = await snapshot('beta', '0.7.33');
  assert.match(String(older.skipped), new RegExp(`the heartbeat's snapshot by Rational Trains ${version.replaceAll('.', '\\.')}, written \\d+ min ago, is newer than this writer's 0\\.7\\.33: not written`), '#1414');
  assert.equal(read(path.join(state('beta'), 'snapshot.json')), newer, '#1414: the newer snapshot stays');
  const env = { ...process.env, ...parseEnvFile(read(path.join(alpha, ENV_FILE)) ?? ''), RT_SYSTEM_NAME: OWN.alpha.name, RT_INSTALL_ID: OWN.alpha.install, RT_PRODUCT_ROOT: alpha, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  return { alpha, beta, version, newer, env, hub: path.join(alpha, 'rational-trains', 'train', 'ops', 'hub.mjs') };
}

/** @param {number} port */
async function listing(port) {
  const first = await listedAt(port);
  assert.deepEqual(first.map((/** @type {any} */ r) => [r.id, r.name, r.repo, r.state, r.open, r.url]), [
    ['alpha', OWN.alpha.name, repoOf('alpha'), 'ready', false, '/d/alpha/'],
    ['beta', OWN.beta.name, repoOf('beta'), 'ready', false, '/d/beta/'],
    ['gamma', 'gamma', null, 'no-factory-center', false, null],
    ['delta', 'delta', null, 'older', false, null],
  ], "each project named as its own copy reads its files, the fresh install's and the upgraded one's alike, an unsupported copy listed with its reason");
  assert.deepEqual(first.map((/** @type {any} */ r) => [r.running, r.red, typeof r.red_why]), [[1, null, 'string'], [1, null, 'string'], [null, null, 'string'], [null, null, 'string']], 'the counts from the files alone: health unknown until a page reads it, never zero');
  assert.deepEqual(IDS.filter((d) => fs.existsSync(path.join(state(d), 'ops-center.json'))), [], 'nothing opened, nothing read');

  for (const host of ['evil.test', `evil.test:${port}`, `localhost:${port + 1}`]) for (const pathname of ['/', '/deployments.json', '/d/beta/', '/d/beta/view.json']) assert.equal((await ask(port, { pathname, headers: { host } })).status, 403, `${host} ${pathname}`);
  assert.equal((await ask(port, { method: 'POST', pathname: '/d/beta/refresh', headers: { ...own(port), origin: 'http://evil.test' } })).status, 403);
  for (const d of ['gamma', 'delta']) assert.match(((r) => `${r.status} ${r.body}`)(await ask(port, { pathname: `/d/${d}/` })), new RegExp(`^404 ${d}: its copy `));
  assert.deepEqual((await listedAt(port)).map((/** @type {any} */ r) => r.open), [false, false, false, false], 'nothing refused started a server');
}

/** @param {number} port */
async function firstView(port) {
  for (let i = 0; i < 600; i += 1) {
    const r = await ask(port, { pathname: '/d/beta/view.json' });
    if (r.status === 200) return JSON.parse(r.body).views;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error('beta: no view in 60 s');
}

/** @param {number} port @param {() => string} out @param {{ beta: string, version: string, newer: string | null }} w */
async function betaOpened(port, out, { beta, version, newer }) {
  const page = await ask(port, { pathname: '/d/beta/' });
  assert.equal(page.body, read(path.join(beta, 'rational-trains', 'train', 'ops', 'index.html')), "beta's own copy's page, under its prefix");
  assert.ok(page.body.includes(`@media (max-width:${NARROW}px){\n  header .hid`), '#1537: the page the layout check measures draws its small panel at that width');
  assert.equal((await ask(port, { pathname: '/d/beta/core/browser-state.mjs' })).status, 200);
  const view = await firstView(port);
  await said(out, /beta: .*journal read waits for a page \(none open\)/);
  assert.deepEqual([view.health.pending, view.inbox.pending, view.line.meta.failed], [true, true, []], `#1407: no page open, the journal's tools are loading, none failed: ${JSON.stringify(view.line.meta.failed)}`);
  assert.deepEqual([view.line.meta.system_name, view.line.meta.repo, view.line.meta.writer], [OWN.beta.name, repoOf('beta'), { by: 'heartbeat', version, older: false }], "#1414 #1415: beta's name and its newer writer, never alpha's exported ones");

  const stream = /** @type {any} */ (await pageEvents(port, 'beta', (v) => v.at(-1)?.refresh?.mode === 'journal'));
  assert.deepEqual([stream.status, stream.type], [200, 'text/event-stream']);
  const filled = stream.views.find((/** @type {any} */ v) => v.views.health.ok);
  assert.ok(filled?.views.line.meta.pending.includes('scorecard'), `#1408: the health strip lands while the slowest reads still load: ${stream.views.map((/** @type {any} */ v) => v.views.line.meta.pending.join(',')).join(' | ')}`);
  const last = stream.views.at(-1).views;
  assert.deepEqual([last.line.meta.pending, last.inbox.items.map((/** @type {any} */ x) => x.md)], [[], ["beta's note"]], "every read answered, beta's journal by beta's install");
  assert.deepEqual([JSON.parse(newer ?? '{}').status.telemetry.consent, last.health.checked.find((/** @type {any} */ c) => c.signal === 'ride_check')?.ok], ['off', true], '#1419: telemetry off by choice fails no arrived train');
  const counted = (await listedAt(port))[1];
  assert.deepEqual([counted.open, counted.running, counted.red], [true, last.line.running.length, redOf(last)], `#1424: the switcher counts what beta's page shows: ${counted.red_why}`);

  assert.equal((await ask(port, { method: 'POST', pathname: '/d/beta/refresh', headers: own(port) })).status, 202);
  await said(out, /beta: .*Refresh: train\/snapshot\.mjs --now, waited for/);
  return last;
}

/** @param {{ alpha: string, env: NodeJS.ProcessEnv, hub: string }} w */
async function handedOver({ alpha, env, hub }) {
  const alone = kept(path.join(alpha, 'rational-trains', 'train', 'ops', 'server.mjs'), ['--product', alpha, '--port', '0'], env);
  const held = await portSaid(alone.out, /Factory Center on http:\/\/127\.0\.0\.1:(\d+)\//);
  for (let i = 0; i < 600 && (await ask(held, { pathname: '/view.json' })).status !== 200; i += 1) await new Promise((res) => setTimeout(res, 100));
  const refused = kept(hub, ['--port', String(held)], env);
  assert.equal(await refused.ended, 3, refused.out());
  assert.match(refused.out(), /held by alpha-owner\/alpha-repo's Factory Center started on its own, before the hub, and nothing was stopped: .*moves into \/d\/alpha\//);
  assert.equal((await ask(held, { pathname: '/view.json' })).status, 200, 'the old server still serves');
  alone.child.kill();
  await alone.ended;
  const after = kept(hub, ['--port', String(held)], env);
  await said(after.out, /Factory Center hub on/);
  const list = JSON.parse((await ask(held, { pathname: '/deployments.json' })).body);
  assert.equal(list.legacy?.owner, 'alpha', 'the hub on that address names whose the old state is');
  return { held, list, after };
}

/** @param {any} list */
function browsed(list) {
  const browser = storage();
  assert.ok(writeState(browser, LEGACY_KEY, { notes: [{ id: 'n:old', text: 'from before the hub' }], lane: { 'n:old': 'today' }, theme: 'dark' }));
  const b1 = opened(browser, 'beta', list);
  assert.deepEqual([b1.moved, b1.notes, readState(browser, LEGACY_KEY)?.notes.length], [false, [], 1], "beta opened first: the old state is alpha's and stays");
  b1.add('n:beta', 'later');
  const a1 = opened(browser, 'alpha', list);
  assert.deepEqual([a1.moved, a1.notes, a1.lane, browser.m.has(LEGACY_KEY)], [true, ['n:old'], { 'n:old': 'today' }, false], 'alpha opened: the old state moves into it');
  a1.add('n:alpha', 'today');
  const b2 = opened(browser, 'beta', list);
  const a2 = opened(browser, 'alpha', list);
  assert.deepEqual([b2.notes, b2.lane, a2.notes, a2.lane, a2.moved], [['n:beta'], { 'n:beta': 'later' }, ['n:old', 'n:alpha'], { 'n:old': 'today', 'n:alpha': 'today' }, false], 'switching both ways: each keeps its own notes and triage, and a reload moves nothing again');

  const elsewhere = storage();
  assert.ok(writeState(elsewhere, LEGACY_KEY, { notes: [{ id: 'n:far', text: 'on its own port' }] }));
  assert.deepEqual(importState(browser, 'beta', exportState(elsewhere, null, { repo: repoOf('beta'), origin: 'http://127.0.0.1:41234', at: NOW })), { ok: true, why: `from ${repoOf('beta')} on http://127.0.0.1:41234` });
  assert.deepEqual([opened(browser, 'beta', list).notes, opened(browser, 'alpha', list).notes], [['n:beta', 'n:far'], ['n:old', 'n:alpha']], 'an export from another origin lands in the project the page shows');
}

// protects: train #1425's cars assembled as a person meets them, each car's own test passing while the joined path breaks (#1427)
test('#1427 the Factory Hub end to end: two projects installed fresh and upgraded, one hub, each opened with its own settings, its loading, its counts and its browser state', { timeout: 600_000 }, async () => {
  try {
    const w = await install();
    const first = kept(w.hub, ['--port', '0'], w.env);
    const port = await portSaid(first.out, /Factory Center hub on http:\/\/127\.0\.0\.1:(\d+)\//);
    await listing(port);
    const beta = await betaOpened(port, first.out, w);
    const alpha = await journalRead(port, 'alpha');
    assert.deepEqual([alpha.line.meta.system_name, alpha.line.meta.repo, alpha.inbox.items.map((/** @type {any} */ x) => x.md)], [OWN.alpha.name, repoOf('alpha'), ["alpha's note"]]);
    assert.deepEqual((await listedAt(port)).map((/** @type {any} */ r) => [r.open, r.red]), [[true, redOf(alpha)], [true, redOf(beta)], [false, null], [false, null]]);
    first.child.kill();
    await first.ended;

    const { held, list, after } = await handedOver(w);
    browsed(list);
    after.child.kill();
    await after.ended;
    const again = kept(w.hub, ['--port', String(held)], w.env);
    await said(again.out, /Factory Center hub on/);
    assert.equal(JSON.parse((await ask(held, { pathname: '/deployments.json' })).body).legacy, null, 'taken once: the next hub on that address names no owner');
  } finally {
    for (const r of running) r.child.kill();
    await Promise.all(running.map((r) => r.ended));
    for (const dir of MADE) fs.rmSync(dir, { recursive: true, force: true });
  }
});
