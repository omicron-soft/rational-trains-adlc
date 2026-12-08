import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { RATE_LIMIT, standIn } from './fixtures/bigquery-tables.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-views-591-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const MADE = `created, rt_version ${rtVersion()}`;

fs.writeFileSync(path.join(dir, 'bq'), [`#!${process.execPath}`, "let input = '';", "try { input = require('fs').readFileSync(0, 'utf8'); } catch {}", "if (input.includes(\"'held:'\")) process.stdout.write('f0_\\nheld:\\n');"].join('\n') + '\n', { mode: 0o755 });
fs.writeFileSync(path.join(dir, 'gcloud'), ['#!/bin/sh', 'printf \'%s|%s\\n\' "${CLOUDSDK_CORE_ACCOUNT:--}" "$*" >> "$GCLOUD_LOG"', '[ -z "${CLOUDSDK_CORE_ACCOUNT:-}" ] && echo operator-token'].join('\n') + '\n', { mode: 0o755 });
const AGENT = 'claude-agent@rt-test.iam.gserviceaccount.com';

/** @param {string[]} args @param {Record<string, number>} flaky @param {Record<string, string>} [env] */
function setup(args, flaky, env = {}) {
  const run = fs.mkdtempSync(path.join(dir, 'run-'));
  const bq = standIn(run, { tables: {}, flaky });
  const log = path.join(run, 'gcloud.log');
  const r = spawnSync('bash', [path.join(systemRoot(), 'quality/setup.sh'), ...args], { env: { ...process.env, ...bq.env, RT_DEPLOYMENT: 'pilot', GCLOUD_LOG: log, ...env, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8', timeout: 120_000 });
  const asked = bq.requests();
  /** @type {Record<string, number>} */
  const tried = {};
  for (const q of asked.filter((q) => q.table && q.method === 'POST')) tried[q.table] = (tried[q.table] ?? 0) + 1;
  const gcloud = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  const last = r.stdout.trim().split('\n').at(-1) ?? '';
  return { ...r, tried, gcloud, paused: asked.filter((q) => q.pause).map((q) => q.pause), said: last.startsWith('{') ? JSON.parse(last) : null };
}

// protects: #523 the operator's setup.sh --views making the shared views as the agent's account, its billing views skipped silently
test("#999 setup.sh --views: the views are made with the token of the account bq runs as, never RT_GCP_ACCOUNT's", () => {
  const r = setup(['--views'], {}, { RT_GCP_ACCOUNT: AGENT });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.gcloud, ['-|auth print-access-token'], 'one token, asked as bq runs, none as the agent');
  assert.ok(r.stdout.includes(`OK    view v_rt_versions: ${MADE}\n`), r.stdout);

  const none = setup(['--views'], {}, { CLOUDSDK_CORE_ACCOUNT: 'signed-out@example.com' });
  assert.equal(none.status, 1, none.stdout + none.stderr);
  assert.match(none.stdout, /^FAIL {2}gcloud gave no access token for the account bq runs as here: no view made/m);
  assert.deepEqual([none.gcloud, none.tried], [['signed-out@example.com|auth print-access-token'], {}]);
});

// protects: a view BigQuery refuses once (its rate limit) is made on the next try, and the run goes on to the rest
test('#591 setup.sh --views: a view that fails once is tried again and made', () => {
  const r = setup(['--views'], { test_runs_latest: 1 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`WARN  view test_runs_latest, try 1 of 3: test_runs_latest: not created: 403 ${RATE_LIMIT}\n`));
  assert.ok(r.stdout.includes(`OK    view test_runs_latest: ${MADE}\n`), r.stdout);
  assert.equal(r.tried.test_runs_latest, 2);
  assert.deepEqual(r.paused, [10_000], 'one pause, before the second try');
  assert.ok(r.stdout.includes(`OK    view v_rt_versions: ${MADE}\n`), r.stdout);
  assert.doesNotMatch(r.stdout, /FAIL/);
});

// protects: a view that keeps failing never stops silently: BigQuery's words each try, then every view not made, with the command
test("#591 setup.sh --views: a view that keeps failing prints BigQuery's error and names the views not made", () => {
  const r = setup(['--views'], { cars_latest: 99 });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.tried.cars_latest, 3);
  assert.deepEqual(r.paused, [10_000, 10_000], 'no pause after the last try');
  assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('WARN  view cars_latest') && l.includes(RATE_LIMIT)).length, 3);
  assert.match(r.stdout, /FAIL {2}view cars_latest: not made after 3 tries/);
  const left = /FAIL {2}views not made: (.*); once the cause is fixed: node \S+journal-install\.mjs --views (.*)$/m.exec(r.stdout);
  assert.ok(left, r.stdout);
  assert.equal(left[1], left[2]);
  const names = left[1].split(' ');
  assert.equal(names[0], 'cars_latest');
  assert.ok(names.includes('car_events_latest') && names.includes('v_rt_versions'), left[1]);
  assert.equal(r.tried.car_events_latest, undefined, 'no view after it is tried');
  assert.equal(r.tried.e2e_runs_latest, 1, 'the views before it were made');
  assert.deepEqual([r.said.ok, r.said.left.length], [false, 1]);
  assert.match(r.said.left[0], new RegExp(`not made: cars_latest \\(cars_latest: not created: 403 ${RATE_LIMIT}\\), and the ${names.length - 1} after it`));

  const named = setup(['--views', 'e2e_runs_latest', 'cars_latest', 'v_cars'], { cars_latest: 99 });
  assert.equal(named.status, 1, named.stdout + named.stderr);
  assert.match(named.stdout, /FAIL {2}views not made: cars_latest v_cars;/);
});
