// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { validateSnapshot } from '../../lib/status-schema.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { HAND_RUN, linksView, trainPane } from '../../hooks/train-pane.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { valuesOf } from '../../train/ingest.mjs';
import { heldBy } from '../../train/ops/core/base.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { digestOf } from '../../train/plan-digest.mjs';
import { build } from '../../train/snapshot.mjs';
import { stopComment } from '../../train/queue-stop.mjs';
import { stopOf } from '../../train/status/go-wait.mjs';
import { viewLines } from '../../train/watch/train-follow.mjs';

const WATCH = path.join(systemRoot(), 'train/watch/train-watch');
const AT = '2026-11-30T10:00:00.000Z';
const NOW = Date.parse(AT);
const ISSUE = `https://github.com/${REPO}/issues/1844`;
const GO_MOVED = "the go: train #1844's plan moved after the go of 2026-11-29T12:28:50Z by @owner (digest c3ea52104b95bfc3, now 1a2b993aecefe6a6): plan:1845:touches: a.mjs → a.mjs b.mjs. give a fresh go: untick one of its boxes and tick it again, or tick a box `Plan digest: <the digest>` under \"Before the start\" that names it";
const STOPPED = { body: stopComment(1874, GO_MOVED, 'The car stays at Ready for Deployment; nothing was merged.'), url: `${ISSUE}#issuecomment-7265129939`, createdAt: '2026-11-30T00:17:00Z' };
const RELEASED = { body: '**Released through the queue (#614):** PR #1874, v0.7.44, main at `d2c3d098`.', url: `${ISSUE}#issuecomment-7275870117`, createdAt: '2026-11-30T10:38:08Z' };
const TRAINS = [{ train_issue: '1844', state: 'running', state_at: '1764461820', kind: 'cart', short_name: 'Cart', version: '0.7.44' }];

const APPROVED = { 'plan:cars': '1845', lanes: 'none', 'plan:1845:depends': 'none', 'plan:1845:touches': 'a.mjs' };
const NOW_PLAN = { ...APPROVED, 'plan:1845:touches': 'a.mjs b.mjs' };
const grant = (/** @type {string} */ edit, /** @type {Record<string, string>} */ plan) => ({ go_edit: edit, [`go_grant:${edit}`]: `digest ${digestOf(new Map(Object.entries(plan)))} at 2026-11-29T12:28:50Z by owner`, [`go_plan:${edit}`]: JSON.stringify(plan) });
const FIRST_GO = { 'plan:cars': '1845', 'plan:1845:touches': 'a.mjs b.mjs', ...grant('E1', APPROVED) };
const DIGEST_NOW = digestOf(new Map(Object.entries(NOW_PLAN)));

/** The station's rows for #1844: the stop read from its comments (ingest's own values), then the go's. @param {any[]} comments @param {Record<string, string>} go */
function rowsOf(comments, go) {
  const stop = valuesOf(/** @type {any} */ ([{ train: 1844, stop: stopOf(comments) }]));
  return [...stop, ...Object.entries(go).map(([input, value]) => ({ train: 1844, input, value }))].map((v) => ({ train_issue: String(v.train), input: v.input, value: v.value, said_at: AT }));
}

/** @param {any[]} inputs @param {any[]} [roles] */
function snapshotOf(inputs, roles = []) {
  const rows = { cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], roles, events: [], inputs, trains: TRAINS };
  const beat = { at: '2026-11-30T00:04:00.000Z', line: 'waiting on the release queue', done: 2, total: 2, account: null };
  return build({ trains: TRAINS }, /** @type {any} */ ({ by: 'heartbeat', at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: { 1844: beat }, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: { rows: [], at: AT, error: null }, inputsAt: AT, inputsReadAt: AT, status: { rows, error: null }, previous: null, question: null }));
}

