// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { folderTransport, gcsTransport, httpsTransport, inbox, isInboxName, openInbox, PROCESSED, putResult } from '../../lib/inbox.mjs';
import { envelope, fileName } from '../../lib/result-file.mjs';
import { ConfigError, inboxSpec, loadSettings, REGISTRY, SYSTEM_FILE } from '../../lib/settings.mjs';
import { productRoot } from '../../lib/system-root.mjs';

const AT = '2026-10-30T02:50:00.000Z';
/** @param {string} run @param {number} [total] */
const result = (run, total = 10) =>
  envelope({ kind: 'test-run', repo: 'acme/widgets', subject: { run_id: run, source: 'build' }, rows: { test_runs: [{ run_id: run, recorded_at: AT, source: 'build', verdict: 'PASSED', from_summary: true, tests_total: total }] }, producer: 'inbox.test.mjs', version: '0.4.0', now: new Date(AT) });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-1850-'));
const quiet = () => {
  /** @type {string[]} */
  const lines = [];
  return { lines, warn: (/** @type {string} */ l) => lines.push(l) };
};

function standInGcs({ bucket = 'bkt', pageSize = 2 } = {}) {
  /** @type {Map<string, string>} */
  const objects = new Map();
  /** @type {{ method: string, path: string, query: Record<string, string>, auth: string | undefined }[]} */
  const calls = [];
  /** @param {string | URL | Request} url @param {RequestInit} [init] */
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? 'GET';
    const query = Object.fromEntries(u.searchParams);
    calls.push({ method, path: u.pathname, query, auth: /** @type {Record<string, string>} */ (init.headers)?.Authorization });
    if (method === 'POST' && u.pathname === `/upload/storage/v1/b/${bucket}/o`) {
      if (query.ifGenerationMatch === '0' && objects.has(query.name)) return new Response('', { status: 412 });
      objects.set(query.name, String(init.body));
      return new Response(JSON.stringify({ name: query.name, generation: '1' }));
    }
    if (method === 'GET' && u.pathname === `/storage/v1/b/${bucket}/o`) {
      const all = [...objects.keys()].filter((n) => n.startsWith(query.prefix) && !(query.delimiter === '/' && n.slice(query.prefix.length).includes('/'))).sort();
      const from = Number(query.pageToken ?? 0);
      const next = from + pageSize < all.length ? { nextPageToken: String(from + pageSize) } : {};
      return new Response(JSON.stringify({ items: all.slice(from, from + pageSize).map((name) => ({ name })), ...next }));
    }
    const object = new RegExp(`^/storage/v1/b/${bucket}/o/([^/]+)$`).exec(u.pathname);
    if (method === 'GET' && object && query.alt === 'media') {
      const name = decodeURIComponent(object[1]);
      return objects.has(name) ? new Response(objects.get(name)) : new Response('', { status: 404 });
    }
    return new Response('not a call the inbox makes', { status: 400 });
  };
  return { objects, calls, fetchImpl };
}

const transports = {
  folder: () => {
    const dir = tmp();
    return { dir, transport: folderTransport(dir) };
  },
  gcs: () => {
    const gcs = standInGcs();
    return { gcs, transport: gcsTransport({ bucket: 'bkt', prefix: 'inbox/first/', token: () => 'stand-in-token', fetchImpl: gcs.fetchImpl }) };
  },
};

for (const [kind, make] of Object.entries(transports)) {
  // protects: one interface over both transports: a put is listed, read back whole, and skipped once the ledger names it
  test(`${kind}: put, list, read, and list skipping the names the ledger holds`, async () => {
    const box = inbox(make().transport);
    const a = result('run-a');
    const b = result('run-b');
    const c = result('run-c');
    for (const file of [a, b, c]) assert.deepEqual(await box.put(file), { ok: true, name: fileName(file), existed: false, where: box.where });
    const names = [a, b, c].map(fileName).sort();
    assert.deepEqual(await box.list(), names);
    assert.deepEqual(await box.read(fileName(b)), b);
    assert.deepEqual(await box.list([fileName(a), fileName(c)]), [fileName(b)]);
    assert.equal(await box.read(fileName(result('never-put'))), null);
  });

  // protects: a producer's failed put never fails its own work
  test(`${kind}: a put of a file the station would refuse, or into a broken store, says so and never throws`, async () => {
    const { lines, warn } = quiet();
    const box = inbox(make().transport, { warn });
    const bad = await box.put({ ...result('run-a'), producer: '' });
    assert.equal(bad.ok, false);
    assert.match(lines.join('\n'), /not put in .*producer is not a non-empty string.*nothing else is affected/);
    const broken = inbox({ ...make().transport, write: async () => Promise.reject(new Error('disk full')) }, { warn });
    assert.deepEqual(await broken.put(result('run-a')), { ok: false, error: 'disk full' });
    assert.deepEqual(await box.list(), []);
  });

  // protects: a name read or claimed is one fileName() builds, never a path
  test(`${kind}: read and claim refuse a name that is not a result file's`, async () => {
    const box = inbox(make().transport);
    for (const name of ['../secrets.json', 'processed/test-run.0123456789abcdef0123456789abcdef.json', 'test-run.xyz.json', 'other.0123456789abcdef0123456789abcdef.json']) {
      assert.equal(isInboxName(name), false, name);
      await assert.rejects(box.read(name), /not a result file's name/);
      await assert.rejects(box.claim(name), /not a result file's name/);
    }
  });
}

test('folder: claim moves the file to processed/, a put again replaces it, and stray files are not listed', async () => {
  const { dir, transport } = transports.folder();
  const box = inbox(transport);
  assert.deepEqual(await inbox(folderTransport(path.join(dir, 'not-yet'))).list(), []);
  const a = result('run-a');
  const name = fileName(a);
  await box.put(a);
  const again = result('run-a', 11);
  assert.equal((await box.put(again)).existed, true);
  assert.deepEqual(await box.read(name), again);
  fs.writeFileSync(path.join(dir, `.${name}.1.ab.part`), '{');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  assert.deepEqual(await box.list(), [name]);
  assert.equal(await box.claim(name), true);
  assert.deepEqual(await box.list(), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, PROCESSED, name), 'utf8')), again);
  assert.equal(await box.claim(name), false);
  fs.writeFileSync(path.join(dir, fileName(result('run-b'))), '{not json');
  await assert.rejects(box.read(fileName(result('run-b'))), /is not JSON/);
});

