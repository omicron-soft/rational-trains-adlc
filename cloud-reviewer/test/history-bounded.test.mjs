// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { readHistory, updateHistory } from '../../quality/history.mjs';
import { boundedRead, CLOUD_BUDGET } from '../../quality/bounded-read.mjs';
import { HISTORY_MARK } from '../../quality/summary.mjs';
import { trainScorecard } from '../../quality/train-status.mjs';

// #1460: a car's end held 6.8 GB on 2026-11-21, in updateHistory's reads of the scorecard and the railgun views.
const NOW = '2026-11-21T01:00:00.000Z';
const over = async () => {
  throw new Error('over its 120 s budget, stopped');
};

const quiet = async (fn) => {
  const errs = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (errs.push(String(s)), true);
  try {
    return [await fn(), errs.join('')];
  } finally {
    process.stderr.write = write;
  }
};

const writesOf = (asked) => (args) => (asked.push(args.slice(0, 2).join(' ')), args[0] === 'issue' && args[1] === 'list' ? JSON.stringify([{ number: 7, body: `${HISTORY_MARK}\n` }]) : '');
const edits = (asked) => asked.filter((a) => a.startsWith('issue edit') || a.startsWith('issue create'));

test('the history read past its budget, the journal written here (RT_GCP_PROJECT=none): nothing posted, says why, never throws', async () => {
  const asked = [];
  const reads = [];
  const readImpl = (r) => (reads.push(r), over());
  const [r, said] = await quiet(() => updateHistory({ post: true, token: 't', syncImpl: async () => ({ ok: true }), ghImpl: writesOf(asked), on: () => true, readImpl, writes: () => 'sqlite' }));
  assert.deepEqual([r.ok, r.error], [false, 'over its 120 s budget, stopped']);
  assert.deepEqual(edits(asked), []);
  assert.deepEqual(reads.map((x) => [path.basename(new URL(x.module).pathname), x.name, x.args?.token, x.args?.strict]), [['history.mjs', 'refreshTwins', undefined, undefined], ['history.mjs', 'readHistory', 't', true]]);
  assert.match(said, /== quality history: the materialised twins were not rebuilt \(over its 120 s budget, stopped\): the heavy parts are read live/);
  assert.match(said, /== quality history: not posted \(over its 120 s budget, stopped\); nothing else is affected/);
});

