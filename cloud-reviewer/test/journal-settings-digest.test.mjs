import '../../lib/test-names.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { dueSnapshot, NO_LEVEL, settingsContext, settingsDigest, snapshotRows, UNKNOWN, UNSET } from '../../lib/settings-digest.mjs';
import { isValid, loadSettings, REGISTRY, stateFolder } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { journalFile } from '../../quality/sqlite-schema.mjs';

const SYSTEM = systemRoot();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-938-'));
const SECRETS = REGISTRY.filter((e) => e.secret);
const secretValue = (/** @type {number} */ i, /** @type {string} */ salt) => `Zq${salt}${i}secretvalue`;

/** A loader over `env` and a local file alone; every probe counted, and answering `answers`. */
function loader({ env = {}, local = '', answers = {} } = {}) {
  const home = tmp();
  const localDir = path.join(home, 'local');
  fs.mkdirSync(localDir);
  if (local) fs.writeFileSync(path.join(localDir, 'dispatch.env'), local);
  const calls = [];
  const probe = (name) => () => {
    calls.push(name);
    return answers[name] ?? null;
  };
  const settings = loadSettings({ env: { HOME: home, ...env }, root: null, repoRoot: tmp(), localDir, probes: { metadata: probe('metadata'), gcloud: probe('gcloud'), gitRemote: probe('gitRemote') } });
  return { settings, home, calls };
}

// protects: #938, a secret's value reaching the digest, the wire context or a snapshot row
test('#938 every secret the registry marks is set or unset only: its value is in neither the digest nor a row', () => {
  assert.ok(SECRETS.length >= 10, 'the registry marks its secrets');
  const env = (salt) => Object.fromEntries(SECRETS.map((e, i) => [e.variable, secretValue(i, salt)]));
  for (const [i, e] of SECRETS.entries()) assert.ok(isValid(e, secretValue(i, 'a')), `${e.variable} takes the stand-in value`);
  const [a, b] = [loader({ env: env('a') }), loader({ env: env('b') })];
  const [ca, cb] = [settingsContext(a.settings, { home: a.home }), settingsContext(b.settings, { home: b.home })];
  for (const e of SECRETS) assert.deepEqual(ca.find((s) => s.key === e.key), { key: e.key, level: 'env', source: 'environment', set: true });
  assert.equal(settingsDigest(ca), settingsDigest(cb), 'two secrets differing in value alone give one digest');
  const rows = snapshotRows(ca, settingsDigest(ca));
  const text = JSON.stringify([ca, rows]);
  for (const i of SECRETS.keys()) assert.ok(!text.includes(secretValue(i, 'a')), `secret ${i} stays out`);
  for (const e of SECRETS) assert.deepEqual(['value', 'secret_set'].map((k) => rows.find((r) => r.key === e.key)[k]), [null, true]);

  const none = loader();
  const unset = settingsContext(none.settings, { home: none.home });
  for (const e of SECRETS) assert.deepEqual(unset.find((s) => s.key === e.key), { key: e.key, level: NO_LEVEL, source: UNSET, set: false });
  assert.notEqual(settingsDigest(unset), settingsDigest(ca), 'set and unset are two digests');
  assert.equal(settingsDigest([{ key: 'ntfyToken', level: 'local', source: 'x', value: 'leaked' }]), settingsDigest([{ key: 'ntfyToken', level: 'local', source: 'x', set: true }]), 'a value handed in for a secret is read as set');
});

// protects: #1020, a user and password inside a settings URL reaching the digest or the shared settings_snapshots
test('#1020 an http(s) value loses its userinfo before the context, the digest and a snapshot row', () => {
  const withCreds = loader({ env: { NTFY_SERVER: 'https://ntfy-user:Zq1020pass@ntfy.example.com/base' } });
  const bare = loader({ env: { NTFY_SERVER: 'https://ntfy.example.com/base' } });
  const [ca, cb] = [settingsContext(withCreds.settings, { home: withCreds.home }), settingsContext(bare.settings, { home: bare.home })];
  assert.deepEqual(ca.find((s) => s.key === 'ntfyServer'), { key: 'ntfyServer', level: 'env', source: 'environment', value: 'https://ntfy.example.com/base' });
  assert.equal(settingsDigest(ca), settingsDigest(cb), 'the credential changes no digest');
  assert.ok(!JSON.stringify([ca, snapshotRows(ca, settingsDigest(ca))]).match(/ntfy-user|Zq1020pass/), 'neither the user nor the password is written');
  const plain = loader({ env: { NTFY_SERVER: 'http://ntfy.example.com/a@b' } });
  assert.equal(settingsContext(plain.settings, { home: plain.home }).find((s) => s.key === 'ntfyServer').value, 'http://ntfy.example.com/a@b', 'an @ in the path is no userinfo');
});

