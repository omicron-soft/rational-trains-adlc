import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';

import { activateCommand, activeMarker, loadRounds, roundsFile, roundsOfRows, saveCache, withCached, writeJournal } from '../lib/round-loader.mjs';
import { recordRounds } from '../lib/rounds-import.mjs';
import { machineRounds } from '../lib/rounds-machine.mjs';
import { query, reviewRoundsSql } from '../../quality/journal.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const [H1, H2, H3] = ['1', '2', '3'].map((c) => c.repeat(40));
const round = (/** @type {string} */ head) => ({ head, recordedAt: '2026-11-25T08:00:00.000Z', sonnet: { ran: true, gate: 'PASS', kept: 0, real: 0, false: 0, pending: 0, realCritical: 0, focus: 'general' }, places: [], findings: [], known: [] });
const posted = async (/** @type {number} */ pr, /** @type {string[]} */ heads) => assert.equal((await recordRounds(pr, heads.map(round), { recordedAt: '2026-11-25T09:00:00.000Z', importImpl: async () => null, env: {} }))?.own.ok, true);
const journalHeads = async (/** @type {number} */ pr) => roundsOfRows(await query(reviewRoundsSql([pr]).rounds, { token: 'sqlite', from: 'write' }), { imported: true }).rounds?.map((r) => r.head);
const cached = (/** @type {number} */ pr, /** @type {string[]} */ heads) => saveCache(roundsFile(pr), heads.map(round));

// protects: a round an unposted report saved before the activation, never imported because its PR was in the journal, lost to the activation
test('the machine step writes a rounds file\'s round the journal lacks before it records the first activation, and activates nothing when it cannot', async () => {
  const stop = { importImpl: async () => ({ done: true }), activateImpl: async () => assert.fail('no activation while a rounds file is not reconciled'), env: {} };
  const thrown = await machineRounds({
    ...stop,
    reconcileImpl: async () => {
      throw new Error('the journal is unreachable');
    },
  });
  assert.match(thrown.left.join('\n'), /^the review rounds' reconciliation: the journal is unreachable; the next machine step tries again, or node \S+car-report\.mjs --machine-rounds once it is fixed$/);
  const half = await machineRounds({ ...stop, reconcileImpl: async () => ({ written: [], failed: ["PR #9: the journal's newest write of its rounds has a round missing"] }) });
  assert.match(half.left.join('\n'), /^the review rounds' reconciliation: PR #9: the journal's newest write of its rounds has a round missing; the next machine step tries again/);

  await posted(72, [H1]);
  cached(72, [H1, H2]);
  /** @type {string[] | undefined} */
  let atActivation;
  const r = await machineRounds({ activateImpl: async (o) => ((atActivation = await journalHeads(72)), activateCommand(o)) });
  assert.deepEqual(r.left, []);
  assert.equal(r.did[1], "the review rounds' reconciliation: PR #72: a round of the rounds file the journal lacked, written to it");
  assert.match(r.did[2], /^the review rounds' activation: the journal is their authority from /);
  assert.deepEqual(atActivation, [H1, H2], 'in the journal before the activation is recorded');
  assert.deepEqual((await machineRounds()).did.slice(1, 2), [`the review rounds' activation: the journal is their authority already (activated on ${os.hostname()}): nothing written to it`], 'a second run reconciles nothing');
});

// protects: a two-round cache replaced by a journal holding one of its rounds, so the car merges on fewer rounds than it had
test('after the activation the loader writes the cached round the journal lacks and reads both, saying so', async () => {
  assert.ok(fs.existsSync(activeMarker()));
  await posted(71, [H1]);
  cached(71, [H1, H2]);
  /** @type {string[]} */
  const said = [];
  const loaded = await loadRounds(71, { warn: (line) => said.push(line) });
  assert.deepEqual([loaded.from, loaded.refusal, loaded.rounds?.map((r) => r.head)], ['journal', null, [H1, H2]]);
  assert.deepEqual(said, ['PR #71: the journal lacked 1 round of rounds-71.json (2222222), now written to it with its own, 2 in all (#1794)']);
  fs.rmSync(roundsFile(71));
  assert.deepEqual((await loadRounds(71, { keep: false })).rounds?.map((r) => r.head), [H1, H2], 'the journal holds both now');
  const merged = withCached([H1, H3].map(round), [H1, H2].map(round));
  assert.deepEqual([merged.missing.map((r) => r.head), merged.rounds.map((r) => r.head)], [[H2], [H1, H2, H3]], 'the missing round after the cached round before it');
});

// protects: a reconciling write stamped before another host's newer or clock-skewed row, or overtaken by its later write, read as done (Codex's C1, C2)
test("the loader's write lands after the newest row it read, and one overtaken by another host's write is merged again", async () => {
  const at = (/** @type {string} */ stamp) => async (/** @type {number} */ pr, /** @type {string[]} */ heads) => assert.equal((await recordRounds(pr, heads.map(round), { recordedAt: stamp, importImpl: async () => null, env: {} }))?.own.ok, true);
  await at('2099-01-01T00:00:00.000Z')(74, [H1]);
  cached(74, [H1, H2]);
  assert.deepEqual((await loadRounds(74, { warn: () => {} })).rounds?.map((r) => r.head), [H1, H2]);
  assert.deepEqual(await journalHeads(74), [H1, H2], 'newer than a row from a clock ahead of this one');

  await posted(75, [H1]);
  cached(75, [H1, H2]);
  let overtaken = false;
  const racing = async () => {
    const j = await writeJournal();
    return { ...j, write: async (/** @type {object} */ tables) => {
      const done = await j.write(tables);
      if (!overtaken) await at('2098-01-01T00:00:00.000Z')(75, [H1, H3]);
      overtaken = true;
      return done;
    } };
  };
  assert.deepEqual((await loadRounds(75, { journal: racing, warn: () => {} })).rounds?.map((r) => r.head), [H1, H2, H3]);
  assert.deepEqual(await journalHeads(75), [H1, H2, H3], "the other host's round and this one's, both in the newest write");
});

// protects: rounds an older release wrote to the file after a rollback, replaced on the next upgrade by the journal's older rounds
test('after a rollback below the activation release, the next upgrade keeps the rounds the older release saved to the file', async () => {
  await posted(73, [H1]);
  cached(73, [H1, H2, H3]);
  const again = await machineRounds();
  assert.deepEqual([again.left, again.did[1]], [[], "the review rounds' reconciliation: PR #73: a round of the rounds file the journal lacked, written to it"]);
  /** @type {string[]} */
  const said = [];
  assert.deepEqual((await loadRounds(73, { warn: (line) => said.push(line) })).rounds?.map((r) => r.head), [H1, H2, H3]);
  assert.deepEqual([said, await journalHeads(73)], [[], [H1, H2, H3]], 'the machine step wrote them; the loader had nothing to add');
});
