// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { storageCalls, TOKEN_MAX_AGE_MS, tokenHolder, unauthorized, withToken } from '../../lib/gcloud.mjs';
import { recordDoneOnce, stampTrainCars, tokenStep } from '../../quality/prod-verify.mjs';

const source = () => {
  let n = 0;
  const asked = () => `t${(n += 1)}`;
  return Object.assign(asked, { count: () => n });
};

test('[1943-e52eb4] a held token older than the limit is asked again before the next call', () => {
  let clock = 0;
  const token = source();
  const held = tokenHolder({ token, now: () => clock });
  assert.equal(held.get(), 't1');
  clock = TOKEN_MAX_AGE_MS - 1;
  assert.equal(held.get(), 't1');
  clock = TOKEN_MAX_AGE_MS;
  assert.equal(held.get(), 't2');
  assert.equal(token.count(), 2);
  assert.ok(TOKEN_MAX_AGE_MS < 60 * 60_000);
});

test('[1943-6d2aa5] a 401 gets one new token and one retry; a second 401 is reported as before', async () => {
  const held = tokenHolder({ token: source(), now: () => 0 });
  const seen = [];
  const once = await withToken(held, async (t) => {
    seen.push(t);
    if (t === 't1') throw new Error('query: 401 Request had invalid authentication credentials.');
    return ['row'];
  });
  assert.deepEqual([once, seen], [['row'], ['t1', 't2']]);
  const twice = withToken(held, async (t) => {
    seen.push(t);
    throw new Error('query: 401 Request had invalid authentication credentials.');
  });
  await assert.rejects(twice, /query: 401/);
  assert.deepEqual(seen, ['t1', 't2', 't2', 't3']);
  await assert.rejects(withToken(held, async () => assert.fail('query: 403 denied')), /403/);
  assert.equal(unauthorized('PR #401 closes no issue'), false);
});

test('[1943-6d2aa5] a train run whose board fields answer 401 asks once more, on a new token', async () => {
  let clock = 0;
  const token = source();
  const tokens = tokenHolder({ token, now: () => clock });
  const fields = [];
  const summaries = [];
  const RELEASE = { number: 703, title: 'v0.5.1.0 train: Watchlist (#504)', state: 'MERGED', headRefName: 'train/0.5.1', baseRefName: 'main', createdAt: '2026-10-09T12:44:48Z', mergedAt: '2026-10-09T12:55:54Z', mergeCommit: { oid: 'a'.repeat(40) }, closingIssuesReferences: { nodes: [] }, namedIssue: { number: 504, createdAt: '2026-10-05T10:00:00Z' } };
  const PR = (number, closes) => ({ number, title: `car ${number}`, headRefName: `feat/${closes}-x`, createdAt: '2026-10-09T03:17:50Z', closingIssuesReferences: { nodes: [{ number: closes, parent: { number: 504 } }] } });
  const gh = (args) => {
    if (args[1] === 'graphql') return { data: { repository: { pullRequests: { pageInfo: { hasNextPage: false }, nodes: [PR(648, 548), PR(650, 500)] } } } };
    if (/check-runs/.test(args[1])) return { check_runs: [] };
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const r = await stampTrainCars(703, {
    post: true,
    gh,
    fetchImpl: () => ({ node: RELEASE }),
    subsImpl: () => ({ issues: [{ number: 548 }, { number: 500 }] }),
    recordImpl: async () => ({ ok: true }),
    fieldsImpl: async (pr, o) => {
      fields.push([pr, o.token]);
      if (o.token === 't1') return { ok: false, error: 'query: 401 Request had invalid authentication credentials.' };
      return { ok: true, values: {} };
    },
    summaryImpl: async (pr, o) => {
      summaries.push([pr, o.token]);
      clock += TOKEN_MAX_AGE_MS;
      return { ok: true, issue: pr };
    },
    sessionsImpl: async () => new Map(),
    statusImpl: async () => {},
    closeImpl: () => '',
    tokens,
    fallbackTs: '2026-10-09T13:00:00Z',
    sleep: () => {},
    log: () => {},
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(fields, [[648, 't1'], [648, 't2'], [650, 't3']]);
  assert.deepEqual(summaries, [[648, 't2'], [650, 't3']]);
  assert.deepEqual(r.cars.map((c) => c.ok), [true, true]);
});

test("[1943-6d2aa5] recordDoneOnce's read takes the run's holder and a new token on a 401", async () => {
  const tokens = tokenHolder({ token: source(), now: () => 0 });
  const asked = [];
  const queryImpl = async (_sql, o) => {
    asked.push(o.token);
    if (o.token === 't1') throw new Error('query: 401 Request had invalid authentication credentials.');
    return [];
  };
  const done = await recordDoneOnce({ event_id: '1:status_done', detail: '#1' }, { queryImpl, recordImpl: async () => ({ ok: true }), token: tokens });
  assert.deepEqual([done, asked], [{ written: true, warning: null }, ['t1', 't2']]);
});

test('[1943-63bfd3] Cloud Storage calls hold their token no longer than the limit, and ask again on a 401', async () => {
  let clock = 0;
  const token = source();
  const sent = [];
  const fetchImpl = async (_url, init) => {
    sent.push(init.headers.Authorization);
    return { status: init.headers.Authorization === 'Bearer t2' ? 401 : 200, ok: init.headers.Authorization !== 'Bearer t2' };
  };
  const { call } = storageCalls({ token, fetchImpl, now: () => clock });
  await call('u1');
  await call('u2');
  clock = TOKEN_MAX_AGE_MS;
  const res = await call('u3', { method: 'POST', body: 'x' });
  assert.equal(res.status, 200);
  assert.deepEqual(sent, ['Bearer t1', 'Bearer t1', 'Bearer t2', 'Bearer t3']);
});

// protects: carEnd's later steps (train status, history, the lease release) running when gcloud gives no token (#1957 S1/C1)
test('[1943-6d2aa5] a token gcloud cannot give is the step\'s warning, not a failure of the end', async () => {
  const lines = [];
  const tokens = tokenHolder({ token: () => { throw new Error('gcloud gave no access token for x\nmore'); }, now: () => 0 });
  const step = await tokenStep(tokens, async () => assert.fail('no call without a token'), (l) => lines.push(l));
  assert.deepEqual([step, lines], [{ ok: false, error: 'gcloud gave no access token for x' }, ['!! gcloud gave no access token for x']]);
  let n = 0;
  const renewFails = tokenHolder({ token: () => { if ((n += 1) > 1) throw new Error('gcloud gave no access token'); return 't1'; }, now: () => 0 });
  const after401 = await tokenStep(renewFails, async () => ({ ok: false, error: 'query: 401 Request had invalid authentication credentials.' }), () => {});
  assert.deepEqual(after401, { ok: false, error: 'gcloud gave no access token' });
});
