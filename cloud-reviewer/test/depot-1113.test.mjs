// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { validateSnapshot } from '../../lib/status-schema.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { closeOutStates } from '../../quality/project-fields.mjs';
import { holdsOf } from '../../train/close-out-close.mjs';
import { boxesOf, closeOutHolds, dispatchHolds, ledgerOf } from '../../train/holds.mjs';
import { LEDGER_FILE as KEPT, ledgerLine, valuesOf } from '../../train/ingest.mjs';
import { build, LEDGER_FILE } from '../../train/snapshot.mjs';
import { depotOf } from '../../train/status/depot-view.mjs';
import { DISPOSABLE } from '../../train/uninstall.mjs';

const AT = '2026-11-13T10:00:00.000Z';
const BODIES = {
  usual: '- [x] **0. Mobile sweep**\n- [x] **1. Codex**\n- [ ] **2b. The release**\n- [ ] **3. Migrations** not needed\n- [ ] **7. Steps**\n',
  extra: '- [x] **0. Sweep**\n* [ ] **0d. A box no strip shows**\n+ [x] **9. Another**\n- [ ] **9. Another, twice**\n',
  absent: 'No numbered box here.\n- [ ] a box without a number\n',
  hidden: '<!--\n- [ ] **4. Supabase functions**\n-->\n```\n- [ ] **5. Mail**\n```\n- [x] **6. Report**\n',
};
const STEPS = [
  { stepId: '1:m1', train: 1, status: 'open', issue: null, ordinal: null, title: 'Flip the flag', kind: 'decision' },
  { stepId: '2:7.1', train: 1, status: 'open', issue: 2, ordinal: 1, title: 'Deploy it', kind: 'cloud_deploy' },
];
/** The station's road: its close-out read as closeOutStates reads it, written as valuesOf writes it, read back as the snapshot does. */
const stationBoxes = (/** @type {string} */ body) => {
  const gh = () => JSON.stringify([{ number: 2, title: 'Close-out: train #1', body, state: 'OPEN' }]);
  const value = valuesOf([{ train: 1, closeout: /** @type {any} */ (closeOutStates({ gh }).get(1)) }]).find((v) => v.input === 'closeout_boxes')?.value;
  return boxesOf(value);
};

// protects: the depot reading a close-out as closable, or held, otherwise than close-out-close.mjs would on the same facts
test("#1113 the snapshot's close-out holds are the closer's: extra, absent and hidden boxes, 2b at arrival, journal steps and their kinds", () => {
  for (const [name, body] of Object.entries(BODIES)) {
    for (const state of ['arrived', 'running', null]) {
      const closer = holdsOf({ row: /** @type {any} */ (state ? { state } : null), body, steps: /** @type {any} */ (STEPS) });
      assert.deepEqual(closeOutHolds({ state, boxes: stationBoxes(body), steps: STEPS }), closer, `${name}, ${state}`);
    }
  }
  assert.deepEqual(stationBoxes(BODIES.extra), { count: 4, open: ['0d', '9'] }, 'boxes outside the strip, and the same number twice');
  assert.match(holdsOf({ row: /** @type {any} */ ({ state: 'arrived' }), body: BODIES.absent, steps: [] }).join(), /no numbered step found/);
  assert.deepEqual(closeOutHolds({ state: 'arrived', boxes: null, steps: null }), ["its close-out's numbered boxes were not read", 'its journal steps were not read'], 'unread is a hold, never a pass');
  assert.equal(boxesOf('too long'), null);
});

