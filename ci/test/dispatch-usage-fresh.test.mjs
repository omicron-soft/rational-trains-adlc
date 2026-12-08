import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { config, runTick, writeLog } from '../../train/dispatch.mjs';
import { loggedTick, USAGE_DEADLINE_MS, usageNow } from '../../train/tick-reads.mjs';
import { localFacts } from '../../train/status/local-facts.mjs';

const OLD = { read_at: Date.now() / 1000 - 40 * 60, five_hour: { left: 12, resets_at: '2026-12-07T10:00:00Z' }, seven_day: { left: 50, resets_at: '2026-12-10T10:00:00Z' } };
const WINDOWS = JSON.stringify({ five_hour: { utilization: 30, resets_at: '2026-12-07T15:00:00Z' }, seven_day: { utilization: 2, resets_at: '2026-12-12T15:00:00Z' } });
const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A stand-in endpoint on 127.0.0.1 answering each request by `answer` (its number from 1), a home with a fixture login,
 * and a cache holding a reading 40 minutes old. `login: 'slow'` leaves the file out: a stand-in `security` answers late;
 * `none`: no file, and no `security` on the PATH.
 * @param {(n: number, res: http.ServerResponse) => void} answer @param {{ login?: 'file' | 'slow' | 'none', env?: Record<string, string> }} [o]
 */