test('gcs: only object create (never over an existing one), get and list; claim moves nothing and calls nothing', async () => {
  const { gcs, transport } = transports.gcs();
  const box = inbox(transport);
  const a = result('run-a');
  const name = fileName(a);
  await box.put(a);
  await box.put(result('run-b'));
  await box.put(result('run-c'));
  gcs.objects.set('inbox/first/deeper/test-run.0123456789abcdef0123456789abcdef.json', '{}');
  gcs.objects.set('inbox/other/test-run.0123456789abcdef0123456789abcdef.json', '{}');
  const second = await box.put(result('run-a', 11));
  assert.deepEqual(second, { ok: true, name, existed: true, where: 'gs://bkt/inbox/first/' });
  assert.deepEqual(await box.read(name), a, 'the first file of an event stands');
  assert.equal((await box.list()).length, 3, 'three pages of two, deeper folders and other prefixes left out');
  const before = gcs.calls.length;
  assert.equal(await box.claim(name), false);
  assert.equal(gcs.calls.length, before);
  assert.ok(gcs.calls.length > 0);
  for (const call of gcs.calls) {
    assert.equal(call.auth, 'Bearer stand-in-token');
    const create = call.method === 'POST' && call.path === '/upload/storage/v1/b/bkt/o' && call.query.ifGenerationMatch === '0' && call.query.uploadType === 'media';
    const get = call.method === 'GET' && (call.path === '/storage/v1/b/bkt/o' || call.query.alt === 'media');
    assert.ok(create || get, `${call.method} ${call.path} ${JSON.stringify(call.query)}`);
    assert.doesNotMatch(call.path, /copyTo|rewriteTo|compose/);
  }
});

test('gcs: an error from the store is a warning to a producer and an error to the station', async () => {
  const denied = async () => new Response('Forbidden', { status: 403 });
  const { lines, warn } = quiet();
  const box = inbox(gcsTransport({ bucket: 'bkt', prefix: 'inbox/first/', token: () => 't', fetchImpl: denied }), { warn });
  const put = await box.put(result('run-a'));
  assert.equal(put.ok, false);
  assert.match(lines[0], /not put in gs:\/\/bkt\/inbox\/first\/ \(writing test-run\.[0-9a-f]{32}\.json: HTTP 403 Forbidden\)/);
  await assert.rejects(box.list(), /listing inbox\/first\/: HTTP 403/);
});

// protects: a token or an envelope sent over anything but https, and an answer's body reaching what the caller prints
test('https: any other address is refused; one POST per write, the token in its header, each status in fixed words', async () => {
  for (const url of ['http://stand-in.test/v1/cars', 'ftp://stand-in.test/v1/', 'stand-in.test/v1/', 'https://']) assert.throws(() => httpsTransport({ url, token: 't' }), /is not an https:\/\/ address/, url);
  const statuses = [202, 409, 400, 401, 413, 429, 503, 418];
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const status = statuses[calls.length - 1];
    return new Response(JSON.stringify(status === 400 ? { error: 'invalid', fields: ['car.prs', 'a value, not a name'] } : { error: 'BODY-MARKER' }), { status });
  };
  const box = httpsTransport({ url: 'https://stand-in.test/v1/cars', token: 'stand-in-token', fetchImpl });
  const answers = [];
  for (const _ of statuses) answers.push(await box.write('telemetry-car.json', '{"v":1}'));
  assert.deepEqual(answers.map((a) => [a.status, a.words, a.existed]), [[202, 'taken', false], [409, 'taken before', true], [400, 'refused: car.prs', false], [401, 'unknown or revoked token', false], [413, 'too large', false], [429, 'too many for now', false], [503, 'did not answer (503)', false], [418, 'answered 418', false]]);
  assert.ok(!answers.some((a) => a.words.includes('BODY-MARKER')));
  for (const { url, init } of calls) assert.deepEqual([url, init.method, init.headers.authorization, init.body, init.redirect], ['https://stand-in.test/v1/cars', 'POST', 'Bearer stand-in-token', '{"v":1}', 'error']);
  assert.deepEqual([await box.names(), await box.read('x'), await box.claim('x'), await box.reject('x', 'why')], [[], null, false, false], 'write-only');
  const anonymous = httpsTransport({ url: 'https://stand-in.test/v1/register', fetchImpl: async (_url, init) => (calls.push({ init }), Promise.reject(new TypeError('fetch failed'))) });
  assert.deepEqual(await anonymous.write('register', '{}'), { existed: false, status: null, words: 'did not answer', json: null });
  assert.equal(calls.at(-1).init.headers.authorization, undefined, 'no token, no Authorization');
});

