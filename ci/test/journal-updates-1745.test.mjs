import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { reviewsDir } from '../../lib/reviewers.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { activeMarker } from '../../cloud-reviewer/lib/round-loader.mjs';
import { machineRounds } from '../../cloud-reviewer/lib/rounds-machine.mjs';
import { query, reviewRoundsSql, ROUNDS_ACTIVE, ROUNDS_IMPORTED } from '../../quality/journal.mjs';
import { JOURNAL_UPDATE_REFUSED, manualStep } from '../../train/manual-step.mjs';
import { DRY_NOTHING, migrateMachine, ROUNDS_FLOOR_MS, ROUNDS_MARGIN_MS, ROUNDS_SINCE } from '../../train/update-migrate.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-updates-1745-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const BIN = path.join(dir, 'bin');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'crontab'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const REPORT = path.join(systemRoot(), 'cloud-reviewer', 'car-report.mjs');
const H1 = 'a1'.repeat(20);
const ROUNDS = [{ head: H1, recordedAt: '2026-11-25T08:00:00.000Z', sonnet: { ran: true, gate: 'PASS', kept: 0, real: 0, false: 0, pending: 0, realCritical: 0, focus: 'general' }, places: [], findings: [], known: [] }];
const saveRounds = (/** @type {number} */ pr, /** @type {string} */ text) => {
  fs.mkdirSync(reviewsDir(), { recursive: true });
  fs.writeFileSync(path.join(reviewsDir(), `rounds-${pr}.json`), text);
};
const asked = (/** @type {string} */ text) => query(text, { token: 'sqlite', from: 'write' });
const identity = async () => (await asked("SELECT key, value FROM `{{project}}.{{dataset}}.journal_identity` WHERE key LIKE '%:review_rounds' ORDER BY key, value")).map((r) => [r.key, r.value]);
const roundRows = async () => (await asked('SELECT pr FROM `{{project}}.{{dataset}}.review_rounds` ORDER BY pr')).map((r) => Number(r.pr));
const AGAIN = (/** @type {string} */ flag) => `the next machine step tries again, or node ${REPORT} ${flag} once it is fixed`;

// protects: [1745-1fdcb3] a failed import that activates anyway or fails the machine step, or a retry that never comes
test('[1745-1fdcb3] the rounds step on a SQLite journal: a failed import is a left line and no activation; the next run imports and activates', async () => {
  saveRounds(81, JSON.stringify(ROUNDS));
  saveRounds(90, '{ cut short');
  const failed = await machineRounds();
  assert.deepEqual(failed, { did: [], left: [`the review rounds' import: none recorded, PR #90's rounds file not imported; ${AGAIN('--import-rounds')}`] });
  assert.deepEqual(await asked(reviewRoundsSql([], { host: os.hostname() }).active), [], 'no activation over an unfinished import');

  saveRounds(90, JSON.stringify(ROUNDS));
  const child = spawnSync(process.execPath, [REPORT, '--machine-rounds'], { encoding: 'utf8' });
  const said = JSON.parse(child.stdout.trim().split('\n').at(-1) ?? '');
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.equal(said.ok, true);
  assert.deepEqual(said.left, []);
  assert.equal(said.did[0], "the review rounds' import: 1 PR(s) imported, 1 already in the journal or empty");
  assert.ok(said.did[1].startsWith("the review rounds' activation: the journal is their authority from ") && said.did[1].endsWith(`(${os.hostname()}); the rounds files are its cache`), said.did[1]);
  assert.deepEqual(await roundRows(), [81, 90]);
  assert.deepEqual(await identity(), [[ROUNDS_ACTIVE, os.hostname()], [ROUNDS_IMPORTED, os.hostname()]]);

  const activation = await machineRounds({ importImpl: async () => ({ done: true }), activateImpl: async ({ say }) => (say?.('FAIL  review rounds: not activated: the view review_rounds_latest cannot be read (Not found): run bash quality/setup.sh --views first'), 1), env: {} });
  assert.deepEqual(activation.left, [`the review rounds' activation: not activated: the view review_rounds_latest cannot be read (Not found): run bash quality/setup.sh --views first; ${AGAIN('--activate-rounds')}`]);
});

// protects: [1745-cd41a4] an activation that imports or activates again, writing rows each time, or a host left without its marker
test('[1745-cd41a4] the rounds step again, imported and active: nothing read from the files, no row written, the host keeps its marker', async () => {
  const before = [await identity(), await roundRows()];
  fs.rmSync(activeMarker());
  const again = await machineRounds();
  assert.deepEqual(again.left, []);
  assert.deepEqual(again.did, ["the review rounds' import: recorded for this host already", `the review rounds' activation: the journal is their authority already (activated on ${os.hostname()}): nothing written to it`]);
  assert.deepEqual([await identity(), await roundRows()], before);
  assert.ok(fs.existsSync(activeMarker()), 'an unreachable journal later is still known to be the authority here');
});

