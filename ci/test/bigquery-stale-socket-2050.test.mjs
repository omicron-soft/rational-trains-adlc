import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { query } from '../../quality/bigquery.mjs';

const OPTIONS = { token: 't', project: 'example-project', retryMs: 0, pollMs: 0 };
const SQL = 'SELECT @value AS value';
const PARAMS = { value: 'answer' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STALE_CODES = ['EPIPE', 'ECONNRESET', 'UND_ERR_SOCKET'];

const socketError = (code) => new TypeError('fetch failed', { cause: Object.assign(new Error(`write ${code}`), { code }) });
const row = (value) => ({ f: [{ v: value }] });
const answer = (value, extra = {}) => Response.json({ jobComplete: true, schema: { fields: [{ name: 'value' }] }, rows: [row(value)], ...extra });

function scripted(steps) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    assert.ok(calls.length <= steps.length, 'no unplanned retry');
    const step = steps[calls.length - 1];
    if (step instanceof Error) throw step;
    return typeof step === 'function' ? step(url, init) : step;
  };
  return { calls, fetchImpl };
}

const ask = (fake, more = {}) => query(SQL, { ...OPTIONS, params: PARAMS, fetchImpl: fake.fetchImpl, ...more });

for (const code of STALE_CODES) {
  test(`[2050-db9de0] a first POST rejected with cause.code ${code} retries once and returns rows`, async () => {
    const fake = scripted([socketError(code), answer('recovered')]);
    assert.deepEqual(await ask(fake), [{ value: 'recovered' }]);
    assert.equal(fake.calls.length, 2);
    assert.equal(fake.calls[0].init.method, 'POST');
    assert.equal(fake.calls[1].url, fake.calls[0].url);
    assert.equal(fake.calls[1].init.body, fake.calls[0].init.body, 'the same submission is retried');
  });

  for (const phase of ['poll', 'page']) {
    test(`[2050-10119b] a ${phase} GET rejected with cause.code ${code} retries that GET alone`, async () => {
      const first = phase === 'poll'
        ? Response.json({ jobComplete: false, jobReference: { jobId: 'job-2050', location: 'EU' } })
        : answer('first', { jobReference: { jobId: 'job-2050', location: 'EU' }, pageToken: 'next /+' });
      const fake = scripted([first, socketError(code), answer('last')]);
      assert.deepEqual(await ask(fake), phase === 'poll' ? [{ value: 'last' }] : [{ value: 'first' }, { value: 'last' }]);
      assert.equal(fake.calls.length, 3);
      assert.equal(fake.calls.filter(({ init }) => init.method === 'POST').length, 1);
      assert.equal(fake.calls[1].url, fake.calls[2].url);
      const url = new URL(fake.calls[1].url);
      assert.ok(url.pathname.endsWith('/queries/job-2050'));
      if (phase === 'page') assert.equal(url.searchParams.get('pageToken'), 'next /+');
      for (const { url: target, init } of fake.calls.slice(1)) {
        assert.equal(init.method ?? 'GET', 'GET');
        assert.equal(init.body, undefined);
        assert.equal(new URL(target).searchParams.has('requestId'), false);
      }
    });
  }
}