const viewsOf = (/** @type {any} */ status) => allViews({ fetched_at: AT, calls: { status: { ok: true, data: { status, snapshot: { at: AT } } } } });
const E = new Proxy({}, { get: (_, type) => (/** @type {any} */ props) => ({ type, props }) });
const paneOf = (/** @type {any} */ views) => JSON.stringify(trainPane({ plugin: { root: '/p' } }, E, { views, cols: 100, now: NOW, error: null, hub: hubView(), links: linksView() }));
const ROLES = [{ train_issue: '1844', ts: '2026-11-29T12:30:00Z', detail: 'conductor claude-opus-5-5 high developers claude-opus-5-5 medium' }];

/** train-watch -s over this snapshot, with no conductor window (tmux finds none) and GitHub unread. @param {any} snap */
function watchOnce(snap) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'go-wait-1875-'));
  try {
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.mkdirSync(path.join(dir, 'state'));
    fs.writeFileSync(path.join(dir, 'state', 'snapshot.json'), JSON.stringify(snap));
    for (const tool of ['tmux', 'gh']) fs.writeFileSync(path.join(dir, 'bin', tool), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const r = spawnSync('bash', [WATCH, '1844', '-s'], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: dir, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, TRAIN_WATCH_STATE_DIR: path.join(dir, 'state'), TERM: 'xterm', COLUMNS: '100' } });
    return r.stdout;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// protects: [1875-c4bc0e] cart #1844 held ten hours at the go while the card read "stalled? quiet 596 min" and the pane "no conductor"
test('[1875-c4bc0e] a stop at the go reads "waits for your go" with the digest now, the stop and what to do, until a fresh go or a later comment clears it', () => {
  const snap = snapshotOf(rowsOf([STOPPED], FIRST_GO), ROLES);
  assert.deepEqual(validateSnapshot(snap), []);
  const t = snap.status.trains[0];
  assert.deepEqual([t.queue_stop?.pr, t.queue_stop?.url, t.go_check?.ok, t.go_check?.digest], [1874, STOPPED.url, false, DIGEST_NOW]);
  const what = `waits for your go: the plan moved after the go (digest ${DIGEST_NOW})`;
  const action = `tick \`Plan digest: ${DIGEST_NOW}\` under Before the start, or untick and tick a box`;
  assert.deepEqual(snap.status.waiting, [{ kind: 'release_go', train: 1844, car: null, what, since: STOPPED.createdAt, link: STOPPED.url, action }]);

  const views = viewsOf(snap.status);
  const lv = views.line.running[0].liveness;
  assert.equal(lv.quiet_min, 596, "the quiet of #1844's card");
  assert.deepEqual([lv.level, lv.wait], ['waits', { kind: 'release_go', md: what, link: STOPPED.url, action }], 'never stalled?');
  assert.equal(views.triage.find((/** @type {any} */ i) => i.wait === 'release_go')?.md, `${what} · [the stop](${STOPPED.url})`);
  const pane = paneOf(views);
  assert.ok(pane.includes('"children":" WAITS FOR YOU "'), 'the badge, as the band reads it');
  assert.ok(pane.includes('waits for your go') && pane.includes(DIGEST_NOW) && !/stalled/.test(pane), pane);
  assert.deepEqual(viewLines(snap, 'snapshot.json', 1844).filter((l) => l.startsWith('WAIT\t')), [`WAIT\t${what} · ${action}\t${STOPPED.url}`]);
  assert.match(watchOnce(snap), new RegExp(`^waits for your go: the plan moved after the go \\(digest ${DIGEST_NOW}\\) · .* · ${STOPPED.url.replace(/[.#]/g, '\\$&')}$`, 'm'), 'the terminal view');

  const fresh = snapshotOf(rowsOf([STOPPED], { ...FIRST_GO, ...grant('E2', NOW_PLAN) }), ROLES);
  assert.deepEqual([fresh.status.trains[0].queue_stop?.pr, fresh.status.trains[0].go_check?.ok], [1874, true], 'the stop stands; no queue ran');
  assert.deepEqual(fresh.status.waiting, [], 'a fresh valid grant clears the wait on refresh');
  assert.equal(viewsOf(fresh.status).line.running[0].liveness.level, 'stalled', 'with no hold left, the quiet is stalled? again');
  for (const later of [[STOPPED, RELEASED], [STOPPED, { ...STOPPED, body: stopComment(1874, 'the worktree has uncommitted changes: commit or move them first', 'The car stays at Ready for Deployment; nothing was merged.') }]]) {
    assert.deepEqual(snapshotOf(rowsOf(later, FIRST_GO), ROLES).status.waiting, [], 'a later release or stop supersedes it');
  }

  const older = structuredClone(snap.status);
  for (const x of older.trains) for (const k of ['queue_stop', 'go_check']) delete x[k];
  older.waiting = [];
  older.trains[0].closeout = { state: 'filed', issue: 1880, steps: null, boxes: null, holds: ['3 "Migrations" open', '7 "Owner" open'] };
  assert.deepEqual(viewsOf(older).line.running[0].liveness.wait, { kind: 'closeout', md: 'waits: close-out held by 3 "Migrations" open +1 more', link: null, action: null }, 'an older snapshot reads, and other holds stay visible');
});