// protects: [1810-60f873] a password holding an unencoded # or ? reaching the digest or a snapshot row past the userinfo strip
test('[1810-60f873] a password with an unencoded # or ? is stripped whole from the context, the digest and a snapshot row', () => {
  const bare = loader({ env: { NTFY_SERVER: 'https://ntfy.example.com/base' } });
  const digest = settingsDigest(settingsContext(bare.settings, { home: bare.home }));
  for (const url of ['https://ntfy-user:p#Zq1810ss@ntfy.example.com/base', 'https://ntfy-user:p?Zq1810ss@ntfy.example.com/base', 'https://ntfy-user:p#Zq1810?x@ss@ntfy.example.com/base']) {
    const l = loader({ env: { NTFY_SERVER: url } });
    const context = settingsContext(l.settings, { home: l.home });
    assert.equal(context.find((s) => s.key === 'ntfyServer').value, 'https://ntfy.example.com/base', url);
    assert.equal(settingsDigest(context), digest, url);
    assert.doesNotMatch(JSON.stringify([context, snapshotRows(context, digest)]), /ntfy-user|Zq1810/, url);
  }
});

// protects: #938, a digest that runs the gcloud, metadata or git probes it describes
test('#938 the context runs no probe: an unattempted one is unknown, a cached one is its value, a resolved absence unset', () => {
  const fresh = loader({ answers: { metadata: 'proj-aaaaa', gitRemote: 'git@github.com:acme/widgets.git' } });
  const before = settingsContext(fresh.settings, { home: fresh.home });
  assert.deepEqual(fresh.calls, []);
  assert.deepEqual(before.find((s) => s.key === 'project'), { key: 'project', level: NO_LEVEL, source: UNKNOWN, value: null });

  const read = (answers) => {
    const l = loader({ answers, local: 'RT_TIME_ZONE=Europe/Berlin\n' });
    l.settings.get('project');
    l.settings.get('repoOwner');
    const calls = l.calls.length;
    const context = settingsContext(l.settings, { home: l.home });
    assert.equal(l.calls.length, calls, 'no probe while the context is made');
    return context;
  };
  const a = read({ metadata: 'proj-aaaaa', gitRemote: 'git@github.com:acme/widgets.git' });
  const b = read({ metadata: 'proj-bbbbb', gitRemote: 'git@github.com:acme/widgets.git' });
  assert.deepEqual(a.find((s) => s.key === 'project'), { key: 'project', level: 'probe', source: "the metadata server (this machine's own project)", value: 'proj-aaaaa' });
  assert.deepEqual(a.find((s) => s.key === 'repoName'), { key: 'repoName', level: NO_LEVEL, source: UNKNOWN, value: null }, 'its probe ran for repoOwner, not for it');
  assert.equal(a.find((s) => s.key === 'timeZone').source, '~/local/dispatch.env', 'a file under HOME as ~/');
  assert.notEqual(settingsDigest(a), settingsDigest(b), 'one set of files, two probe answers: two digests');

  const absent = read({});
  assert.deepEqual(absent.find((s) => s.key === 'project'), { key: 'project', level: NO_LEVEL, source: UNSET, value: null });
  assert.match(settingsDigest(absent), /^[0-9a-f]{16}$/);
});