async function world(answer, { login = 'file', env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-usage-2101-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const token = JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-token' } });
  if (login === 'file') fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), token);
  else if (login === 'slow') fs.writeFileSync(path.join(bin, 'security'), `#!/bin/sh\nsleep 3\necho '${token}'\n`, { mode: 0o755 });
  const cache = path.join(dir, 'usage-cache.json');
  fs.writeFileSync(cache, JSON.stringify(OLD));
  let asked = 0;
  const server = http.createServer((req, res) => answer((asked += 1), res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(null)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const c = config({ ...process.env, HOME: home, PATH: login === 'none' ? bin : `${bin}${path.delimiter}${process.env.PATH}`, GATE_USAGE_URL: `http://127.0.0.1:${port}/api/oauth/usage`, GATE_USAGE_CACHE: cache, GATE_USAGE_ROWS_FILE: path.join(dir, 'rows.jsonl'), RT_CLAUDE_ACCESS: 'subscription', DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_PS: 'PS', DISPATCH_CRONTAB: 'CRONTAB', DISPATCH_START_CHECK_MS: '0', ...env });
  return {
    c,
    cache: () => fs.readFileSync(cache, 'utf8'),
    asked: () => asked,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve(null)));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const ok = (/** @type {http.ServerResponse} */ res) => res.writeHead(200, { 'content-type': 'application/json' }).end(WINDOWS);

/** An idle tick on stand-ins: the signal idle, no tmux server, every other command refused. @param {ReturnType<typeof config>} c */
function idleTick(c) {
  const run = (/** @type {string} */ cmd) => (cmd === 'SIGNAL' ? { status: 5, stdout: 'idle: no train is ready\n', stderr: '', error: null } : { status: 1, stdout: '', stderr: 'no server running', error: null });
  const r = runTick({ c, run, notify: () => true, sleep: () => {}, now: new Date(), repo: () => ({ head: () => '0'.repeat(40), files: () => [], resolve: () => null, version: () => null }), hold: true, stateOf: () => null });
  return { r };
}

// protects: [2101-d8dcea] the snapshot carrying the last gate's reading when no gate ran, or a slow endpoint holding the tick
test('[2101-d8dcea] a tick reads the windows before the snapshot; a hanging endpoint costs it the deadline and one step; an API key, no login or a pause reads nothing', async () => {
  assert.equal(USAGE_DEADLINE_MS, 30_000);
  const fresh = await world((_n, res) => ok(res));
  try {
    const { r } = idleTick(fresh.c);
    assert.equal(fs.existsSync(fresh.c.log), false, 'the line waits for the read');
    const before = Date.now();
    const plain = r.line;
    const { line } = await loggedTick(fresh.c, r, { log: writeLog });
    assert.equal(line, plain);
    assert.deepEqual(fs.readFileSync(fresh.c.log, 'utf8').split('\n').filter(Boolean), [line], 'one line, logged once');
    const facts = await localFacts({ dir: fresh.c.stateDir, env: fresh.c.env, cacheFile: path.join(fresh.c.stateDir, 'spend.json') });
    assert.equal(facts.windows?.five_hour.left, 70);
    assert.ok(Date.parse(String(facts.windows?.read_at)) >= Math.floor(before / 1000) * 1000, `the snapshot's reading is the tick's: ${facts.windows?.read_at}`);
    const [row] = fs.readFileSync(path.join(path.dirname(fresh.c.env.GATE_USAGE_CACHE ?? ''), 'rows.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.deepEqual([row.source, row.usage_from], ['dispatcher', 'live'], 'its journal row, as the gate writes one');
  } finally {
    await fresh.close();
  }

  const hung = await world(() => {});
  try {
    const { r } = idleTick(hung.c);
    const t0 = Date.now();
    const plain = r.line;
    const { line } = await loggedTick(hung.c, r, { log: writeLog, usage: (c) => usageNow(c, { deadlineMs: 1500 }) });
    assert.ok(Date.now() - t0 < 6500, `${Date.now() - t0} ms: the deadline, and a loaded machine's slack, never the read's own 20 s a try`);
    assert.equal(line, `${plain}; usage not read: no answer in 1.5 s`);
    assert.equal(hung.cache(), JSON.stringify(OLD), 'the older reading stays, with its time');
  } finally {
    await hung.close();
  }

  const two = await world((_n, res) => ok(res));
  try {
    const family = path.join(two.c.home, 'family');
    fs.mkdirSync(family);
    fs.writeFileSync(path.join(family, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-token' } }));
    const env = { ...two.c.env, RT_CLAUDE_ACCOUNTS: `main=${path.join(two.c.home, '.claude')},family=${family}`, CLAUDE_CONFIG_DIR: family };
    const c = { ...two.c, env, stateDir: two.c.stateDir };
    assert.equal(await usageNow(c), null);
    const shown = await localFacts({ dir: two.c.stateDir, env, cacheFile: path.join(two.c.stateDir, 'spend.json') });
    assert.deepEqual([shown.windows?.account, shown.windows?.five_hour.left], ['family', 70], 'the account the snapshot shows is the one read');
    assert.equal(JSON.parse(two.cache()).read_at, OLD.read_at, "the home's own reading is another account's, untouched");
  } finally {
    await two.close();
  }

  const keyed = await world((_n, res) => ok(res), { env: { RT_CLAUDE_ACCESS: 'api-key' } });
  try {
    assert.equal(await usageNow(keyed.c), null);
    assert.equal(keyed.asked(), 0, 'an API key has no window to read');
  } finally {
    await keyed.close();
  }

  const quiet = await Promise.all([world((_n, res) => ok(res), { login: 'none' }), world((_n, res) => ok(res))]);
  try {
    fs.mkdirSync(quiet[1].c.stateDir, { recursive: true });
    fs.writeFileSync(path.join(quiet[1].c.stateDir, 'dispatch-paused.json'), '{}');
    assert.deepEqual(await Promise.all(quiet.map((w) => usageNow(w.c))), [null, null], 'no login has no window; a pause reads nothing');
    assert.deepEqual(quiet.map((w) => w.asked()), [0, 0]);
  } finally {
    await Promise.all(quiet.map((w) => w.close()));
  }
});

// protects: [2101-d8dcea] a read past the deadline writing the cache later, from a slow login, a slow answer or the retries
test('[2101-d8dcea] the deadline covers the login, the retries and a late answer, and work past it never writes the cache', async () => {
  const late = (/** @type {http.ServerResponse} */ res) => setTimeout(() => ok(res), 3000);
  const retried = (/** @type {number} */ n, /** @type {http.ServerResponse} */ res) => setTimeout(() => (n < 3 ? res.writeHead(503, { 'retry-after': '1' }).end('busy') : ok(res)), 400);
  const cases = await Promise.all([world((_n, res) => late(res)), world(retried), world((_n, res) => ok(res), { login: 'slow' })]);
  try {
    const said = await Promise.all(cases.map((w) => usageNow(w.c, { deadlineMs: 1500 })));
    assert.deepEqual(said, Array(3).fill('usage not read: no answer in 1.5 s'));
    await settle(3500);
    assert.deepEqual(cases.map((w) => w.cache()), Array(3).fill(JSON.stringify(OLD)), 'each would have written a reading by now');
    assert.deepEqual(cases.map((w) => w.asked() > 0), [true, true, false], 'the slow login asked nothing');
  } finally {
    await Promise.all(cases.map((w) => w.close()));
  }
});
