import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { carSummary } from '../../quality/car-summary.mjs';
import { FIELDS, markTrain, projectFields, readManual } from '../../quality/project-fields.mjs';
import { stampTrainCars } from '../../quality/prod-verify.mjs';

const CAR = { pr: 703, car_issue: 504, train_issue: 7, branch: 'feat/504-x', merge_commit: 'abc1234', opened_at: '2026-10-09T08:50:47.000Z' };

/** @param {string[]} seen */
const spyQuery = (seen) => async (/** @type {any} */ sql, /** @type {any} */ o) => (seen.push(`${/cars_latest` WHERE (\w+)/.exec(String(sql))?.[1] ?? 'other'}:${o?.from ?? 'read'}`), []);

// protects: the release's summary posted from the local copy, without the rows carEnd wrote seconds before (#1445 L1/L2)
test('#1445 carSummary reads the store it is told to, every PR of the car; carEnd and stampTrainCars ask for the write store', async () => {
  const seen = [];
  const readCarImpl = async (/** @type {number} */ n, /** @type {any} */ o) => (seen.push(`car ${n}:${o.from}`), { car: { ...CAR, pr: n }, reviews: [], findings: [], tests: [], events: [], rounds: [], costs: null, railgun: null });
  const queryImpl = async (/** @type {any} */ _sql, /** @type {any} */ o) => (seen.push(`others:${o.from}`), [{ pr: '702' }]);
  const r = await carSummary(703, { token: 't', queryImpl, readCarImpl, from: 'write', now: '2026-10-09T10:00:00Z' });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(seen, ['car 703:write', 'others:write', 'car 702:write']);

  const source = fs.readFileSync(new URL('../../quality/prod-verify.mjs', import.meta.url), 'utf8');
  assert.match(source, /carSummary\(pr, \{ post: true, from: 'write'[ ,}]/, "carEnd's summary reads the write store");

  const release = { number: 705, title: 'v0.5.99.0 train: Pilot (#7)', state: 'MERGED', headRefName: 'train/0.5.99', baseRefName: 'main', createdAt: '2026-10-25T09:00:00Z', mergedAt: '2026-10-25T09:30:00Z', mergeCommit: { oid: 'a'.repeat(40) }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: 7 } };
  const gh = (/** @type {string[]} */ args) => {
    if (args[1] === 'graphql') return { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [{ number: 703, title: 'car', headRefName: 'feat/504-x', createdAt: '2026-10-25T08:00:00Z', closingIssuesReferences: { nodes: [{ number: 504, parent: { number: 7 } }] } }] } } } };
    if (/check-runs/.test(args[1])) return { check_runs: [] };
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const asked = [];
  const none = (/** @type {string} */ key) => (key === 'productionUrl' || key === 'previewProject' ? 'none' : null);
  const stamped = await stampTrainCars(705, { post: true, fact: none, fallbackTs: '2026-10-25T09:31:00.000Z', gh, fetchImpl: () => ({ node: release }), subsImpl: () => ({ issues: [{ number: 504 }] }), recordImpl: async () => ({ ok: true }), readCarImpl: async (n) => ({ car: { pr: n, car_issue: 504 }, events: [], reviews: [], tests: [] }), fieldsImpl: async () => ({ ok: true, values: {} }), summaryImpl: async (_pr, o) => (asked.push(o?.from), { ok: true, body: '', issue: 504 }), sessionsImpl: async () => new Map(), statusImpl: async () => {}, closeImpl: () => '', sleep: () => {}, log: () => {}, token: 't' });
  assert.equal(stamped.ok, true, stamped.error);
  assert.deepEqual(asked, ['write']);
});

// protects: a new open manual step losing its train's mark because --post decided from the local copy (#1445 C1)
test("#1445 readManual reads the store it is told to; markTrain and projectFields --post ask for the write store", async () => {
  const seen = [];
  const journalImpl = async (/** @type {number[]} */ _t, /** @type {any} */ o) => (seen.push(`journal:${o.from}`), { trains: new Map(), steps: new Map() });
  await readManual(7, { issue: { body: '**Manual:** none', subIssues: [] }, gh: () => '{"data":{}}', queryImpl: spyQuery(seen), token: 't', journalImpl, from: 'write' });
  assert.deepEqual(seen.slice(0, 2), ['journal:write', 'train_issue:write']);

  const marks = [];
  await markTrain(7, { gh: () => '{}', token: 't', manualImpl: async (_t, o) => (marks.push(o?.from), { manual: null }) });
  assert.deepEqual(marks, ['write']);

  const from = [];
  const issue = { url: 'u', title: 'Train', body: '**Version:** 0.5.1', createdAt: '2026-10-09T00:00:00Z', projectItems: { nodes: [{ id: 'I', project: { number: 2 } }] }, subIssues: { nodes: [], pageInfo: { hasNextPage: false } } };
  const gh = (/** @type {string[]} */ args) => (args[1] === 'view' && args[0] === 'pr' ? JSON.stringify({ files: [], headRefName: 'feat/504-x', mergeCommit: { oid: 'abc1234' } }) : args[0] === 'project' && args[1] === 'view' ? 'P' : args[0] === 'project' ? JSON.stringify({ fields: Object.keys(FIELDS).map((name, i) => ({ name, id: `F${i}` })) }) : args[0] === 'issue' ? 't' : JSON.stringify({ data: { repository: { issue } } }));
  const quiet = process.stderr.write;
  process.stderr.write = () => true;
  try {
    await projectFields(703, {
      post: true,
      gh,
      readCarImpl: async () => ({ car: CAR, events: [], reviews: [], tests: [] }),
      queryImpl: async () => [],
      sessionsImpl: async () => new Map(),
      recordImpl: async () => ({ ok: true }),
      diffImpl: () => null,
      token: 't',
      startImpl: async (_t, o) => (from.push(`start:${o?.from}`), '2026-10-09'),
      versionsImpl: async (_t, o) => (from.push(`versions:${o?.from}`), ['0.5.1']),
      manualImpl: async (_t, o) => (from.push(`manual:${o?.from}`), { manual: null, facts: null }),
    });
  } finally {
    process.stderr.write = quiet;
  }
  assert.deepEqual(from, ['start:write', 'versions:write', 'manual:write']);
});
