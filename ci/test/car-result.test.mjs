// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { folderTransport, inbox, NotJson } from '../../lib/inbox.mjs';
import { ownProvenance, provenanceOf } from '../../lib/provenance.mjs';
import { FIELDS, fileName, KINDS, OPTIONAL_FIELDS, SCHEMA_DIR, validate } from '../../lib/result-file.mjs';
import { ingestInbox, LEDGER } from '../../quality/ingest-inbox.mjs';
import { carSections, rideBars } from '../../quality/ride.mjs';
import { stageTimes } from '../../quality/summary.mjs';
import { carResult, handBackOf, readResult, refreshNow, run, STAGE, stationSnapshot } from '../../train/car-result.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, '..', '..', 'train', 'car-result.mjs');
const root = productRoot();
const HEAD = 'c'.repeat(40);
const AT = new Date('2026-10-30T20:00:00.000Z');
const quiet = { warn: () => {} };
const folder = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-result-1854-'));
  return { dir, box: inbox(folderTransport(dir), quiet), top: () => fs.readdirSync(dir).filter((n) => n.endsWith('.json')) };
};
const ARGS = ['--car', '1854', '--pr', '2052', '--head', HEAD];
const COLUMNS = ['branch', 'detail', 'event_id', 'head', 'link', 'pr', 'recorded_at', 'reviewer', 'source', 'stage', 'ts'];