const train = (/** @type {number} */ n, /** @type {string} */ state, /** @type {string | null} */ version) => ({ train_issue: n, state, state_at: AT, kind: null, short_name: `T${n}`, version, arrived_at: state === 'arrived' ? AT : null });
const input = (/** @type {number} */ n, /** @type {string} */ name, /** @type {string} */ value) => ({ train_issue: n, input: name, value, said_at: AT });
const LEDGER_GAP = { at: AT, answer: { ok: false, envs: { dev: { missing: [] }, prod: { missing: ['20261101000000_x.sql'] } } } };
/** @param {{ trains: any[], inputs?: any[], steps?: any[], ledger?: any }} o */
const statusOf = ({ trains, inputs = [], steps = [], ledger = null }) => {
  const rows = { cars: [], reviews: [], tests: [], costs: [], steps, gates: [], handbacks: [], inputs, trains };
  const state = { by: /** @type {const} */ ('reader'), at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, inputs: null, inputsAt: null, status: { rows, error: null }, inbox: { rows: [], at: AT, error: null }, productLabel: null, telemetry: null, ledger, previous: null };
  const snap = build({ trains }, state);
  assert.deepEqual(validateSnapshot(snap), []);
  return snap.status;
};

// protects: a declared step read as a hold the signal makes, a hold dropped for want of a declaration, or evidence not read passing as clean
test('#1113 dispatch holds: the signal\'s previous train and evidence only, a declaration apart, unread evidence named', () => {
  const declared = [{ step_id: '890:m1', train_issue: 890, status: 'open', title: 'Apply the migration', kind: 'migration', blocks: 'next train' }];
  const quiet = statusOf({ trains: [train(880, 'closed', '0.8.8'), train(890, 'arrived', '0.8.9')], inputs: [input(890, 'go', 'x'), input(890, 'manual', 'open')], steps: declared, ledger: { at: AT, answer: { ok: true, envs: { dev: { missing: [] }, prod: { missing: [] } } } } });
  assert.deepEqual(quiet.dispatch, [{ train: null, version: null, previous: 890, previous_state: 'arrived', holds: [], unread: [] }], 'a journal-only declaration holds nothing');
  assert.equal(quiet.trains.find((t) => t.train === 890).manual.open[0].blocks, 'next train', 'and it stays beside its step');

  const never = 'the migration ledger: the station has not read the migration ledger here yet';
  const marked = statusOf({ trains: [train(870, 'closed', '0.8.7'), train(880, 'arrived', '0.8.8'), train(890, 'arrived', '0.8.9'), train(900, 'draft', '0.9.0'), train(910, 'ready', null)], inputs: [input(880, 'go', 'x'), input(880, 'blocks:881', 'next train'), input(890, 'go', 'x'), input(890, 'blocks:892', 'next train'), input(890, 'blocks:893', 'closed')] });
  assert.deepEqual(marked.dispatch.map((d) => [d.train, d.previous, d.holds.map((h) => h.from), d.unread]), [
    [910, null, [], ['#910 has no version, so its previous train is not known', never]],
    [900, 890, ['blocks:892'], [never]],
  ], "ready first; 900 follows 890, whose open marked sub-issue holds it, and 880's mark holds nothing");
  assert.deepEqual(marked.dispatch[1].holds[0], { from: 'blocks:892', train: 890, issue: 892, env: null, files: null, since: AT });

  const held = statusOf({ trains: [train(860, 'closed', '0.8.6'), train(870, 'closed', '0.8.7'), train(880, 'arrived', '0.8.8'), train(900, 'draft', '0.9.0')], inputs: [input(870, 'go', 'x'), input(870, 'blocks:871', 'next train')], ledger: LEDGER_GAP });
  assert.deepEqual(held.dispatch[0].holds, [{ from: 'migration-ledger', train: null, issue: null, env: 'prod', files: ['20261101000000_x.sql'], since: AT }], 'a ledger gap holds with no declaration anywhere');
  assert.deepEqual([held.dispatch[0].previous, held.dispatch[0].unread], [880, ["#880's sub-issues: the station has not read their Blocks lines"]]);
  const ledger = statusOf({ trains: [train(890, 'arrived', '0.8.9')], ledger: { at: AT, answer: { ok: false, envs: { dev: { error: 'HTTP 401' }, prod: { missing: [] } } } } });
  assert.deepEqual([ledger.ledger.state, ledger.dispatch[0].unread], ['read', ["#890's sub-issues: the station has not read their Blocks lines", 'the migration ledger on dev: HTTP 401']]);
  assert.deepEqual([ledgerOf({ at: AT, error: 'exit 1' }).state, ledgerOf({ at: AT, answer: { off: true } }).state, ledgerOf(null).state], ['unread', 'off', 'unread']);
  assert.deepEqual(dispatchHolds({ trains: [], blocksOf: () => ({ read: true, open: [] }), ledger: ledgerOf(LEDGER_GAP) }).map((d) => [d.previous, d.holds.length]), [[null, 1]], "a deployment's first train is held by the ledger too");
});

