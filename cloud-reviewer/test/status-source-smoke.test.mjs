// Imported first: the made-up names and this file's own HOME, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { carResult } from '../../train/car-result.mjs';
import { lanesFile } from '../../train/beat-file.mjs';
import { FILE, readInbox, writeSnapshot } from '../../train/snapshot.mjs';
import { briefLines, statusLines } from '../../train/watch/train-status-brief.mjs';

const ROOT = systemRoot();
const FIXTURES = path.join(ROOT, 'ci', 'test', 'fixtures', 'status-source');
const STATE = path.join(/** @type {string} */ (process.env.HOME), '.rational-trains');
const NOW = '2026-11-10T12:00:00.000Z';
const HEAD = 'b'.repeat(40);
const WAIT = { kind: 'refused', train: 900, car: 902, what: 'git push --force', since: '2026-11-10T11:00:00.000Z' };
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `smoke-840-${name}-`));
const env = /** @type {Record<string, string>} */ ({ ...process.env, RT_GCP_PROJECT: 'none' });

/** @param {string} box @param {(m: string) => boolean} send @param {Date} at */
async function tick(box, send, at) {
  const journal = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'journal.json'), 'utf8'));
  const fx = fixtureJournal({ rows: Object.fromEntries(Object.entries(journal).map(([t, rows]) => [t, rows.map((/** @type {any} */ r) => ({ ...r, repo: REPO }))])) });
  try {
    const out = await writeSnapshot({ by: 'heartbeat', train: 900, dir: STATE, env: { RT_INBOX: 'folder:/nowhere' }, send, warn: (l) => assert.fail(l), queryImpl: (sql) => Promise.resolve(fx.query(sql)), now: () => at, versionsImpl: () => null, closeoutImpl: () => null, cfg: () => ({ repo: REPO, deployment: null }), labelImpl: () => null, inboxImpl: () => readInbox({ box: () => inbox(folderTransport(box)) }) });
    assert.equal(out.local, path.join(STATE, FILE));
  } finally {
    fx.close();
  }
  return JSON.parse(fs.readFileSync(path.join(STATE, FILE), 'utf8'));
}

/** @param {string} product @param {any[]} calls */
function mcp(product, calls) {
  const lines = calls.map(([name, args], i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name, arguments: args } }));
  const run = spawnSync(process.execPath, [path.join(product, 'rational-trains', 'train', 'status', 'mcp-server.mjs'), '--product', product], { input: `${lines.join('\n')}\n`, env, cwd: os.tmpdir(), encoding: 'utf8', timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).sort((a, b) => a.id - b.id).map((r) => r.result.structuredContent);
}

// protects: one source whose snapshot, server, views and push disagree on what waits for the owner (#840), or count a hand-back both hold twice (#907 L4)
test('#840 one refused command travels journal and inbox, snapshot, MCP, the views and the push, then clears', { timeout: 120_000 }, async () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'inbox', 'car-result.07114f60055dd5a69b2c82bbfa1a0c15.json'), 'utf8'));
  assert.deepEqual(fixture, carResult({ car: 902, pr: 1902, head: HEAD, status: 'blocked', block: 'a command refused', refused: ['git push --force'], repo: REPO, now: new Date(WAIT.since), version: '0.7.22', provenance: {} }), 'the inbox fixture is what car-result.mjs wrote before #940');
  const box = tmp('inbox');
  fs.cpSync(path.join(FIXTURES, 'inbox'), box, { recursive: true });
  fs.mkdirSync(STATE, { recursive: true });
  fs.writeFileSync(lanesFile(900, STATE), JSON.stringify({ 1: 903 }));
  /** @type {string[]} */
  const pushed = [];
  const send = (/** @type {string} */ m) => (pushed.push(m), true);

  const snap = await tick(box, send, new Date(NOW));
  assert.deepEqual(validateSnapshot(snap), []);
  assert.deepEqual(snap.status.waiting, [WAIT]);
  const [t] = snap.status.trains;
  assert.deepEqual(t.cars.map((/** @type {any} */ c) => [c.car, c.state, c.pr, c.lane]), [[901, 'merged', 1901, null], [902, 'blocked', 1902, null], [903, 'working', null, '1']]);
  assert.deepEqual(t.critical_path, [902, 903]);

  const product = tmp('product');
  fs.mkdirSync(path.join(product, '.git'));
  for (const part of ['lib', 'quality', 'train', 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(product, 'rational-trains', part), { recursive: true });
  const [status, waiting, car] = mcp(product, [['status', {}], ['waiting', { train: 900 }], ['car', { car: 902 }]]);
  assert.deepEqual([status.snapshot.file, status.status.waiting], [path.join(STATE, FILE), [WAIT]]);
  assert.deepEqual(waiting.waiting, [WAIT]);
  assert.deepEqual(car.cars.map((/** @type {any} */ c) => [c.state, c.hand_back.refused, c.waiting]), [['blocked', ['git push --force'], [WAIT]]]);

  const { table, said, failing, subs } = statusLines(t, { now: NOW, configured: ['sonnet'] });
  const brief = briefLines({ table, said, failing, subs, readAt: NOW, cols: 140, carReviewers: ['sonnet'], head: { state: 'running', version: '0.9.0' } });
  assert.deepEqual(table.map((c) => [c.issue, c.pr, c.state, c.krf.Sonnet]), [[901, 1901, 'merged', '–'], [902, 1902, 'open', '2/1/1'], [903, null, 'todo', '–']]);
  assert.ok(brief.some((l) => l.startsWith('CAR\t') && l.includes('#902') && l.includes('The second car')), brief.join('\n'));

  const line = () => spawnSync(process.execPath, [path.join(ROOT, 'train', 'watch', 'trains-line.mjs')], { env, encoding: 'utf8' }).stdout.trim();
  assert.match(line(), /🚅 #900 [▰▱⏥]{6} ❌ #902$/, '#1644: the refused car holds the line');
  assert.deepEqual(pushed, ['⛔ BLOCK #900 waits for you (1 new):\n#900 car #902 refused: a refused command stopped it']);

  await tick(box, send, new Date(NOW));
  assert.equal(pushed.length, 1, 'an unchanged wait is pushed once');
  await inbox(folderTransport(box)).put(carResult({ car: 902, pr: 1902, head: HEAD, status: 'ready', repo: REPO, now: new Date('2026-11-10T11:30:00.000Z'), version: '0.7.22' }));
  const cleared = await tick(box, send, new Date('2026-11-10T12:05:00.000Z'));
  assert.deepEqual([cleared.status.waiting, cleared.status.trains[0].cars[1].state], [[], 'ready']);
  assert.equal(pushed[1], '✅ #900: 1 no longer waits for you; nothing waits for you now.');
  assert.doesNotMatch(line(), /❌/);
});