/** The machine step with every child stood in; `rounds` is car-report.mjs's answer. @param {{ to?: string, rounds?: { status: number | null, stdout: string }, held?: boolean, home?: string, deadline?: number | null }} [o] */
function machineStep({ to = '0.7.43', rounds = answer({ ok: true, did: ["the review rounds' import: recorded for this host already"], left: [] }), held = false, home = fs.mkdtempSync(path.join(dir, 'home-')), deadline = null } = {}) {
  const product = path.join(home, 'product');
  fs.mkdirSync(product, { recursive: true });
  /** @type {[string, string, string | undefined, number | undefined][]} */
  const calls = [];
  const run = (/** @type {string} */ _cmd, /** @type {string[]} */ args, /** @type {any} */ o) => {
    const tool = path.basename(String(args[0]));
    calls.push([tool, args[1], o?.env?.HOME, o?.timeout]);
    if (tool === 'journal-install.mjs') return answer({ ok: true, store: 'sqlite', did: [`the journal's ${args[1].slice(2)}: applied`], left: held ? ['held'] : [], ...(held ? { held: true } : {}) });
    return tool === 'car-report.mjs' ? { ...rounds, stderr: '' } : { status: 0, stdout: 'done\n', stderr: '' };
  };
  const r = migrateMachine({ from: '0.7.42', to, env: { ...process.env, HOME: home, RT_DEPLOYMENT: '', RT_PRODUCT_ROOT: product }, run, list: [], deadline });
  return { ...r, calls, home };
}
/** @param {object} out */
const answer = (out) => ({ status: 0, stdout: `${JSON.stringify(out)}\n` });
const rounds = (/** @type {{ calls: [string, string, string | undefined, number | undefined][] }} */ r) => r.calls.filter(([tool]) => tool === 'car-report.mjs');

const linux = { skip: process.platform !== 'linux' && 'the machine step lays systemd units on Linux' };

// protects: [1745-cd41a4] the rounds' activation run before the journal's tables and views, by hand, or on another deployment's journal
test('[1745-cd41a4] --machine runs car-report.mjs --machine-rounds after the tables and views, on their HOME, and keeps what it did', linux, () => {
  const r = machineStep();
  assert.equal(r.ok, true, r.why);
  assert.deepEqual(r.calls.map(([tool, arg]) => `${tool} ${arg}`), ['journal-install.mjs --tables', 'journal-install.mjs --views', 'skills.mjs --pointers', 'session-hook-install.mjs --install', 'plugin-refresh.mjs --refresh', 'car-report.mjs --machine-rounds']);
  assert.deepEqual(rounds(r).map(([, , home]) => home), [r.home], "the journal's HOME, as the tables and views have it");
  assert.equal(r.did.at(-1), "the review rounds' import: recorded for this host already");
});

// protects: [1745-1fdcb3] a rounds step that fails the machine step, or is recorded as done so the next activation skips it
test('[1745-1fdcb3] a rounds step that fails or prints no JSON is a line of left, the step passes, and the next one runs it again', linux, () => {
  const left = "the review rounds' import: none recorded, PR #90's rounds file not imported";
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const failed = machineStep({ home, rounds: { status: 1, stdout: `${JSON.stringify({ ok: false, did: [], left: [left] })}\n` } });
  assert.equal(failed.ok, true, failed.why);
  assert.equal(failed.left.at(-1), left);
  const silent = machineStep({ home, rounds: { status: null, stdout: '' } });
  assert.equal(silent.ok, true, silent.why);
  assert.equal(silent.left.at(-1), `the review rounds' import and activation: ${REPORT} printed no JSON line (exit null); the next machine step tries again, or node ${REPORT} --machine-rounds once it is fixed`);
  assert.equal(rounds(silent).length, 1, 'no ledger mark keeps the next run from it');
});