// protects: #938, a snapshot written by every process, or none after the state file was moved before it landed
test('#938 a snapshot is due when the digest differs from the one last landed, and only then', () => {
  const l = loader({ local: 'RT_TIME_ZONE=Europe/Berlin\n' });
  const file = path.join(l.home, 'state', 'settings-digest.json');
  const first = dueSnapshot({ settings: l.settings, home: l.home, file });
  assert.ok(first && first.rows.every((r) => r.digest === first.digest && r.variable));
  assert.ok(dueSnapshot({ settings: l.settings, home: l.home, file }), 'not landed: still due');
  first.landed();
  assert.equal(dueSnapshot({ settings: l.settings, home: l.home, file }), null);
  const changed = loader({ local: 'RT_TIME_ZONE=Europe/Paris\n' });
  const second = dueSnapshot({ settings: changed.settings, home: l.home, file });
  assert.notEqual(second?.digest, first.digest);
  second?.landed();
  assert.deepEqual([dueSnapshot({ settings: l.settings, home: l.home, file }), dueSnapshot({ settings: changed.settings, home: l.home, file })], [null, null], 'alternating back: both landed');
  assert.ok(dueSnapshot({ settings: l.settings, home: l.home, file, where: 'another-journal' }), 'another destination: still due');
});

const WRITE = (n) => `import { appendRows, trainStateRow } from ${JSON.stringify(path.join(SYSTEM, 'quality/journal.mjs'))};
for (let i = 0; i < ${n}; i++) await appendRows('trains', [trainStateRow({ train: 938, state: 'running', from: 'ready', source: 'signal', recordedAt: new Date(Date.now() + i).toISOString() })], { token: 'sqlite' });
`;

// protects: #938, the one writer snapshotting every write, never, or failing a row over its snapshot
test('#938 the writer snapshots once per changed digest: two processes with one set of settings write one snapshot', () => {
  const home = tmp();
  const run = (env, n = 2) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', WRITE(n)], { env: { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', RT_QUALITY_OFF: '', ...env }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stderr;
  };
  const db = () => new DatabaseSync(journalFile(stateFolder(home, null)), { readOnly: true });
  const digests = () => db().prepare('SELECT digest, COUNT(*) AS n FROM settings_snapshots GROUP BY digest').all();
  run({ RT_TIME_ZONE: 'Europe/Berlin', NTFY_TOKEN: 'Zqsecret-in-the-env' });
  run({ RT_TIME_ZONE: 'Europe/Berlin', NTFY_TOKEN: 'Zqsecret-in-the-env' });
  assert.equal(digests().length, 1);
  assert.equal(db().prepare('SELECT COUNT(*) AS n FROM trains').get().n, 4, 'every row written');
  run({ RT_TIME_ZONE: 'Europe/Paris', NTFY_TOKEN: 'Zqsecret-in-the-env' }, 1);
  assert.equal(digests().length, 2, 'a changed value: a new snapshot');
  const rows = db().prepare("SELECT * FROM settings_snapshots WHERE key IN ('ntfyToken', 'timeZone') ORDER BY recorded_at, key").all();
  assert.deepEqual(rows.map((r) => [r.key, r.value, r.secret_set, r.rt_version != null]), [['ntfyToken', null, 1, true], ['timeZone', 'Europe/Berlin', null, true], ['ntfyToken', null, 1, true], ['timeZone', 'Europe/Paris', null, true]]);
  assert.ok(!JSON.stringify(db().prepare('SELECT * FROM settings_snapshots').all()).includes('Zqsecret'));
});

const WRITE_BQ = (log, fail) => `import fs from 'node:fs';
import { appendRows, trainStateRow } from ${JSON.stringify(path.join(SYSTEM, 'quality/journal.mjs'))};
const fetchImpl = async (url, init = {}) => {
  const table = /\\/tables\\/([^/?]+)/.exec(String(url))?.[1];
  if ((init.method ?? 'GET') === 'GET') return new Response('{"schema":{"fields":[{"name":"rt_version"},{"name":"settings_digest"}]}}', { status: 200 });
  if (table === 'settings_snapshots' && ${fail}) return new Response('{"error":{"message":"backend"}}', { status: 500 });
  fs.appendFileSync(${JSON.stringify(log)}, JSON.parse(init.body).rows.map((r) => JSON.stringify({ table, ...r.json }) + '\\n').join(''));
  return new Response('{}', { status: 200 });
};
await appendRows('trains', [trainStateRow({ train: 1333, state: 'running', source: 'signal' })], { token: 't', fetchImpl, project: 'example-project', dataset: 'example_dataset' });
`;

