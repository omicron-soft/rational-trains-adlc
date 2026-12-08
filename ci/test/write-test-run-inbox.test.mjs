// Imported first: the made-up names, before the code it tests.
import { FAKE, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openInbox } from '../../lib/inbox.mjs';
import { fileName, KINDS, SCHEMA_DIR } from '../../lib/result-file.mjs';
import { ingestInbox, LEDGER } from '../../quality/ingest-inbox.mjs';
import { rowsFor, testRunEnvelope, writeTestRun } from '../../quality/write-test-run.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const RUN = '2026-10-30T09-00-00Z_feat-1852-test-run-inbox_abc1234_0a1b2c';
const BUCKET = `${FAKE.project}-test-reports`;
const PREFIX = 'inbox/first/';
const AT = '2026-10-30T09:20:00.000Z';
const SUMMARY = {
  kind: 'app-tests',
  verdict: 'PASSED',
  branch: 'feat/1852-test-run-inbox',
  commit: 'abc1234',
  run: RUN,
  tests: { total: 8, passed: 7, failed: 1, skipped: 0 },
  files: { total: 3, failed: 1 },
  vitest: { status: 1, seconds: 90, wroteReport: true },
  lint: { status: 0, errors: 0, warnings: 0 },
  seconds: 140,
  failedGates: [],
};
const VERDICT = {
  tools: [{ tool: 'eslint', mode: 'enforce', state: 'ran', total: 3, seconds: 12, held: { baseline: 3 }, rules: [{ rule: 'no-unused-vars', severity: 'warning', count: 3, baseline: 3, held: true, change: 'same' }], metrics: { files: 120 } }],
};

function report() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w1852-'));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(SUMMARY));
  fs.copyFileSync(path.join(here, 'fixtures/vitest-small.json'), path.join(dir, 'vitest.json'));
  fs.mkdirSync(path.join(dir, 'coverage'));
  fs.copyFileSync(path.join(here, 'fixtures/coverage-summary-small.json'), path.join(dir, 'coverage', 'coverage-summary.json'));
  fs.writeFileSync(path.join(dir, 'static-verdict.json'), JSON.stringify(VERDICT));
  return dir;
}

/**
 * BigQuery and the reports bucket as the writer and the station call them; `down` answers a service's calls with 503.
 * @param {{ down?: 'bigquery' | 'storage' }} [o]
 */
function cloud({ down } = {}) {
  /** @type {{ table: string, rows: Record<string, any>[] }[]} */
  const inserts = [];
  /** @type {Map<string, string>} */
  const objects = new Map();
  const calls = { storage: 0 };
  /** @param {string | URL | Request} url @param {RequestInit} [init] */
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? 'GET';
    if (u.host === 'storage.googleapis.com') {
      calls.storage += 1;
      if (down === 'storage') return new Response('backend unavailable', { status: 503 });
      const o = `/storage/v1/b/${BUCKET}/o`;
      if (method === 'POST' && u.pathname === `/upload${o}` && u.searchParams.get('ifGenerationMatch') === '0') {
        const name = String(u.searchParams.get('name'));
        if (objects.has(name)) return new Response('', { status: 412 });
        objects.set(name, String(init.body));
        return Response.json({ name });
      }
      if (method === 'GET' && u.pathname === o) return Response.json({ items: [...objects.keys()].filter((n) => n.startsWith(String(u.searchParams.get('prefix')))).map((name) => ({ name })) });
      if (method === 'GET' && u.pathname.startsWith(`${o}/`)) {
        const body = objects.get(decodeURIComponent(u.pathname.slice(o.length + 1)));
        return body == null ? new Response('', { status: 404 }) : new Response(body);
      }
      throw new Error(`not a call a producer or the station makes on a bucket: ${method} ${u}`);
    }
    if (u.host !== 'bigquery.googleapis.com') throw new Error(`no network: ${method} ${u}`);
    if (down === 'bigquery') return new Response('{"error":{"message":"backend error"}}', { status: 503 });
    const table = /\/tables\/([a-z_]+)(\/insertAll)?$/.exec(u.pathname);
    if (method === 'GET' && table && !table[2]) return Response.json({ schema: { fields: JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, `${table[1]}.json`), 'utf8')) } });
    if (method === 'POST' && table?.[2]) {
      inserts.push({ table: table[1], rows: JSON.parse(String(init.body)).rows.map((/** @type {any} */ r) => r.json) });
      return Response.json({});
    }
    if (method === 'POST' && u.pathname.endsWith('/queries')) {
      const files = JSON.parse(String(init.body)).queryParameters[0].parameterValue.value.split(',');
      const held = rowsOf(LEDGER).filter((r) => files.includes(r.file));
      return Response.json({ jobComplete: true, schema: { fields: [{ name: 'file' }, { name: 'outcome' }] }, rows: held.map((r) => ({ f: [{ v: r.file }, { v: r.outcome }] })) });
    }
    throw new Error(`not a BigQuery call the writer or the station makes: ${method} ${u}`);
  };
  const rowsOf = (/** @type {string} */ t) => inserts.filter((i) => i.table === t).flatMap((i) => i.rows);
  const tables = () => Object.fromEntries([...new Set(inserts.map((i) => i.table))].filter((t) => t !== LEDGER).map((t) => [t, rowsOf(t)]));
  return { fetchImpl, inserts, objects, calls, rowsOf, tables };
}

