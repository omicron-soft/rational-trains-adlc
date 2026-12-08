// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { trainLock } from '../../lib/files.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { milestonesOf } from '../../hooks/train-events.mjs';
import { linksView, trainPane } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { decide } from '../../train/notify-decisions.mjs';
import { notificationRow } from '../../train/notify.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { questionIn, STATE_FILE } from '../../train/question-wait.mjs';
import { build, gather } from '../../train/snapshot.mjs';
import { bandOf, eventsOf, linesOf } from '../../train/watch/trains-line.mjs';

const STARTED = '2026-11-29T14:08:47.000Z';
const AT = '2026-11-29T14:24:17.000Z';
const NOW = new Date('2026-11-29T14:25:00.000Z');
const KEY = '❯ 1. Yes, I trust this folder';
const WHAT = `its conductor stands at a question: "${KEY}"`;
const TRAINS = [{ train_issue: '3', state: 'running', state_at: '1764425327', kind: null, short_name: 'First', version: '0.1.0' }];
const ROWS = { cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], roles: [], events: [], inputs: [], trains: TRAINS };

/** The state folder as the dispatcher leaves it once it said #3's question: its lock and its `prompt`. @param {Record<string, unknown>} [prompt] */
function stateFolder(prompt = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'question-1857-'));
  fs.writeFileSync(trainLock(dir), JSON.stringify({ train: 3, session: 'train-3', socket: 'rt-trains', light: '🟢', startedAt: STARTED }));
  fs.writeFileSync(path.join(dir, STATE_FILE), JSON.stringify({ prompt: { train: 3, startedAt: STARTED, key: KEY, stand: '98b0722f09514ae0', seenAt: '2026-11-29T14:09:00.000Z', waits: true, saidAt: AT, ...prompt } }));
  return dir;
}

/** @param {any} question @param {Record<string, unknown>} [o] */
const stateOf = (question, o = {}) => ({ by: /** @type {const} */ ('dispatcher'), at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: { at: AT, train: 3, light: '🔴', reason: 'red: 1. #3 is running', line: 'held', ok: true }, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: { rows: [], at: AT, error: null }, inputsAt: AT, inputsReadAt: AT, status: { rows: ROWS, error: null }, previous: null, question, ...o });

function product() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'question-1857-product-'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_SYSTEM_NAME=Shop\n');
  return dir;
}

const QUESTION = { kind: 'question', train: 3, car: null, what: WHAT, since: '2026-11-29T14:09:00.000Z' };

// protects: [1857-3adb2e] the band and the status line reading RUNNING with no 👉 while the conductor stood at "trust this folder?"
test('[1857-3adb2e] a question the dispatcher said is a wait in the snapshot, and the status line and the band show 👉', async () => {
  const dir = stateFolder();
  const shop = product();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'question-1857-snapshot-'));
  const was = process.env.DISPATCH_STATE_DIR;
  try {
    const question = questionIn(dir);
    assert.deepEqual(question, QUESTION);
    const read = (/** @type {Record<string, unknown>} */ o) => gather({ by: 'heartbeat', dir: empty, queryImpl: async () => TRAINS, versionsImpl: () => null, closeoutImpl: () => null, inboxImpl: async () => [], machineImpl: async () => null, telemetryImpl: () => ({}), ...o });
    assert.deepEqual((await read({ dispatchDir: dir })).state.question, QUESTION, "read where the dispatcher keeps its files, not the snapshot's folder");
    process.env.DISPATCH_STATE_DIR = dir;
    assert.deepEqual((await read({})).state.question, QUESTION, 'DISPATCH_STATE_DIR moves them');
    delete process.env.DISPATCH_STATE_DIR;
    assert.equal((await read({})).state.question, null);
    const snap = build({ trains: TRAINS }, stateOf(question));
    assert.deepEqual(snap.status.waiting, [QUESTION]);
    assert.deepEqual(validateSnapshot(snap), [], 'the schema takes the kind');

    const [row] = linesOf([snap], NOW);
    assert.match(row.line, /👉 (conductor at a question|question)$/);
    assert.equal(row.holds, true);
    const band = bandOf(path.join(shop, 'src'), [{ key: '', snap }], NOW);
    assert.deepEqual([band?.badge, band?.marks], [{ text: 'WAITS FOR YOU', color: 'warning' }, [{ glyph: '👉', tip: 'Waits for you: conductor at a question' }]]);

    const before = build({ trains: TRAINS }, stateOf(null));
    assert.deepEqual(before.status.waiting, []);
    assert.doesNotMatch(linesOf([before], NOW)[0].line, /👉/);
    assert.deepEqual(bandOf(path.join(shop, 'src'), [{ key: '', snap: before }], NOW)?.badge, { text: 'RUNNING', color: 'success' }, 'no question, no wait');

    const carried = (/** @type {any} */ q) => build(null, stateOf(q, { status: { rows: null, error: null, carried: true }, previous: snap })).status.waiting;
    assert.deepEqual(carried(null), [], "a carried status takes this write's question, never the last one's");
    const other = { ...QUESTION, what: 'its conductor stands at a question: "Do you want to proceed?"' };
    assert.deepEqual(carried(other), [other]);
  } finally {
    if (was === undefined) delete process.env.DISPATCH_STATE_DIR;
    else process.env.DISPATCH_STATE_DIR = was;
    for (const d of [dir, shop, empty]) fs.rmSync(d, { recursive: true, force: true });
  }

  for (const [why, prompt, lock] of /** @type {const} */ ([
    ['seen, not yet said', { waits: undefined, saidAt: undefined }, null],
    ['an earlier run of the conductor', {}, { train: 3, startedAt: '2026-11-28T09:00:00.000Z' }],
    ['no lock: the train ended', {}, 'gone'],
  ])) {
    const at = stateFolder(prompt);
    try {
      if (lock === 'gone') fs.rmSync(trainLock(at));
      else if (lock) fs.writeFileSync(trainLock(at), JSON.stringify(lock));
      assert.equal(questionIn(at), null, why);
    } finally {
      fs.rmSync(at, { recursive: true, force: true });
    }
  }
});