// protects: two trains whose Quality history was never posted, every queue run "over its 512 MB budget" (#1599)
test('the history read past its budget is read once more from BigQuery, strict, and posted naming its store', async () => {
  const asked = [];
  const reads = [];
  const data = await readHistory({ token: 't', queryImpl: async () => [], store: 'sqlite' });
  const readImpl = async (r) => (reads.push(r), r.args.from === 'write' ? JSON.parse(JSON.stringify(data)) : over());
  const [r, said] = await quiet(() => updateHistory({ post: true, token: 't', now: NOW, syncImpl: async () => ({ ok: true }), ghImpl: writesOf(asked), on: () => true, readImpl, writes: () => 'bigquery' }));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(reads.map((x) => [x.name, x.args.strict, x.args.from ?? null, x.budget ?? null]), [['readHistory', true, null, null], ['readHistory', true, 'write', CLOUD_BUDGET]]);
  assert.deepEqual(edits(asked), ['issue edit']);
  assert.match(r.body.trimEnd().split('\n').at(-1), /^_Read from `\w+` \(BigQuery\): the local copy's history is over its budget \(over its 120 s budget, stopped\)\._$/);
  assert.match(said, /the local copy is over its budget \(over its 120 s budget, stopped\); read from BigQuery/);
});

test('a history read that fails for any other reason still posts nothing, and reads BigQuery no more', async () => {
  const asked = [];
  const reads = [];
  const readImpl = async (r) => (reads.push(r), Promise.reject(new Error('fetch failed within its 512 MB budget')));
  const [r] = await quiet(() => updateHistory({ post: true, token: 't', syncImpl: async () => ({ ok: true }), ghImpl: writesOf(asked), on: () => true, readImpl, writes: () => 'bigquery' }));
  assert.deepEqual([r.ok, r.error, reads.length, edits(asked)], [false, 'fetch failed within its 512 MB budget', 1, []]);
});

// protects: the BigQuery retry posting a history that left out its scorecard or speed for an auth, transport or runtime error (the grill, G5)
test("the BigQuery retry is as strict as the first read: the scorecard's or the speed's failure fails the history, nothing written", async () => {
  for (const [view, message] of [['v_train_scorecard', 'query: 401 Request had invalid authentication credentials'], ['v_train_scorecard', 'fetch failed'], ['v_railgun', "Cannot read properties of undefined (reading 'map')"], ['v_railgun_trains', 'query: 503 Service Unavailable']]) {
    const asked = [];
    const queryImpl = async (sql, o) => {
      const text = String(sql.bigquery ?? sql);
      if (o.from !== 'write' && text.includes('.v_trains`')) throw new Error('over its 512 MB budget, stopped');
      if (o.from === 'write' && new RegExp(`\\.${view}\``).test(text)) throw new Error(message);
      return [];
    };
    const [r] = await quiet(() => updateHistory({ post: true, token: 't', queryImpl, syncImpl: async () => ({ ok: true }), ghImpl: writesOf(asked), on: () => true, writes: () => 'bigquery' }));
    assert.deepEqual([r.ok, r.error, edits(asked)], [false, message, []], `${view}: ${message}`);
  }
});

test("the train status's scorecard past its budget is read once more from BigQuery; with the journal written here it goes out without", async () => {
  const rows = [{ train_issue: 9, release_version: '0.9.0', released: 'true', cars: 1, merged: 1 }];
  const reads = [];
  const readImpl = async (o) => (reads.push(o.from ?? 'read'), o.from === 'write' ? rows : over());
  const [block] = await quiet(() => trainScorecard(9, { token: 't', gh: () => '[]', now: NOW, readImpl, writes: () => 'bigquery' }));
  assert.deepEqual(reads, ['read', 'write']);
  assert.match(block, /Scorecard/);
  reads.length = 0;
  const [none, said] = await quiet(() => trainScorecard(9, { token: 't', gh: () => '[]', now: NOW, readImpl, writes: () => 'sqlite' }));
  assert.deepEqual([none, reads], ['', ['read']]);
  assert.match(said, /the scorecard was not read \(over its 120 s budget, stopped\)/);
});

test('with the history off, the discovery read is bounded too, and its failure is said', async () => {
  const reads = [];
  const [r, said] = await quiet(() => updateHistory({ post: true, token: 't', syncImpl: async () => ({ ok: true }), ghImpl: () => '', on: () => false, readImpl: (x) => (reads.push(x.name), over()) }));
  assert.deepEqual([r.ok, r.off, r.discovery], [true, true, null]);
  assert.deepEqual(reads, ['readRailgun']);
  assert.match(said, /off; the speed figures were not read \(over its 120 s budget, stopped\), no discovery comment/);
});

test('what the bounded read returns is the history, rendered as before', async () => {
  const data = await readHistory({ token: 't', queryImpl: async () => [], store: 'sqlite' });
  const r = await updateHistory({ token: 't', now: NOW, on: () => true, readImpl: async () => JSON.parse(JSON.stringify(data)) });
  assert.equal(r.ok, true);
  assert.equal(typeof r.body, 'string');
});

test('a bounded history read lets only a schema gap leave a part out; anything else fails the whole read (the grill, G1)', async () => {
  const failing = (message) => async (sql) => {
    if (String(sql.bigquery ?? sql).includes('v_train_scorecard')) throw new Error(message);
    return [];
  };
  await assert.rejects(readHistory({ token: 't', store: 'sqlite', strict: true, queryImpl: failing('out of memory') }), /out of memory/);
  await assert.rejects(readHistory({ token: 't', store: 'sqlite', strict: true, queryImpl: failing("Cannot read properties of undefined (reading 'map')") }), /reading 'map'/);
  const [gap, said] = await quiet(() => readHistory({ token: 't', store: 'sqlite', strict: true, queryImpl: failing('no such table: v_train_scorecard') }));
  assert.equal(gap.scorecard, null);
  assert.match(said, /the scorecard was not read \(no such table: v_train_scorecard\); the rest goes out/);
  for (const bigquery of ['query: 404 Not found: Table example-project:quality.v_train_scorecard was not found in location EU', 'query: 400 Unrecognized name: static_run_id at [1:8]', 'query: 400 Name released not found inside s at [3:4]']) {
    const [left] = await quiet(() => readHistory({ token: 't', store: 'bigquery', strict: true, queryImpl: failing(bigquery) }));
    assert.equal(left.scorecard, null, bigquery);
  }
  const [loose] = await quiet(() => readHistory({ token: 't', store: 'sqlite', queryImpl: failing('out of memory') }));
  assert.equal(loose.scorecard, null);
});

/** A stand-in module whose export `read` is `body`. */
function reader(body) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1460-')), 'reader.mjs');
  fs.writeFileSync(file, `export async function read() {\n${body}\n}\n`);
  return pathToFileURL(file).href;
}

test('SQLite growing its own memory past the budget is stopped in the child, never in the caller', async () => {
  const sql = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 6000000) SELECT length(group_concat(hex(randomblob(64)))) AS s FROM n';
  const module = reader(`const { DatabaseSync } = await import('node:sqlite');
return new DatabaseSync(':memory:').prepare(${JSON.stringify(sql)}).get().s;`);
  await assert.rejects(boundedRead({ module, name: 'read', budget: { ms: 60_000, rssMb: 200, heapMb: 1024 } }), /over its 200 MB budget, stopped/);
});

test('the child past its memory budget ends itself, with no core dump, and says so', async () => {
  const module = reader('const keep = [];\nfor (;;) {\n  keep.push(Buffer.alloc(16 * 1048576, 1));\n  await new Promise((r) => setImmediate(r));\n}');
  await assert.rejects(boundedRead({ module, name: 'read', budget: { ms: 60_000, rssMb: 200, heapMb: 1024 } }), /over its 200 MB budget, stopped/);
});

test("the bounded read calls any module's export with its arguments, out of this process", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1460-')), 'reader.mjs');
  fs.writeFileSync(file, 'export async function twice({ n }) { return { n: n * 2, pid: process.pid, word: "żółw" }; }\n');
  const got = await boundedRead({ module: pathToFileURL(file).href, name: 'twice', args: { n: 21 } });
  assert.deepEqual([got.n, got.word], [42, 'żółw']);
  assert.notEqual(got.pid, process.pid);
});
