import '../../lib/test-names.mjs';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { guardedRide } from '../../cloud-reviewer/car-report.mjs';
import { checkSettings } from '../../lib/config.mjs';
import { journalName } from '../../quality/journal.mjs';
import { carRide, renderStatus } from '../../quality/ride.mjs';
import { renderCarSummary, renderHistory } from '../../quality/summary.mjs';
import { copySystem } from './fixtures/product.mjs';
import { git, localInstall, stubCalls } from './lib/local-install.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const [TRAIN, CAR, PR] = [9405, 9406, 9407];
const BRANCH = `feat/${CAR}-end-of-car`;
const HEAD = 'a'.repeat(40);
const MERGE = 'b'.repeat(40);
const LIMIT_MS = 180_000;

const install = localInstall('rt-405-', { env: { RT_DATASET: null, RT_PREVIEW_PROJECT: 'none' } });
const PRODUCT = path.join(install.root, 'product');
const STUBS = path.join(install.root, 'bin');
const GITHUB = path.join(install.root, 'github.json');
const GH_LOG = path.join(install.root, 'gh-calls');
const ENV = { PATH: `${STUBS}${path.delimiter}${install.env.PATH}`, SMOKE_GITHUB: GITHUB, SMOKE_GH_LOG: GH_LOG };
/** @param {string[]} args */
const node = (args) => install.node(PRODUCT, args, ENV);

const PULL = { number: PR, title: 'Local mode: the end of a car', state: 'OPEN', createdAt: '2026-11-04T09:00:00Z', mergedAt: null, headRefName: BRANCH, headRefOid: HEAD, baseRefName: 'train/0.5.91', mergeCommit: null, closes: [CAR] };
const ISSUES = {
  [TRAIN]: { number: TRAIN, title: 'Autopilot train: End 0.5.91', body: '**Kind:** standard\n**Version:** 0.5.91\n**State:** running', cars: [CAR], labels: ['acme'] },
  [CAR]: { number: CAR, title: 'the end of a car', body: '**Developer effort:** medium\n**Size:** about 10 code lines', parent: TRAIN, labels: ['P2', 'rational-trains'] },
};
/** @returns {{ issues: Record<string, any>, prs: Record<string, any>, comments: { id: number, issue: number, body: string }[] }} */
const github = () => JSON.parse(fs.readFileSync(GITHUB, 'utf8'));
/** The newest body the stand-in holds on an issue under a mark. @param {number} issue @param {string} mark */
const posted = (issue, mark) => github().comments.filter((c) => c.issue === issue && c.body.startsWith(mark)).at(-1)?.body ?? null;