// protects: #1333, a digest written again on every alternation, or one whose snapshot failed never written
test('#1333 alternating settings write each digest once, a failed one again later; every row names a snapshot that landed', () => {
  const home = tmp();
  const log = path.join(home, 'inserts.jsonl');
  const run = (zone, fail = false) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', WRITE_BQ(log, fail)], { env: { ...process.env, HOME: home, RT_GCP_PROJECT: 'example-project', RT_QUALITY_OFF: '', RT_TIME_ZONE: zone }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  run('Europe/Rome', true);
  for (const zone of ['Europe/Berlin', 'Europe/Paris', 'Europe/Berlin', 'Europe/Paris', 'Europe/Rome']) run(zone);
  const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const zones = rows.filter((r) => r.table === 'settings_snapshots' && r.key === 'timeZone').map((r) => r.value);
  assert.deepEqual(zones, ['Europe/Berlin', 'Europe/Paris', 'Europe/Rome'], 'each digest once; the failed one written by a later process');
  const kept = new Set(rows.filter((r) => r.table === 'settings_snapshots').map((r) => r.digest));
  const trains = rows.filter((r) => r.table === 'trains');
  assert.equal(trains.length, 6, 'every row written');
  assert.deepEqual(trains.filter((r) => !kept.has(r.settings_digest)), [], "every row's digest has its snapshot");
});

// protects: #938, a row lost, or the state file moved, because its snapshot failed
test('#938 a failed snapshot warns, the row it rode with stands and the state file stays', async () => {
  const { appendRows, trainStateRow } = await import('../../quality/journal.mjs');
  const posts = [];
  const fetchImpl = async (url, init = {}) => {
    const table = /\/tables\/([^/?]+)/.exec(String(url))?.[1];
    if ((init.method ?? 'GET') === 'GET') return new Response('{"schema":{"fields":[{"name":"rt_version"}]}}', { status: 200 });
    posts.push(table);
    return table === 'settings_snapshots' ? new Response('{"error":{"message":"backend"}}', { status: 500 }) : new Response('{}', { status: 200 });
  };
  const said = [];
  const write = process.stderr.write;
  const off = process.env.RT_QUALITY_OFF;
  process.env.RT_QUALITY_OFF = '';
  process.stderr.write = (chunk) => said.push(String(chunk)) > 0;
  try {
    const row = trainStateRow({ train: 938, state: 'running', from: 'ready', source: 'signal', recordedAt: '2026-11-11T10:00:00.000Z' });
    assert.equal(await appendRows('trains', [row], { token: 't', fetchImpl, project: 'example-project', dataset: 'example_dataset' }), 1);
    assert.equal(await appendRows('trains', [row], { token: 't', fetchImpl, project: 'example-project', dataset: 'example_dataset' }), 1);
  } finally {
    process.stderr.write = write;
    process.env.RT_QUALITY_OFF = off;
  }
  assert.deepEqual(posts, ['trains', 'settings_snapshots', 'trains'], 'tried once a process');
  assert.equal(said.filter((l) => /the settings snapshot was not written .*500/.test(l)).length, 1, said.join(''));
  assert.ok(!fs.existsSync(path.join(stateFolder(process.env.HOME, null), 'settings-digest.json')));
});

// protects: #1333, a snapshot that landed reported as not written because the state file could not take it
test('#1333 a state file that cannot be written warns, and the snapshot that landed counts as written', async () => {
  const { appendRows } = await import('../../quality/journal.mjs');
  const state = path.join(stateFolder(process.env.HOME, null), 'settings-digest.json');
  fs.mkdirSync(state, { recursive: true });
  const fetchImpl = async (url, init = {}) => new Response((init.method ?? 'GET') === 'GET' ? '{"schema":{"fields":[]}}' : '{}', { status: 200 });
  const said = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk) => said.push(String(chunk)) > 0;
  try {
    const rows = snapshotRows([{ key: 'timeZone', level: 'env', source: 'environment', value: 'UTC' }], 'abcdef0123451333');
    assert.equal(await appendRows('settings_snapshots', rows, { token: 't', fetchImpl, project: 'example-project', dataset: 'example_dataset' }), 1);
  } finally {
    process.stderr.write = write;
    fs.rmSync(state, { recursive: true, force: true });
  }
  assert.equal(said.filter((l) => /the settings snapshot landed, but the state file did not take it/.test(l)).length, 1, said.join(''));
});