test('RT_INBOX: folder:<path>, gcs:<bucket>/<prefix> or gcs; the system default is a folder in the home', () => {
  assert.deepEqual(inboxSpec('folder:~/.rational-trains/inbox'), { transport: 'folder', path: '~/.rational-trains/inbox' });
  assert.deepEqual(inboxSpec('folder:/var/lib/rt/inbox'), { transport: 'folder', path: '/var/lib/rt/inbox' });
  assert.deepEqual(inboxSpec('gcs:my-bucket/inbox/acme'), { transport: 'gcs', bucket: 'my-bucket', prefix: 'inbox/acme/' });
  assert.deepEqual(inboxSpec('gcs:my-bucket/inbox/acme/'), { transport: 'gcs', bucket: 'my-bucket', prefix: 'inbox/acme/' });
  assert.deepEqual(inboxSpec('gcs'), { transport: 'gcs', bucket: null, prefix: null });
  for (const bad of ['', 'folder:', 'folder:relative/x', 'folder:~/../x', 'gcs:', 'gcs:bkt', 'gcs:bkt/', 'gcs:Bad_Bucket/x', 'gcs:bkt/../x', 'gcs:bkt//x', 's3:bkt/x', 'gcs:bkt/a b']) assert.equal(inboxSpec(bad), null, bad);
  const entry = REGISTRY.find((e) => e.variable === 'RT_INBOX');
  assert.deepEqual(entry?.readers, ['rational-trains/lib/inbox.mjs']);
  assert.match(fs.readFileSync(SYSTEM_FILE, 'utf8'), /^RT_INBOX='folder:~\/\.rational-trains\/inbox'$/m);
  assert.equal(loadSettings({ env: {}, root: null, localDir: null }).get('inbox'), 'folder:~/.rational-trains/inbox');
  assert.throws(() => loadSettings({ env: { RT_INBOX: 'gcs:bkt' }, root: null, localDir: null }).get('inbox'), ConfigError);
  assert.match(fs.readFileSync(path.join(productRoot(), 'docs/designs/rational-trains-settings.md'), 'utf8'), /\| `RT_INBOX` \|/);
});

test('openInbox: a folder in the home, the reports bucket per deployment, and a refused value never the default', async () => {
  const home = tmp();
  const folder = openInbox({ env: { RT_INBOX: 'folder:~/box' }, home });
  assert.equal(folder.where, path.join(home, 'box'));
  assert.equal((await folder.put(result('run-a'))).ok, true);
  assert.deepEqual(fs.readdirSync(path.join(home, 'box')), [fileName(result('run-a'))]);
  const reportsBucket = () => 'example-project-test-reports';
  assert.equal(openInbox({ env: { RT_INBOX: 'gcs' }, reportsBucket }).where, 'gs://example-project-test-reports/inbox/first/');
  assert.equal(openInbox({ env: { RT_INBOX: 'gcs', RT_DEPLOYMENT: 'acme' }, reportsBucket }).where, 'gs://example-project-test-reports/inbox/acme/');
  assert.equal(openInbox({ env: { RT_INBOX: 'gcs:own-bucket/results' }, reportsBucket }).where, 'gs://own-bucket/results/');
  assert.equal(openInbox({ env: {}, home }).where, path.join(home, '.rational-trains/inbox'));
  assert.equal(openInbox({ env: { RT_DEPLOYMENT: 'acme' }, home }).where, path.join(home, '.rational-trains/inbox-acme'), "a named deployment's default folder is its own");
  assert.equal(openInbox({ env: { RT_DEPLOYMENT: 'acme', RT_INBOX: 'folder:~/box' }, home }).where, path.join(home, 'box'), 'a folder set by hand is used as written');
  assert.throws(() => openInbox({ env: { RT_INBOX: 'gcs', RT_DEPLOYMENT: 'first' }, reportsBucket }), ConfigError, "first is the first deployment's prefix, never another's name");
  assert.throws(() => openInbox({ env: { RT_INBOX: 'folder:relative' }, home }), ConfigError);
  const { lines, warn } = quiet();
  const put = await putResult(result('run-a'), { env: { RT_INBOX: 'folder:relative' }, home, warn });
  assert.equal(put.ok, false);
  assert.match(lines[0], /^not put \(.*RT_INBOX.*\); nothing else is affected$/);
});