// protects: [1831-854b27] a slow first rounds import killed with the activation's 300 s machine step, which rolls the activation back
test('[1831-854b27] in the activation the rounds step gets what is left of its 300 s: stopped or not started, it is a line of left and the step passes', linux, () => {
  assert.equal(rounds(machineStep())[0][3], undefined, "outside the activation, runCommand's own limit");
  const given = 100_000;
  const [[, , , timeout]] = rounds(machineStep({ deadline: Date.now() + given }));
  assert.ok(Number.isInteger(timeout) && timeout <= given - ROUNDS_MARGIN_MS && timeout > given - ROUNDS_MARGIN_MS - 30_000, String(timeout));
  const stopped = machineStep({ deadline: Date.now() + given, rounds: { status: null, stdout: 'importing PR #81\n' } });
  assert.equal(stopped.ok, true, stopped.why);
  assert.match(stopped.left.at(-1) ?? '', /^the review rounds' import and activation: stopped after the \d+ s the activation's 300 s machine step left it; the next machine step tries again/);
  assert.ok(stopped.lines.includes('importing PR #81'), 'what it printed before it stopped is kept');
  const spent = machineStep({ deadline: Date.now() + ROUNDS_MARGIN_MS + ROUNDS_FLOOR_MS - 1_000 });
  assert.equal(spent.ok, true, spent.why);
  assert.deepEqual(rounds(spent), [], 'too little left: not started');
  assert.equal(spent.left.at(-1), `the review rounds' import and activation: not run, the activation's 300 s machine step has under ${(ROUNDS_MARGIN_MS + ROUNDS_FLOOR_MS) / 1000} s left; ${AGAIN('--machine-rounds')}`);
});

// protects: [1745-ce2dc1] the rounds activated under a release that writes them to files alone, or by an activation that rolls back
test(`[1745-ce2dc1] the rounds step runs only into v${ROUNDS_SINCE} or later, after a machine step that passed and journal steps that ran, never in the dry run`, linux, () => {
  const old = machineStep({ to: '0.7.40' });
  assert.equal(old.ok, true, old.why);
  assert.deepEqual(rounds(old), []);
  assert.ok(old.lines.includes(`the review rounds' import and activation: not run, v0.7.40 is older than v${ROUNDS_SINCE}, whose reports read them from the journal`), old.lines.join('\n'));
  assert.equal(rounds(machineStep({ to: ROUNDS_SINCE })).length, 1);

  const held = machineStep({ held: true });
  assert.deepEqual(rounds(held), []);
  assert.ok(held.lines.includes("the review rounds' import and activation: not run, the journal's tables and views did not both run here; the next machine step tries again"), held.lines.join('\n'));

  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  fs.mkdirSync(path.join(home, '.local', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local', 'lib', 'rt-train'), 'not a folder\n');
  const broken = machineStep({ home });
  assert.equal(broken.ok, false, 'the watchdog could not be laid: the activation rolls back');
  assert.deepEqual(rounds(broken), [], 'so the journal is not made the authority under it');
  assert.match(DRY_NOTHING, /the review rounds' import and activation, .*wait for the install/);
});

// protects: [1745-81490a] a journal update handed to the owner as a manual step, or a refusal that does not say what does it
test('[1745-81490a] --add refuses a journal update, naming the machine step, before any read; the close-out says it in both copies', async () => {
  const never = () => assert.fail('nothing is read or written for a refused step');
  const common = { train: 960, action: /** @type {const} */ ('add'), gh: never, tokenImpl: never, queryImpl: never, recordImpl: never };
  for (const title of ['Run `quality/setup.sh --tables`, then `--views`', 'Backfill the journal rows', 'Import the review rounds into BigQuery']) {
    const r = await manualStep({ ...common, title });
    assert.deepEqual([r.ok, r.wrote, r.lines], [false, false, [`== manual steps of #960: ${JOURNAL_UPDATE_REFUSED}`]], title);
  }
  assert.ok(JOURNAL_UPDATE_REFUSED.length <= 240, 'the line keeps it whole');
  assert.match(JOURNAL_UPDATE_REFUSED, /the activation's machine step \(update-migrate\.mjs --machine: .*the review rounds' import and activation\)/);
  const written = [];
  const blocked = await manualStep({ train: 960, action: 'add', title: 'Backfill the journal rows', blocks: 'next train', gh: () => '[]', token: 't', queryImpl: async () => [], recordImpl: async (/** @type {any} */ t) => (written.push(...t.manual_steps), { ok: true }) });
  assert.equal(blocked.ok, true, blocked.lines.join('\n'));
  assert.deepEqual(written.map((w) => w.kind), ['journal'], 'a destructive one that holds the next train stays a step');
  for (const file of [path.join(productRoot(), '.github/ISSUE_TEMPLATE/train-close-out.md'), path.join(systemRoot(), 'train/setup/templates/train-close-out.md')]) {
    const text = fs.readFileSync(file, 'utf8').replace(/\s+/g, ' ');
    assert.match(text, /\*\*A journal update is never a box here\*\* \(omicron-soft\/rational-trains#1745\): the journal's tables and views, the test costs' repair and the review rounds' import and activation are the activation's machine step \(`update-migrate\.mjs --machine`, on every deployment\), and `manual-step\.mjs --add` refuses one/, file);
  }
});