/** A row without the two stamps the journal's writer adds, which a result file never carries. @param {Record<string, any>} row */
const unstamped = ({ repo, rt_version, plugin_version, node_version, settings_digest, ...row }) => row;

/** @param {ReturnType<typeof cloud>} c */
const ingest = (c) => ingestInbox({ box: openInbox({ env: { RT_INBOX: 'gcs' }, token: () => 't', fetchImpl: c.fetchImpl }), max: 50, token: () => 't', fetchImpl: c.fetchImpl, cfg: { deployment: null, repo: REPO }, now: () => new Date(AT) });

test('#1852 a cloud run leaves its direct rows and one result file, and ingest adds only a ledger row', async () => {
  const c = cloud();
  const dir = report();
  const result = await writeTestRun({ report: dir, run: RUN, inbox: 'gcs' }, { token: 't', fetchImpl: c.fetchImpl });
  assert.deepEqual([result.ok, result.runs, result.files, result.static], [true, 1, 3, 3]);
  assert.ok(result.coverage > 0, 'coverage rows written');
  const direct = c.tables();
  assert.deepEqual(Object.keys(direct).sort(), ['coverage_dirs', 'static_findings', 'test_files', 'test_runs']);

  assert.equal(c.objects.size, 1, 'one result file');
  const [[object, body]] = [...c.objects];
  const file = JSON.parse(body);
  assert.deepEqual(result.inbox, { ok: true, name: fileName(file), existed: false, where: `gs://${BUCKET}/${PREFIX}` });
  assert.equal(object, `${PREFIX}${fileName(file)}`);
  assert.deepEqual([file.kind, file.repo, file.subject, file.producer], ['test-run', REPO, { run_id: RUN, source: 'build' }, 'write-test-run.mjs']);
  assert.equal(KINDS[file.kind].mode, 'shadow');
  for (const [table, rows] of Object.entries(direct)) assert.deepEqual(file.rows[table], rows.map(unstamped), `${table}: the file's rows are the insert's`);
  assert.deepEqual(Object.keys(file.rows).sort(), Object.keys(direct).sort(), 'no table the insert did not write');

  const s = await ingest(c);
  assert.deepEqual([s.shadowed, s.appended, s.rejected, s.stopped], [1, 0, [], null]);
  const { settings_snapshots: snapshot, ...after } = c.tables();
  assert.deepEqual(after, direct, 'every table as it was before the ingest');
  assert.ok(file.settings_digest && file.settings.length, "the build's own digest and settings in the file");
  assert.deepEqual([...new Set(snapshot.map((r) => r.digest))], [file.settings_digest], "a shadow file's settings kept under its own digest");
  const ledger = c.rowsOf(LEDGER);
  assert.equal(ledger.length, 1);
  const [run] = direct.test_runs;
  assert.deepEqual(
    [ledger[0].outcome, ledger[0].event_id, JSON.parse(ledger[0].row_counts), ledger[0].tests_total, ledger[0].verdict, ledger[0].seconds],
    ['shadowed', file.event_id, Object.fromEntries(Object.entries(direct).map(([t, r]) => [t, r.length])), run.tests_total, run.verdict, run.run_seconds],
  );

  const again = await writeTestRun({ report: dir, run: RUN, inbox: 'gcs' }, { token: 't', fetchImpl: c.fetchImpl });
  assert.deepEqual([again.inbox.ok, again.inbox.existed, c.objects.size], [true, true, 1], 'the first file of the run stands');
  const second = await ingest(c);
  assert.deepEqual([second.shadowed, c.rowsOf(LEDGER).length], [0, 1], 'and is never ingested twice');
});