// protects: the station's ledger reading lost between the tick and the snapshot, or a failed read kept as a clean one
test('#1113 the station keeps the signal\'s ledger reading, a failure as its error, under the name the builder reads', () => {
  assert.equal(KEPT, LEDGER_FILE);
  assert.ok(DISPOSABLE.test(KEPT), 'the uninstall removes it');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depot-1113-'));
  const file = path.join(dir, KEPT);
  assert.equal(ledgerLine({ file, read: () => LEDGER_GAP.answer, now: () => new Date(AT) }), null);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), LEDGER_GAP);
  ledgerLine({ file, read: () => { throw new Error('migration-ledger.mjs gave no answer (exit 1)'); }, now: () => new Date(AT) });
  assert.deepEqual(ledgerOf(JSON.parse(fs.readFileSync(file, 'utf8'))), { state: 'unread', read_at: AT, dev: null, prod: null, why: 'migration-ledger.mjs gave no answer (exit 1)' });
  assert.match(ledgerLine({ file: path.join(file, 'below-a-file'), read: () => ({}) }) ?? '', /^ledger: .* was not saved/);
});

// protects: the depot's list dropping a tail rule, a done train, an unread one, or reading a snapshot from before its holds as clean
test("#1113 depotOf: the skill's order, every rule of the tail kept, a done train shown done, an older snapshot said", () => {
  const status = statusOf({
    trains: [train(870, 'closed', '0.8.7'), train(880, 'arrived', '0.8.8'), train(890, 'arrived', '0.8.9'), train(900, 'running', '0.9.0')],
    inputs: [input(870, 'manual', 'unread'), input(870, 'manual:unread:the migration ledger', 'unread'), input(870, 'manual:line:apply the cron by hand', 'open'), input(880, 'manual', 'done'), input(890, 'manual', 'open'), input(890, 'manual:car:#893', 'open'), input(890, 'manual:migration:20261101000000_x.sql', 'open')],
    ledger: LEDGER_GAP,
  });
  const got = depotOf(status);
  assert.deepEqual(got.trains.map((t) => [t.train, t.depot, t.manual.open.map((s) => s.rule)]), [[870, 'open', ['line']], [880, 'done', []], [890, 'open', ['car', 'migration']]]);
  assert.deepEqual(got.trains[0].manual.unread, ['the migration ledger']);
  assert.deepEqual(got.on_the_way.map((t) => t.train), [900]);
  assert.deepEqual(depotOf({ ...status, dispatch: undefined, ledger: undefined }, 880).why, 'the snapshot carries no dispatch holds or ledger reading yet: a newer snapshot writes them');
  for (const file of ['train/status/depot-view.mjs', 'train/holds.mjs']) {
    const text = fs.readFileSync(path.join(systemRoot(), file), 'utf8');
    assert.doesNotMatch(text, /\bgh(Text|Now|-bounded)?\b|github|child_process|writeFile|from '[^']*\/(board|signal|ingest|project-fields|gh|migration-ledger)\.mjs'/i, `${file}: no tracker, no ledger tool, no write`);
  }
});