for (const phase of ['POST', 'page']) {
  const prefix = () => phase === 'POST' ? [] : [answer('first', { jobReference: { jobId: 'job-2050' }, pageToken: 'next' })];

  for (const code of STALE_CODES) {
    test(`[2050-552ae0] a second ${code} rejection on ${phase} escapes unchanged after two attempts`, async () => {
      const first = socketError(code);
      const last = new TypeError('second socket failed', { cause: { code } });
      const before = prefix();
      const fake = scripted([...before, first, last]);
      await assert.rejects(ask(fake), (error) => error === last && error.message === 'second socket failed');
      assert.equal(fake.calls.length, before.length + 2);
    });
  }

  const terminalErrors = [
    Object.assign(new Error('deadline exceeded'), { name: 'TimeoutError' }),
    Object.assign(new Error('request aborted'), { name: 'AbortError' }),
    Object.assign(socketError('EPIPE'), { name: 'TimeoutError' }),
    Object.assign(socketError('ECONNRESET'), { name: 'AbortError' }),
    socketError('ENOTFOUND'),
    socketError('EAI_AGAIN'),
    socketError('ECONNREFUSED'),
    new TypeError('fetch failed without a cause'),
    Object.assign(new Error('top-level EPIPE is not cause.code'), { code: 'EPIPE' }),
    new Error('an error message mentioning EPIPE is not cause.code'),
  ];
  for (const original of terminalErrors) {
    test(`[2050-552ae0] ${phase} does not retry ${original.name}: ${original.cause?.code ?? original.message}`, async () => {
      const before = prefix();
      const fake = scripted([...before, original]);
      await assert.rejects(ask(fake), (error) => error === original && error.message === original.message);
      assert.equal(fake.calls.length, before.length + 1);
    });
  }

  for (const status of [400, 401, 403, 404, 429]) {
    test(`[2050-7be1f7] a ${status} response on ${phase} is never retried`, async () => {
      const before = prefix();
      const fake = scripted([...before, Response.json({ error: { message: 'refused' } }, { status })]);
      await assert.rejects(ask(fake), (error) => error.message === `${phase === 'POST' ? 'query' : 'query: page 2'}: ${status} refused`);
      assert.equal(fake.calls.length, before.length + 1);
    });
  }

  for (const recovered of [true, false]) {
    test(`[2050-7be1f7] a 5xx response on ${phase} keeps exactly one retry (${recovered ? 'recovery' : 'still unavailable'})`, async () => {
      const before = prefix();
      const fake = scripted([
        ...before,
        Response.json({ error: { message: 'unavailable' } }, { status: 503 }),
        recovered ? answer('last') : Response.json({ error: { message: 'still unavailable' } }, { status: 502 }),
      ]);
      if (recovered) assert.deepEqual(await ask(fake), phase === 'POST' ? [{ value: 'last' }] : [{ value: 'first' }, { value: 'last' }]);
      else await assert.rejects(ask(fake), /502 still unavailable$/);
      assert.equal(fake.calls.length, before.length + 2);
    });
  }
}

for (const failure of ['EPIPE', '503']) {
  test(`[2050-db9de0] a DML ${failure} retry reuses its UUID and returns the original affected count without applying twice`, async () => {
    const remembered = new Map();
    let remaining = 3;
    let mutations = 0;
    const apply = (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.requestId && remembered.has(body.requestId)) return remembered.get(body.requestId);
      const result = { jobComplete: true, numDmlAffectedRows: String(remaining) };
      remaining = 0;
      mutations += 1;
      if (body.requestId) remembered.set(body.requestId, result);
      return result;
    };
    const fake = scripted([
      (url, init) => {
        apply(url, init);
        if (failure === 'EPIPE') throw socketError('EPIPE');
        return Response.json({ error: { message: 'reply lost after execution' } }, { status: 503 });
      },
      (url, init) => Response.json(apply(url, init)),
    ]);
    const sql = 'DELETE FROM `example-project.example_dataset.pending` WHERE value = @value';
    assert.deepEqual(await query(sql, { ...OPTIONS, params: PARAMS, fetchImpl: fake.fetchImpl }), [{ affected: '3' }]);
    assert.equal(fake.calls.length, 2);
    assert.equal(mutations, 1);
    const bodies = fake.calls.map(({ init }) => JSON.parse(init.body));
    assert.match(bodies[0].requestId, UUID);
    assert.deepEqual(bodies[1], bodies[0], 'requestId, SQL and parameters all survive the retry unchanged');
    assert.equal(bodies[0].query, sql);
    assert.equal(bodies[0].parameterMode, 'NAMED');
    assert.deepEqual(bodies[0].queryParameters, [{ name: 'value', parameterType: { type: 'STRING' }, parameterValue: { value: 'answer' } }]);
  });
}

test('[2050-db9de0] separate query invocations use distinct UUIDs even for identical SQL and parameters', async () => {
  const fake = scripted([answer('one'), answer('two')]);
  assert.deepEqual(await ask(fake), [{ value: 'one' }]);
  assert.deepEqual(await ask(fake), [{ value: 'two' }]);
  const ids = fake.calls.map(({ init }) => JSON.parse(init.body).requestId);
  for (const id of ids) assert.match(id, UUID);
  assert.notEqual(ids[0], ids[1]);
});

for (const failure of ['EPIPE', '503']) {
  test(`[2050-db9de0] a POST is never resubmitted after the 15-minute deduplication window (${failure})`, async () => {
    let clock = 1_000_000;
    const fake = scripted([
      () => {
        clock += 15 * 60_000 + 1;
        if (failure === 'EPIPE') throw socketError('EPIPE');
        return Response.json({ error: { message: 'late unavailable response' } }, { status: 503 });
      },
      answer('unsafe replay'),
    ]);
    await assert.rejects(ask(fake, { now: () => clock }));
    assert.equal(fake.calls.length, 1, 'an expired requestId cannot make a replay safe');
  });
}