test('#1852 a failed put never fails the insert, and an insert that fails still puts the file', async () => {
  const dir = report();
  const storageDown = cloud({ down: 'storage' });
  const put503 = await writeTestRun({ report: dir, run: RUN, inbox: 'gcs' }, { token: 't', fetchImpl: storageDown.fetchImpl });
  assert.deepEqual([put503.ok, put503.runs, put503.files, put503.inbox.ok], [true, 1, 3, false]);
  assert.match(put503.inbox.error, /HTTP 503/);

  const refused = cloud();
  const badSpec = await writeTestRun({ report: dir, run: RUN, inbox: 'folder:relative' }, { token: 't', fetchImpl: refused.fetchImpl });
  assert.deepEqual([badSpec.ok, badSpec.runs, badSpec.inbox.ok, refused.calls.storage], [true, 1, false, 0]);
  assert.match(badSpec.inbox.error, /RT_INBOX/);

  const bqDown = cloud({ down: 'bigquery' });
  const insert503 = await writeTestRun({ report: dir, run: RUN, inbox: 'gcs' }, { token: 't', fetchImpl: bqDown.fetchImpl });
  assert.deepEqual([insert503.ok, insert503.inbox.ok, bqDown.objects.size], [false, true, 1]);
  assert.match(insert503.error, /503/);

  const plain = cloud();
  const today = await writeTestRun({ report: dir, run: RUN }, { token: 't', fetchImpl: plain.fetchImpl });
  assert.deepEqual([today.ok, 'inbox' in today, plain.calls.storage], [true, false, 0]);
  const empty = await writeTestRun({ report: dir, run: RUN, inbox: '' }, { token: 't', fetchImpl: plain.fetchImpl });
  assert.deepEqual(['inbox' in empty, plain.calls.storage], [false, 0], "run-tests.sh's empty RUN_INBOX puts none");

  const rows = rowsFor({ report: dir, run: RUN });
  assert.throws(() => testRunEnvelope({ ...rows, runs: [{ ...rows.runs[0], verdict: null }] }, { repo: REPO }), /test_runs\[0\] lacks verdict/);
});

test('#1852 the cloud build passes the reports bucket inbox to the writer alone', () => {
  const read = (/** @type {string} */ f) => fs.readFileSync(path.join(root, f), 'utf8');
  const yaml = read(`${systemPrefix()}ci/cloudbuild-tests.yaml`);
  assert.match(yaml, /^ {6}- 'RUN_INBOX=gcs'$/m);
  assert.doesNotMatch(yaml, /RT_INBOX=/);
  assert.match(read(`${systemPrefix()}ci/run-tests.sh`), /^ {2}node \$rt\/quality\/write-test-run\.mjs --report "\$src\/report" --run "\$\{RUN_DIR\}" --uploaded "\$uploaded" --inbox "\$\{RUN_INBOX:-\}" \|\| true$/m);
});