// protects: [1875-c4bc0e] a filed close-out reading "its train is running" as an owner hold, hiding stalled? on every running train (S1, C1)
test('[1875-c4bc0e] a running train with a filed close-out waits only on a hold the owner clears', () => {
  const lvOf = (/** @type {Record<string, string>} */ co) => viewsOf(snapshotOf(rowsOf([], { closeout: '#1880', ...co }), ROLES).status).line.running[0].liveness;
  const ticked = lvOf({ closeout_boxes: '2 boxes' });
  assert.deepEqual([ticked.level, ticked.wait], ['stalled', null], 'its own running is no owner hold');
  assert.deepEqual(lvOf({ closeout_boxes: '2 boxes, open 3' }).wait, null, '#1949: a box is the conductor\'s to tick');
  assert.equal(lvOf({}).level, 'stalled', 'boxes not read hold nothing the owner can clear');
});

// protects: [1875-aeb5ff] the close-out line reading "held by 7", which names no hold
test('[1875-aeb5ff] "held by" names the first hold and counts the rest', () => {
  assert.equal(heldBy(['3 "Migrations" open']), 'held by 3 "Migrations" open');
  const status = structuredClone(snapshotOf(rowsOf([], {})).status);
  status.trains[0].closeout = { state: 'filed', issue: 1880, steps: null, boxes: null, holds: ['3 "Migrations" open', '4 "Supabase functions" open', '7 "Owner" open'] };
  assert.equal(viewsOf(status).details[1844].closeout.held, 'held by 3 "Migrations" open +2 more');
});

// protects: [1875-04501e] a cart run by hand by design reading the amber "no conductor" as if its conductor were lost
test('[1875-04501e] a train no dispatcher started reads "run by hand" in grey, in the pane and the terminal', () => {
  const hand = snapshotOf(rowsOf([], {}));
  assert.equal(hand.status.trains[0].roles, null);
  const views = viewsOf(hand.status);
  assert.equal(views.line.running[0].liveness.hand, true);
  assert.ok(paneOf(views).includes(JSON.stringify({ size: 'footnote', dimColor: true, children: HAND_RUN }).slice(1, -1)), 'grey: dimColor');
  assert.deepEqual(viewLines(hand, 'snapshot.json', 1844).filter((l) => l.startsWith('HAND\t')), ['HAND\trun by hand']);
  assert.match(watchOnce(hand), /^train #1844: run by hand: no conductor window/m);

  const started = snapshotOf(rowsOf([], {}), ROLES);
  assert.equal(viewsOf(started.status).line.running[0].liveness.hand, false);
  assert.ok(!paneOf(viewsOf(started.status)).includes(HAND_RUN));
  assert.match(watchOnce(started), /^train #1844: no conductor is running/m, 'a dispatcher start with no window is still no conductor');
});