// protects: [1857-0c12bb] the train pane saying "Nothing waits" while the conductor stood at a question
test("[1857-0c12bb] the train pane shows the question under 'Waits for you', with how to answer it", () => {
  const snap = build({ trains: TRAINS }, stateOf(QUESTION));
  const views = allViews({ fetched_at: AT, calls: { status: { ok: true, data: { status: snap.status, snapshot: { at: snap.at } } } } });
  const card = views.triage.find((/** @type {any} */ i) => i.wait === 'question');
  assert.equal(card?.train, 3);
  assert.match(card.resolve.how, /^answer it in the conductor's pane/);
  const E = new Proxy({}, { get: (_, type) => (/** @type {any} */ props) => ({ type, props }) });
  const drawn = JSON.stringify(trainPane({ plugin: { root: '/p' } }, E, { views, cols: 100, now: NOW.getTime(), error: null, hub: hubView(), links: linksView() }));
  assert.ok(drawn.includes('"children":"Waits for you"'), 'the box is drawn');
  assert.ok(drawn.includes(JSON.stringify(`• ${WHAT}`).slice(1, -1)), drawn);
});

// protects: [1857-3bba4d] no toast for a conductor at a question, or a second phone push beside the dispatcher's own
test('[1857-3bba4d] the question goes out as an action notification: its toast and the dispatcher push, never a second push', () => {
  const shop = product();
  const told = fs.mkdtempSync(path.join(os.tmpdir(), 'question-1857-told-'));
  try {
    const snap = build({ trains: TRAINS }, stateOf(QUESTION));
    const facts = eventsOf(path.join(shop, 'src'), [{ key: '', snap }], ['action']);
    const toast = milestonesOf(/** @type {any} */ (facts)).find((m) => m.id.startsWith('wait:'));
    assert.deepEqual([toast?.severity, toast?.text], ['action', `🚅 #3 First waits for you: ${WHAT}`]);

    const push = "Train dispatcher: #3's conductor is waiting at a question for 15 min: \"❯ 1. Yes, I trust this folder\". Nobody has answered it; the dispatcher never does.";
    assert.equal(notificationRow({ kind: 'question', text: push }, { repo: {} }).severity, 'action', "the dispatcher's own push");

    const go = { kind: 'go', train: 22, car: null, what: '2 of 2 go boxes unticked', since: AT };
    const sent = /** @type {string[]} */ ([]);
    const status = { ...snap.status, waiting: [QUESTION, go], sources: { ...snap.status.sources, journal: { ok: true, read_at: AT } } };
    const out = decide({ status }, { dir: told, send: (m) => (sent.push(m), true), now: () => NOW });
    assert.equal(out.decided, true);
    assert.equal(sent.length, 1, 'the go alone');
    assert.doesNotMatch(sent[0], /question/);

    const block = { kind: 'blocked', train: 3, car: 7, what: 'the lane stopped on a block', since: AT };
    const again = fs.mkdtempSync(path.join(told, 'again-'));
    const said = /** @type {string[]} */ ([]);
    decide({ status: { ...status, waiting: [QUESTION, block] } }, { dir: again, send: (m) => (said.push(m), true), now: () => NOW });
    decide({ status: { ...status, waiting: [QUESTION] } }, { dir: again, send: (m) => (said.push(m), true), now: () => NOW });
    assert.equal(said.at(-1), '✅ #3: 1 no longer waits for you; 1 still waits.', 'the question still standing is what is left');
  } finally {
    fs.rmSync(shop, { recursive: true, force: true });
    fs.rmSync(told, { recursive: true, force: true });
  }
});