test('a hand-back is one car-result envelope: the status, each refused command, each running reviewer', () => {
  const file = carResult({ car: 1854, pr: 2052, head: HEAD, branch: 'feat/1854-car-result', status: 'blocked', block: 'the merge refused', refused: ['Interfere With Workloads: git switch', ' '], running: ['deepseek_agentic', 'kimi_agentic', 'kimi_agentic'], repo: REPO, now: AT, version: '0.4.0' });
  assert.deepEqual(validate(file), []);
  assert.deepEqual(Object.keys(file).filter((k) => !OPTIONAL_FIELDS.includes(k)), [...FIELDS]);
  const { settings, ...own } = ownProvenance({ withContext: true });
  assert.deepEqual([provenanceOf(file), file.settings], [own, settings], "the conductor's process's own provenance and settings");
  assert.equal(KINDS[file.kind].mode, 'append');
  const fp = String(file.subject.hand_back);
  assert.match(fp, /^[0-9a-f]{12}$/);
  assert.deepEqual(file.subject, { car: 1854, pr: 2052, head: HEAD, hand_back: fp });
  const base = `2052:${STAGE}:${HEAD}:${fp}`;
  assert.deepEqual(Object.keys(file.rows), ['car_events']);
  const rows = file.rows.car_events;
  for (const r of rows) assert.deepEqual(Object.keys(r).sort(), COLUMNS);
  assert.deepEqual(
    rows.map((r) => [r.event_id, r.stage, r.pr, r.head, r.reviewer, r.detail]),
    [
      [base, 'handed_back', 2052, HEAD, null, 'blocked: the merge refused'],
      [`${base}:refused:1`, 'handed_back', 2052, HEAD, null, 'Interfere With Workloads: git switch'],
      [`${base}:running:deepseek_agentic`, 'handed_back', 2052, HEAD, 'deepseek_agentic', 'running'],
      [`${base}:running:kimi_agentic`, 'handed_back', 2052, HEAD, 'kimi_agentic', 'running'],
    ],
  );
  assert.equal(rows[0].link, `https://github.com/${REPO}/pull/2052`);
  assert.deepEqual(handBackOf(file), { car: 1854, pr: 2052, head: HEAD, hand_back: fp, status: 'blocked', block: 'the merge refused', refused: ['Interfere With Workloads: git switch'], running: ['deepseek_agentic', 'kimi_agentic'], produced_at: AT.toISOString(), file: fileName(file) });
  assert.throws(() => carResult({ car: 1, pr: 2, head: HEAD, status: 'done', repo: REPO }), /status "done"/);
  assert.throws(() => carResult({ car: 1, pr: 2, head: HEAD, status: 'ready', running: ['opus'], repo: REPO }), /not a reviewer's key/);
});

test('the command puts one file, and read finds it in the inbox and after the claim', async () => {
  const f = folder();
  try {
    const env = { ...process.env, RT_INBOX: `folder:${f.dir}` };
    const put = spawnSync(process.execPath, [SCRIPT, ...ARGS, '--status', 'ready', '--running', 'gemini'], { env, encoding: 'utf8' });
    assert.equal(put.status, 0, put.stderr);
    const said = JSON.parse(put.stdout);
    assert.equal(said.ok, true);
    assert.equal(f.top().length, 1);
    assert.equal(said.file, path.join(f.dir, f.top()[0]));
    assert.equal(spawnSync(process.execPath, [SCRIPT, ...ARGS, '--status', 'ready', '--running', 'gemini'], { env, encoding: 'utf8' }).status, 0);
    assert.equal(f.top().length, 1, 'a run again replaces its own file');
    const read = spawnSync(process.execPath, [SCRIPT, 'read', ...ARGS], { env, encoding: 'utf8' });
    assert.equal(read.status, 0, read.stderr);
    assert.deepEqual([JSON.parse(read.stdout).status, JSON.parse(read.stdout).running], ['ready', ['gemini']]);
    await f.box.claim(f.top()[0]);
    assert.equal(f.top().length, 0);
    assert.equal((await readResult({ car: 1854, pr: 2052, head: HEAD, repo: REPO, box: f.box }))?.status, 'ready');
    assert.equal(await readResult({ car: 1854, pr: 2052, head: 'd'.repeat(40), repo: REPO, box: f.box }), null);
    const none = spawnSync(process.execPath, [SCRIPT, 'read', '--car', '1854', '--pr', '2052', '--head', 'd'.repeat(40)], { env, encoding: 'utf8' });
    assert.equal(none.status, 1);
    assert.match(none.stderr, /no hand-back for car 1854, PR #2052 at ddddddd/);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

function bucket() {
  /** @type {Map<string, string>} */
  const objects = new Map();
  return inbox(
    {
      where: 'gs://bkt/inbox/first/',
      async write(name, body) {
        const existed = objects.has(name);
        if (!existed) objects.set(name, body);
        return { existed };
      },
      names: async () => [...objects.keys()],
      read: async (name) => objects.get(name) ?? null,
      claim: async () => false,
      reject: async () => false,
    },
    quiet,
  );
}

test('a corrected hand-back at the same head is a new event, and read returns the newest', async () => {
  const box = bucket();
  const env = { RT_INBOX: 'gcs' };
  const blocked = JSON.parse(String((await run([...ARGS, '--status', 'blocked', '--block', 'tests red'], { env, now: AT, box })).out));
  assert.equal(blocked.ok, true);
  assert.match(blocked.file, /^gs:\/\/bkt\/inbox\/first\/car-result\.[0-9a-f]{32}\.json$/);
  const again = JSON.parse(String((await run([...ARGS, '--status', 'blocked', '--block', 'tests red'], { env, now: AT, box })).out));
  assert.deepEqual([again.file, again.existed], [blocked.file, true]);
  const ready = JSON.parse(String((await run([...ARGS, '--status', 'ready'], { env, now: new Date(AT.getTime() + 60_000), box })).out));
  assert.deepEqual([ready.ok, ready.existed], [true, false]);
  assert.equal((await box.list()).length, 2);
  assert.deepEqual((await readResult({ car: 1854, pr: 2052, head: HEAD, repo: REPO, box }))?.status, 'ready');
  const w = warehouse();
  const s = await ingestInbox({ box, max: 10, token: () => 'token', fetchImpl: w.fetchImpl, cfg: { deployment: null, repo: REPO }, now: () => AT });
  assert.equal(s.appended, 2, JSON.stringify(s));
  assert.deepEqual(w.inserts.filter((i) => i.table === 'car_events').flatMap((i) => i.rows.map((r) => r.detail)).sort(), ['blocked: tests red', 'ready']);
});

test('#2061 words that come back after others at one head are a new event, and a retry keeps its name', async () => {
  const box = bucket();
  const env = { RT_INBOX: 'gcs' };
  const at = (/** @type {number} */ minutes) => new Date(AT.getTime() + minutes * 60_000);
  const long = `Interfere With Workloads: ${'x'.repeat(240)}`;
  const put = async (/** @type {string[]} */ args, /** @type {number} */ minutes) => JSON.parse(String((await run([...ARGS, ...args], { env, now: at(minutes), box })).out));
  const a = await put(['--status', 'blocked', '--block', 'tests red', '--refused', long], 0);
  const b = await put(['--status', 'ready'], 1);
  const again = await put(['--status', 'blocked', '--block', 'tests red', '--refused', long], 2);
  assert.deepEqual([a.existed, b.existed, again.existed], [false, false, false]);
  assert.notEqual(again.file, a.file);
  const back = await readResult({ car: 1854, pr: 2052, head: HEAD, repo: REPO, box });
  assert.deepEqual([back?.status, back?.block, back?.file], ['blocked', 'tests red', again.file.split('/').at(-1)]);
  const retry = await put(['--status', 'blocked', '--block', 'tests red', '--refused', long], 3);
  assert.deepEqual([retry.file, retry.existed], [again.file, true]);
  const flaky = { ...box, list: async () => Promise.reject(new Error('storage: 503')) };
  const lost = await run([...ARGS, '--status', 'ready'], { env, now: at(4), box: flaky });
  assert.equal(lost.code, 0);
  assert.equal(JSON.parse(String(lost.out)).ok, false);
  assert.match(JSON.parse(String(lost.out)).error, /could not be read \(storage: 503\), so nothing was put/);
  assert.equal((await box.list()).length, 3);
});

test('#2098 a hand-back that cannot be read refuses the put; one that is not JSON is passed over', async () => {
  const box = bucket();
  const env = { RT_INBOX: 'gcs' };
  const put = async (/** @type {string[]} */ args, /** @type {typeof box} */ on, minutes = 0) => JSON.parse(String((await run([...ARGS, ...args], { env, now: new Date(AT.getTime() + minutes * 60_000), box: on })).out));
  await put(['--status', 'blocked', '--block', 'tests red'], box);
  const newest = await put(['--status', 'ready'], box, 1);
  const name = String(newest.file).split('/').at(-1);
  const flaky = { ...box, read: async (/** @type {string} */ n) => (n === name ? Promise.reject(new Error('storage: 503')) : box.read(n)) };
  const lost = await put(['--status', 'blocked', '--block', 'tests red'], flaky, 2);
  assert.equal(lost.ok, false);
  assert.match(lost.error, /could not be read \(storage: 503\), so nothing was put/);
  assert.equal((await box.list()).length, 2, 'nothing put');
  await assert.rejects(readResult({ car: 1854, pr: 2052, head: HEAD, repo: REPO, box: flaky }), /storage: 503/);
  const unread = await run(['read', ...ARGS], { env, box: flaky });
  assert.equal(unread.code, 3, 'never the 1 of no hand-back');
  assert.match(String(unread.err), /could not be read \(storage: 503\)/);

  const junk = { ...box, read: async (/** @type {string} */ n) => (n === name ? Promise.reject(new NotJson(`${n} is not JSON`)) : box.read(n)) };
  assert.equal((await readResult({ car: 1854, pr: 2052, head: HEAD, repo: REPO, box: junk }))?.status, 'blocked', 'passed over');
});

test('a failed put exits 0 with its reason; bad arguments exit 2; quality off puts nothing', async () => {
  const f = folder();
  try {
    const blocker = path.join(f.dir, 'a-file');
    fs.writeFileSync(blocker, '');
    const bad = await run([...ARGS, '--status', 'ready'], { env: { RT_INBOX: `folder:${path.join(blocker, 'inbox')}` }, now: AT });
    assert.equal(bad.code, 0);
    assert.equal(JSON.parse(String(bad.out)).ok, false);
    for (const args of [[...ARGS, '--status', 'done'], ['--car', 'x', '--pr', '1', '--head', HEAD, '--status', 'ready'], [...ARGS, '--status', 'ready', '--running', 'opus'], ['--car', '1', '--pr', '1', '--head', 'abc', '--status', 'ready']]) {
      assert.equal((await run(args, { env: { RT_INBOX: `folder:${f.dir}` } })).code, 2, args.join(' '));
    }
    assert.deepEqual(await run([...ARGS, '--status', 'ready'], { env: { RT_QUALITY_OFF: '1' } }), { code: 0, out: JSON.stringify({ ok: false, skipped: true }) });
    assert.equal(f.top().length, 0);
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

function warehouse() {
  /** @type {{ table: string, rows: Record<string, any>[] }[]} */
  const inserts = [];
  /** @param {string | URL | Request} url @param {RequestInit} [init] */
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const table = /\/tables\/([a-z_]+)(\/insertAll)?$/.exec(u);
    if ((init.method ?? 'GET') === 'GET' && table) return Response.json({ schema: { fields: JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, `${table[1]}.json`), 'utf8')) } });
    if (table?.[2]) {
      inserts.push({ table: table[1], rows: JSON.parse(String(init.body)).rows.map((/** @type {any} */ r) => r.json) });
      return Response.json({});
    }
    if (u.endsWith('/queries')) return Response.json({ jobComplete: true, schema: { fields: [{ name: 'file' }, { name: 'outcome' }] }, rows: [] });
    throw new Error(`not a call the station makes: ${u}`);
  };
  return { fetchImpl, inserts };
}

test('the station ingests a hand-back into car_events as handed_back', async () => {
  const f = folder();
  try {
    await f.box.put(carResult({ car: 1854, pr: 2052, head: HEAD, status: 'ready', refused: ['a refusal'], repo: REPO, now: AT, version: '0.4.0' }));
    const w = warehouse();
    const s = await ingestInbox({ box: f.box, max: 10, token: () => 'token', fetchImpl: w.fetchImpl, cfg: { deployment: null, repo: REPO }, now: () => AT });
    assert.equal(s.appended, 1, JSON.stringify(s));
    const events = w.inserts.filter((i) => i.table === 'car_events').flatMap((i) => i.rows);
    assert.deepEqual(
      events.map((r) => [r.stage, r.detail, r.rt_version]),
      [
        ['handed_back', 'ready', '0.4.0'],
        ['handed_back', 'a refusal', '0.4.0'],
      ],
    );
    assert.equal(w.inserts.find((i) => i.table === LEDGER)?.rows[0].outcome, 'appended');
  } finally {
    fs.rmSync(f.dir, { recursive: true, force: true });
  }
});

test('the ride, its gantt and v_car_stages ignore handed_back', () => {
  const ride = [
    { event_id: 'r1:tests_start', stage: 'tests_start', ts: '2026-10-30T19:00:00.000Z', head: HEAD },
    { event_id: 'r1:tests_end', stage: 'tests_end', ts: '2026-10-30T19:05:00.000Z', head: HEAD, detail: 'PASSED' },
    { event_id: '2052:pr_opened', stage: 'pr_opened', ts: '2026-10-30T19:06:00.000Z' },
  ];
  const back = carResult({ car: 1854, pr: 2052, head: HEAD, status: 'ready', refused: ['x'], running: ['gemini'], repo: REPO, now: AT }).rows.car_events;
  const now = '2026-10-30T21:00:00.000Z';
  assert.deepEqual(rideBars([...ride, ...back], { now }), rideBars(ride, { now }));
  assert.deepEqual(carSections([...ride, ...back], { now }), carSections(ride, { now }));
  assert.deepEqual([...stageTimes([...ride, ...back], { now })], [...stageTimes(ride, { now })]);
  const sql = fs.readFileSync(path.join(systemRoot(), 'quality/views/v_car_stages.sql'), 'utf8');
  assert.doesNotMatch(sql, /handed_back/);
  assert.match(sql, /\(s\.stage = 'tests_start' AND e\.stage = 'tests_end'\) OR \(s\.stage = 'review_start' AND e\.stage = 'review_landed'\)/);
});

test('the brief, trains.md, train-lanes.md and the schema name the hand-back', () => {
  const read = (/** @type {string} */ p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\s+/g, ' ');
  for (const p of [`${systemPrefix()}prompts/lane/brief.txt`, `${systemPrefix()}instructions/trains.md`, 'docs/designs/train-lanes.md']) {
    assert.match(read(p), /(?:rational-trains\/|\{\{rt\}\})train\/car-result\.mjs --car \S+ --pr/, p);
  }
  assert.match(read(`${systemPrefix()}instructions/trains.md`), /car-result\.mjs read --car/);
  const stage = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, 'car_events.json'), 'utf8')).find((/** @type {any} */ f) => f.name === 'stage');
  assert.match(stage.description, /\bhanded_back\b/);
});

// protects: a hand-back that waits for the next tick to be pushed, or a refresh run from a test (#994, the grill's G3)
test('#994 every hand-back put refreshes the snapshot at once, never under node --test', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-result-994-'));
  const env = { ...process.env, RT_INBOX: `folder:${dir}`, NODE_TEST_CONTEXT: '' };
  const calls = [];
  const out = await run([...ARGS, '--status', 'blocked', '--block', 'tests red'], { env, now: AT, refresh: () => calls.push('refresh') });
  assert.equal(JSON.parse(String(out.out)).ok, true);
  assert.deepEqual(calls, ['refresh']);
  await run([...ARGS, '--status', 'ready'], { env: { ...env, NODE_TEST_CONTEXT: 'child' }, now: AT, refresh: () => calls.push('refresh') });
  assert.deepEqual(calls, ['refresh'], 'a test process never refreshes');
});

// protects: a hand-back writing the owner's snapshot and pushes with the car worktree's unreviewed code (#1000 L6)
test("#1000 a hand-back starts the station's snapshot.mjs, never its own copy, and nothing where none is installed", () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'car-result-1000-'));
  const station = path.join(top, 'station');
  const script = path.join(station, `${systemPrefix()}train/snapshot.mjs`);
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, '');
  /** @type {unknown[][]} */
  const started = [];
  const start = /** @type {any} */ ((/** @type {unknown[]} */ ...args) => (started.push(args), { unref: () => {} }));
  const env = { ...process.env, DISPATCH_WORKTREE: station };
  assert.equal(stationSnapshot(env), script);
  refreshNow(env, { start });
  assert.deepEqual(started.map(([, argv]) => argv), [[script, '--now']]);
  const bare = { ...process.env, DISPATCH_WORKTREE: '', DISPATCH_CHECKOUT: path.join(top, 'checkout') };
  assert.equal(stationSnapshot(bare), null);
  refreshNow(bare, { start });
  assert.equal(started.length, 1, 'no station copy: the next tick writes the snapshot');
});
