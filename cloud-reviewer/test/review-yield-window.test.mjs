// Imported first: the made-up names and this file's own HOME, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { trainStateRow } from '../../quality/journal.mjs';
import { insertRows, readyJournal } from '../../quality/sqlite-journal.mjs';

const AT = '2026-11-01T10:00:00.000Z';
const ROOT = systemRoot();
const NAME = 'yields';
const repo = REPO;
const STATE = path.join(/** @type {string} */ (process.env.HOME), '.rational-trains', 'deployments', NAME);
const REVIEWERS = ['sonnet', 'gemini', 'deepseek_agentic', 'kimi_agentic', 'codex', 'claude', 'grok'];
const RECORDED = Array.from({ length: 11 }, (_, i) => 9601 + i);
const LEGACY = [9612, 9500];
const GRILL = 9700;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-yield-'));
fs.mkdirSync(path.join(dir, '.git'));
for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
fs.writeFileSync(path.join(dir, 'rational-trains.env'), `RT_DEPLOYMENT=${NAME}\nRT_GCP_PROJECT=none\n`);
fs.mkdirSync(STATE, { recursive: true });
const db = openDatabase(path.join(STATE, 'journal.db'));
readyJournal(db);
let id = 0;
const runs = [...RECORDED, ...LEGACY, GRILL].flatMap((train) => REVIEWERS.map((reviewer) => ({ pr: train * 10, head: `h${train}`, reviewer, recorded_at: AT, source: 'fixture', round: 1, gate: 'PASS', train_issue: train })));
const tables = {
  trains: RECORDED.map((train) => trainStateRow({ train, state: 'arrived', source: 'fixture', recordedAt: AT })),
  cars: LEGACY.map((train) => ({ pr: train * 10, recorded_at: AT, source: 'fixture', car_issue: train + 1, train_issue: train, state: 'MERGED' })),
  review_runs: runs,
};
for (const [table, rows] of Object.entries(tables)) insertRows(table, rows.map((r) => ({ ...r, repo })), { idOf: () => String((id += 1)), db });
db.close();

/** @param {any[]} calls */
function ask(calls) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'train', 'status', 'mcp-server.mjs'), '--product', dir], { env: { ...process.env, RT_GCP_PROJECT: 'none' }, cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', reject);
    child.on('close', () => resolve(out.split('\n').filter(Boolean).map((l) => JSON.parse(l)).sort((a, b) => a.id - b.id).map((r) => r.result.structuredContent ?? r.result.content[0].text)));
    child.stdin.end(calls.map((args, i) => JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: 'review_yield', arguments: args } })).join('\n') + '\n');
  });
}

// protects: the no-train answer cut mid-train at 60 rows, a grill subject pushing trains out, a legacy train missed (#1327)
test('#1327 review_yield with no train answers the newest whole trains and names its window', async () => {
  const [all, two, one, both] = /** @type {any[]} */ (await ask([{}, { last: 2 }, { train: 9601 }, { train: 9601, last: 2 }]));
  const trainsOf = (/** @type {any} */ a) => [...new Set(a.reviewers.map((/** @type {any} */ r) => r.train_issue))];
  const want = Array.from({ length: 10 }, (_, i) => 9612 - i);
  assert.deepEqual(all.window, { trains: want, older_trains_left_out: 3 });
  assert.deepEqual(trainsOf(all), want);
  assert.equal(all.reviewers.length, want.length * REVIEWERS.length);
  assert.deepEqual(two.window, { trains: [9612, 9611], older_trains_left_out: 11 });
  assert.equal(two.reviewers.length, 2 * REVIEWERS.length);
  assert.deepEqual([trainsOf(one), one.window], [[9601], undefined]);
  assert.match(both, /train or last, not both/);
});