before(() => {
  fs.mkdirSync(STUBS, { recursive: true });
  fs.writeFileSync(path.join(STUBS, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(here, 'fixtures/car-end-gh.mjs')}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(GITHUB, JSON.stringify({ issues: ISSUES, prs: { [PR]: PULL }, comments: [] }));
  fs.cpSync(path.join(here, 'fixtures/blank-product'), PRODUCT, { recursive: true });
  copySystem(path.join(PRODUCT, 'rational-trains'), { tests: false });
  git(PRODUCT, 'init', '-q', '-b', 'main');
  git(PRODUCT, 'add', '-A');
  git(PRODUCT, 'commit', '-q', '-m', 'the product');
});

// protects: a local installation's car report that stops on RT_DATASET after its rows are written, or a train status left unposted
test('car-report.mjs --post with no RT_DATASET and no env file: the report and the train status go out, each naming the SQLite journal', { timeout: LIMIT_MS }, async () => {
  assert.equal(fs.existsSync(path.join(PRODUCT, 'rational-trains.env')), false);
  assert.equal(install.env.RT_DATASET, undefined);
  const r = await node(['rational-trains/cloud-reviewer/car-report.mjs', '--pr', String(PR), '--post']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.doesNotMatch(r.out + r.err, /RT_DATASET/);
  const report = posted(PR, '<!-- car-report -->');
  assert.ok(report, r.err);
  assert.match(report, /^\*\*The ride\*\* \(times in UTC, from `car_events` in the SQLite journal\):$/m);
  assert.match(posted(TRAIN, '<!-- train-status -->') ?? r.err, /^_Updated .* UTC, from the SQLite journal \(`rational-trains\/quality\/train-status\.mjs`\)/m);
  assert.deepEqual(install.rows(`SELECT stage FROM car_events WHERE pr = ${PR} ORDER BY stage`).map((e) => e.stage), ['issue_opened', 'pr_opened']);
});

// protects: a car's end in local mode whose summary, train status or Quality history is caught, warned and never posted
test('preview-verify.mjs under RT_PREVIEW_PROJECT=none: the car summary, the train status and the Quality history, each naming the SQLite journal', { timeout: LIMIT_MS }, async () => {
  const state = github();
  state.prs[PR] = { ...PULL, state: 'MERGED', mergedAt: '2026-11-04T10:00:00Z', mergeCommit: { oid: MERGE } };
  fs.writeFileSync(GITHUB, JSON.stringify(state));
  const statusBefore = posted(TRAIN, '<!-- train-status -->');
  const r = await node(['rational-trains/train/preview-verify.mjs', '--branch', 'train/0.5.91', '--sha', MERGE, '--pr', String(PR)]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^NO PREVIEW train\/0\.5\.91 at bbbbbbbb/m);
  assert.doesNotMatch(r.out + r.err, /RT_DATASET/);
  assert.match(posted(CAR, '<!-- car-summary -->') ?? r.out + r.err, /^_How this car went, end to end, from the SQLite journal \(/m);
  const status = posted(TRAIN, '<!-- train-status -->');
  assert.notEqual(status, statusBefore, r.err);
  assert.match(status ?? '', /from the SQLite journal \(/);
  const history = Object.values(github().issues).find((i) => (i.labels ?? []).includes('quality-history'));
  assert.match(history?.body ?? r.out + r.err, /^_Every train side by side, and the trends, from the SQLite journal \(/m);
  assert.deepEqual(install.rows(`SELECT stage FROM car_events WHERE pr = ${PR} AND stage IN ('merged', 'preview_verified') ORDER BY stage`).map((e) => e.stage), ['merged', 'preview_verified']);
});

// protects: a local path that reached Google Cloud
test('across the file: no gcloud and no bq call, and every gh call answered', () => {
  assert.deepEqual(stubCalls(install.stubLog).filter((c) => /^(gcloud|bq) /.test(c)), []);
  assert.deepEqual(stubCalls(GH_LOG).filter((c) => c.startsWith('{"unanswered"')), []);
});

const EVENTS = [{ event_id: `${PR}:pr_opened`, stage: 'pr_opened', pr: PR, ts: '2026-11-04T09:00:00Z' }];

test('the cloud installation reads as before: every caption names the dataset', () => {
  assert.equal(journalName(), '`example_dataset`');
  assert.match(carRide(EVENTS), /^\*\*The ride\*\* \(times in Warsaw, from `example_dataset\.car_events`\):$/m);
  assert.match(renderStatus({ train: TRAIN, repoUrl: 'https://github.com/example-owner/example-repo', cars: [] }), /Warsaw, from `example_dataset` \(`/);
  assert.match(renderCarSummary({ car: { pr: PR, car_issue: CAR } }), /end to end, from `example_dataset` \(`/);
  assert.match(renderHistory({}), /and the trends, from `example_dataset` \(`/);
});

// protects: a ride whose rows or caption throw stopping the post after recordCar wrote the rows
test('guardedRide: a ride that throws is a line in the report, never a stop', async () => {
  const view = { headRefName: BRANCH, commits: [] };
  assert.match(await guardedRide(PR, view, [], { eventsImpl: async () => EVENTS }), /^\*\*The ride\*\* /);
  for (const fails of [{ eventsImpl: async () => Promise.reject(new Error('the journal is locked\nat line 2')) }, { eventsImpl: async () => EVENTS, rideImpl: () => { throw new Error('the journal is locked'); } }]) {
    assert.equal(await guardedRide(PR, view, [], fails), '**The ride:** not drawn (the journal is locked); the report goes out without it.');
  }
});

test("--check: the dataset and gcloud are required only with Google Cloud on", () => {
  const probes = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
  const logins = Object.fromEntries(['claude', 'gh', 'gcloud', 'codex', 'wrangler', 'deepseekFile', 'kimiFile', 'supabaseFile'].map((k) => [k, () => null]));
  const lines = (env) => checkSettings({ env: { HOME: install.home, ...env }, root: null, localDir: null, probes, logins }).lines.join('\n');
  const off = lines({ RT_GCP_PROJECT: 'none' });
  assert.match(off, /^ {2}missing {2}the journal's dataset \[RT_DATASET\] \(optional\)$/m);
  assert.match(off, /^ {2}missing {2}gcloud logged in \(optional\)$/m);
  assert.match(off, /^Google Cloud: set /m);
  const on = lines({ RT_GCP_PROJECT: 'example-project' });
  assert.match(on, /^ {2}missing {2}the journal's dataset \[RT_DATASET\] \(required\)$/m);
  assert.match(on, /^Google Cloud: partly set: 2 required item\(s\) missing /m);
});
