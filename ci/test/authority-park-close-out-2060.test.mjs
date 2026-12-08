import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { manualStepRow } from '../../quality/journal.mjs';
import { mergeTitle } from '../../train/authority.mjs';
import { authorityHold } from '../../train/queue-authority.mjs';
import { stepOf } from '../../train/render.mjs';

const TRAIN = 7;
const PR = 9;
const CAR = 2060;
const HEAD = 'b'.repeat(40);
const TARGET = 'a'.repeat(40);
const BRANCH = 'train/0.8.0';
const NOW = '2026-12-05T09:00:00.000Z';

function row({ title, status = 'open', why = null, source = 'manual' }) {
  return manualStepRow({ train: TRAIN, step: '7:m1', ordinal: 1, issue: TRAIN, title, status, why,
    owner: 'owner', kind: 'decision', source, ts: NOW, recordedAt: NOW });
}

function queue(initial = []) {
  const latest = new Map(initial.map((r) => [r.step_id, r]));
  const writes = [];
  const authority = authorityHold({
    train: TRAIN, env: { RT_QUALITY_OFF: '' }, owners: null,
    refresh: () => null, inputs: async () => new Map([['authority_edit', 'none']]),
    steps: async () => [...latest.values()].map((r) => stepOf(r, new Set([TRAIN]))),
    write: async (rows) => {
      writes.push(...rows);
      for (const r of rows) latest.set(r.step_id, r);
      return { ok: true };
    },
    leases: async () => [], now: () => NOW,
    go: async () => assert.fail('Authority is unticked'),
    onIssue: () => assert.fail('the journal is enabled'),
  });
  const candidate = { pr: PR, target: BRANCH, head: HEAD, testedTarget: TARGET, log: () => {} };
  return {
    latest, writes,
    tested: () => authority.tested(candidate),
    park: () => authority.park({
      ...candidate, prHead: { branch: 'feat/2060-test', title: 'fix: the car (#2060)', local: 'car' },
      run: { pushing: true, candidate: { sha: HEAD, ref: 'refs/heads/candidate' } },
      sh: () => assert.fail('the candidate has already been published'),
    }),
  };
}

test('[2060-2037bc] a step the owner adds while tests run survives parking and the merge step gets a fresh id', async () => {
  const q = queue();
  assert.equal(await q.tested(), null, 'the candidate needs its tests');
  const added = row({ title: 'Read the deployment settings before release' });
  q.latest.set(added.step_id, added);

  const parked = await q.park();

  assert.deepEqual(q.latest.get('7:m1'), added, 'parking must preserve the concurrently added owner step');
  assert.equal(parked.step, '7:m2');
  assert.deepEqual(q.writes.map((r) => [r.step_id, r.status, r.source]), [['7:m2', 'open', 'authority']]);
  assert.equal(q.latest.get('7:m2').title, mergeTitle(PR, CAR, TRAIN));
});

test('[2060-2037bc] a merge step dropped by the owner while a changed candidate runs its tests stays dropped at park', async () => {
  const previous = row({ title: mergeTitle(PR, CAR, TRAIN), source: 'authority',
    why: `candidate ${'c'.repeat(40)} tested on ${BRANCH} at ${TARGET}` });
  const q = queue([previous]);
  assert.equal(await q.tested(), null, 'a changed candidate runs tests rather than reusing the parked result');
  const dropped = { ...row({ title: previous.title, status: 'dropped', why: 'Owner cancelled this merge', source: 'authority' }), recorded_at: '2026-12-05T09:01:00.000Z' };
  q.latest.set(dropped.step_id, dropped);

  const parked = await q.park();

  assert.deepEqual(q.latest.get('7:m1'), dropped, 'parking must not reopen the owner\'s dropped step');
  assert.equal(parked.step, '7:m1');
  assert.deepEqual(q.writes, [], 'a dropped step is held without rewriting it');
});
