import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { ID_OF, writersColumns } from '../../quality/journal.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';
import { writeGateRun } from '../../train/gate-row.mjs';
import { bestAccount, DEFAULT_URL, journalOf, readUsage, recordRow, usageRow } from '../../train/usage.mjs';
import { accountDir, fakeUsage, gateEnv, gateHome, LIMITED, OK, writeReading } from './fake-usage-endpoint.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const GATE = path.join(systemRoot(), 'train/gate.sh');
const USAGE = path.join(systemRoot(), 'train/usage.mjs');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const columns = (name) => JSON.parse(read(`${systemPrefix()}quality/schema/${name}.json`));
const rowsOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const lastLine = (r) => r.stdout.trim().split('\n').at(-1);
const TOKEN = 'stand-in-token-839';

async function withStandIns(plan, body) {
  const usage = await fakeUsage(plan);
  const h = gateHome();
  try {
    await body({ usage, h, rows: path.join(h.home, 'usage-rows.jsonl') });
  } finally {
    usage.close();
    h.done();
  }
}

test('#1041 one fact per read that asked, none for the shared minute', async () => {
  await withStandIns([OK(70, 40)], async ({ usage, h }) => {
    const facts = [];
    const env = { HOME: h.home, GATE_USAGE_URL: usage.url, GATE_USAGE_CACHE: h.cache };
    const lines = await readUsage({ env, journal: (f) => facts.push(f) });
    assert.match(lines[0], /^70% left, resets /);
    assert.equal(facts.length, 1);
    assert.deepEqual([facts[0].from, facts[0].tries, facts[0].error, facts[0].ageS, facts[0].reading.five_hour.left, facts[0].reading.seven_day.left], ['live', 1, null, 0, 70, 40]);
    assert.match((await readUsage({ env, journal: (f) => facts.push(f) }))[2], /^read \d+ s ago$/);
    assert.equal(usage.requests(), 1);
    assert.equal(facts.length, 1, 'a row per read, not a row per caller');
  });

  await withStandIns([LIMITED], async ({ usage, h }) => {
    const facts = [];
    const env = { HOME: h.home, GATE_USAGE_URL: usage.url, GATE_USAGE_CACHE: h.cache };
    const lines = await readUsage({ env, sleep: async () => {}, journal: (f) => facts.push(f) });
    assert.match(lines[0], /^\? HTTPError 429, 3 tries$/);
    assert.deepEqual([facts.length, facts[0].from, facts[0].tries, facts[0].error, facts[0].reading], [1, 'unreadable', 3, 'HTTPError 429, 3 tries', null]);
    writeReading(h.cache, { ageS: 300, five: 60, week: 50 });
    facts.length = 0;
    const stale = await readUsage({ env: { ...env, GATE_RESERVE_NOW: '10' }, sleep: async () => {}, journal: (f) => facts.push(f) });
    assert.match(stale[2], /^from the cache, 5 min old/);
    assert.equal(facts[0].from, 'stale');
    assert.ok(facts[0].ageS >= 300 && facts[0].ageS < 310, String(facts[0].ageS));
    const again = await readUsage({ env: { ...env, GATE_RESERVE_NOW: '10' }, sleep: async () => {}, journal: () => { throw new Error('boom'); } });
    assert.deepEqual(again.slice(0, 2), stale.slice(0, 2));
  });

  const h = gateHome();
  try {
    fs.rmSync(path.join(h.home, '.claude', '.credentials.json'));
    const facts = [];
    await readUsage({ env: { HOME: h.home, GATE_USAGE_URL: 'http://127.0.0.1:9/x', GATE_USAGE_CACHE: h.cache }, journal: (f) => facts.push(f) });
    assert.deepEqual([facts[0].from, facts[0].tries, facts[0].error], ['unreadable', 0, 'FileNotFoundError']);
  } finally {
    h.done();
  }
});

test('#1041 the row: the schema, who asked, the reading and its age', () => {
  const T = Date.parse('2026-10-16T09:00:02.500Z');
  const reading = { read_at: (T - 302_000) / 1000, five_hour: { left: 61.5, resets_at: '2026-10-16T12:00:00+00:00' }, seven_day: { left: 52, resets_at: '2026-10-20T07:00:00+00:00' } };
  const env = { GATE_USAGE_SOURCE: 'gate', GATE_USAGE_TRAIN: '1043', GATE_USAGE_CAR: '1041', GATE_USAGE_LANE: '1' };
  const row = usageRow({ startedMs: T - 2_000, endedMs: T, tries: 3, error: 'HTTPError 429, 3 tries', from: 'stale', reading, ageS: 302.4, account: 'family' }, { env, hostname: 'box', pid: 42 });
  assert.deepEqual(Object.keys(row).sort(), writersColumns(columns('usage_reads')).sort());
  assert.deepEqual(row, {
    read_id: '2026-10-16T09:00:02.500Z:box:42',
    recorded_at: '2026-10-16T09:00:02.500Z',
    started_at: '2026-10-16T09:00:00.500Z',
    source: 'gate',
    train_issue: 1043,
    car_issue: 1041,
    lane: '1',
    account: 'family',
    usage_from: 'stale',
    reading_at: '2026-10-16T08:55:00.500Z',
    usage_age_s: 302,
    five_hour_left_pct: 61.5,
    five_hour_resets_at: '2026-10-16T12:00:00.000Z',
    weekly_left_pct: 52,
    weekly_resets_at: '2026-10-20T07:00:00.000Z',
    tries: 3,
    error: 'HTTPError 429, 3 tries',
    duration_ms: 2000,
  });
  assert.equal(ID_OF.usage_reads(row), '2026-10-16T09:00:02.500Z:box:42:2026-10-16T09:00:02.500Z');
  const bare = usageRow({ startedMs: T, endedMs: T, tries: 0, error: 'FileNotFoundError', from: 'unreadable', reading: null, ageS: null }, { env: { GATE_USAGE_TRAIN: 'x', GATE_USAGE_CAR: '-3' }, hostname: 'box', pid: 1 });
  assert.deepEqual([bare.source, bare.train_issue, bare.car_issue, bare.five_hour_left_pct, bare.five_hour_resets_at, bare.reading_at, bare.usage_age_s], ['hand', null, null, null, null, null, null]);
  for (const c of columns('usage_reads').filter((c) => c.mode === 'REQUIRED')) assert.ok(bare[c.name] != null, c.name);
  for (const c of columns('usage_reads')) assert.ok(c.description?.length > 10, `${c.name} is described`);
});

test('#1041 the write: detached, never waited for, never in a test, never thrown', async () => {
  const spawned = [];
  const spawnImpl = (cmd, args, opts) => {
    spawned.push({ cmd, args, opts });
    return { on: () => {}, unref: () => spawned.at(-1) && (spawned.at(-1).unrefd = true) };
  };
  const fact = { startedMs: 1, endedMs: 2, tries: 1, error: null, from: 'live', reading: { read_at: 0.002, five_hour: { left: 50, resets_at: 'x' } }, ageS: 0 };
  const env = { HOME: '/nowhere', PATH: process.env.PATH, GATE_USAGE_SOURCE: 'watch' };
  journalOf(env, { spawnImpl, hostname: 'h', pid: 1, stderrTTY: false })(fact);
  assert.equal(spawned.length, 1);
  const [{ cmd, args, opts, unrefd }] = spawned;
  assert.deepEqual([cmd, args[0], args[1]], [process.execPath, USAGE, '--record']);
  assert.deepEqual([opts.detached, opts.stdio, unrefd], [true, ['ignore', 'ignore', 'ignore'], true]);
  assert.equal(JSON.parse(args[2]).source, 'watch');
  assert.doesNotMatch(JSON.stringify({ args, env: opts.env }), new RegExp(TOKEN), 'no token in the child');
  journalOf(env, { spawnImpl, stderrTTY: true })(fact);
  assert.equal(spawned.at(-1).opts.stdio[2], 'inherit', 'a terminal sees the warning');

  spawned.length = 0;
  journalOf({ ...env, GATE_USAGE_URL: 'http://127.0.0.1:1/u' }, { spawnImpl })(fact);
  journalOf({ ...env, RT_QUALITY_OFF: '1' }, { spawnImpl })(fact);
  assert.equal(spawned.length, 0);
  journalOf({ ...env, GATE_USAGE_URL: 'https://example.com/u' }, { spawnImpl })(fact);
  assert.equal(spawned.length, 1);
  assert.notEqual(DEFAULT_URL, 'https://example.com/u');
  assert.doesNotThrow(() => journalOf(env, { spawnImpl: () => { throw new Error('EAGAIN'); } })(fact));

  const warned = [];
  const sent = [];
  assert.equal(await recordRow(JSON.stringify({ read_id: 'r' }), { env: {}, write: async (t) => (sent.push(t), { ok: false, error: 'usage_reads: 404 Not found: Table' }), warn: (l) => warned.push(l) }), 0);
  assert.deepEqual(sent, [{ usage_reads: [{ read_id: 'r' }] }]);
  assert.equal(await recordRow('{"read_id":"r"}', { env: {}, write: async () => ({ ok: true }), warn: (l) => warned.push(l) }), 0);
  assert.equal(await recordRow('not json', { env: {}, write: async () => ({ ok: true }), warn: (l) => warned.push(l) }), 0);
  assert.equal(warned.length, 2);
  assert.match(warned[0], /^== usage_reads: not written \(usage_reads: 404 Not found: Table\); the reading stands$/);
  assert.match(warned[1], /^== usage_reads: not written \(.*JSON.*\); the reading stands$/);
});

test('#1041 gate.sh: the row names who asked; a failed record changes nothing', async () => {
  await withStandIns([OK(70, 40)], async ({ usage, h, rows }) => {
    const run = (args, extra = {}) => spawnSync('bash', [GATE, ...args], { env: gateEnv(h, usage, { GATE_USAGE_ROWS_FILE: rows, GATE_TRAIN_BODY_DIR: path.join(h.home, 'none'), ...extra }), encoding: 'utf8', timeout: 60_000 });
    const car = run(['--train', '1043', '--car', '1041', '--lane', '2']);
    assert.match(car.stdout, /5h window left: 70%/);
    const got = rowsOf(rows);
    assert.equal(got.length, 1, car.stdout + car.stderr);
    assert.deepEqual([got[0].source, got[0].train_issue, got[0].car_issue, got[0].lane, got[0].usage_from, got[0].five_hour_left_pct, got[0].weekly_left_pct, got[0].tries], ['gate', 1043, 1041, '2', 'live', 70, 40, 1]);
    const check = run(['--check'], { GATE_SOURCE: 'watch' });
    assert.equal(lastLine(check), 'GATE: GO');
    assert.match(check.stdout, /read \d+ s ago/);
    assert.equal(rowsOf(rows).length, 1);
    assert.equal(usage.requests(), 1);
    writeReading(h.cache, { ageS: 120 });
    run(['--check'], { GATE_SOURCE: 'watch' });
    assert.deepEqual(rowsOf(rows).map((r) => [r.source, r.train_issue]), [['gate', 1043], ['watch', null]]);
    assert.doesNotMatch(fs.readFileSync(rows, 'utf8'), new RegExp(TOKEN), 'the token is in no row');

    writeReading(h.cache, { ageS: 120 });
    const good = run(['--check'], { GATE_USAGE_ROWS_FILE: path.join(h.home, 'rows-elsewhere.jsonl') });
    writeReading(h.cache, { ageS: 120 });
    fs.mkdirSync(path.join(h.home, 'a-directory'));
    const bad = run(['--check'], { GATE_USAGE_ROWS_FILE: path.join(h.home, 'a-directory') });
    assert.deepEqual([bad.status, lastLine(bad)], [good.status, lastLine(good)]);
    assert.deepEqual([bad.status, lastLine(bad)], [0, 'GATE: GO']);
    const usageLines = (r) => r.stdout.split('\n').filter((l) => /window left/.test(l));
    assert.deepEqual(usageLines(bad), usageLines(good));
  });
});

test('#1041 the contract: setup.sh, the view, the callers named', () => {
  const setup = read(`${systemPrefix()}quality/setup.sh`);
  assert.match(setup, /^table usage_reads recorded_at source,usage_from "/m);
  assert.equal(VIEWS.indexOf('usage_reads_latest'), VIEWS.indexOf('gate_runs_latest') + 1);
  assert.match(read(`${systemPrefix()}quality/views/usage_reads_latest.sql`), /CREATE OR REPLACE VIEW `\{\{project\}\}\.\{\{dataset\}\}\.usage_reads_latest` AS/);
  assert.deepEqual(columns('usage_reads').filter((c) => c.mode === 'REQUIRED').map((c) => c.name), ['read_id', 'recorded_at', 'source', 'usage_from']);
  assert.match(read(`${systemPrefix()}quality/check-views.mjs`), /usageReadsSql\(sql\.usage_reads_latest\)/);
  assert.match(read(`${systemPrefix()}train/conductor-start.mjs`), /GATE_SOURCE: 'dispatcher'/);
  assert.doesNotMatch(read(`${systemPrefix()}train/watch/train-watch`), /GATE_SOURCE=watch/, 'the view reads the snapshot, never the gate (#1279)');
  assert.match(read(`${systemPrefix()}train/gate.sh`), /GATE_USAGE_SOURCE=\$\(gate_source\)/);
  const doc = read('docs/designs/quality-metrics.md');
  for (const words of ['usage_reads', 'The window over a day', 'What a car costs of the window', "The conductor's share"]) assert.ok(doc.includes(words), `quality-metrics.md: ${words}`);
});

test('#1777 two accounts: each its own token, its own shared reading, its own row', async () => {
  const tokens = (usage) => usage.lines().map((l) => l.split(' ').at(-1));
  await withStandIns([OK(70, 40)], async ({ usage, h, rows }) => {
    const family = accountDir(h, 'family');
    const env = { ...gateEnv(h, usage), GATE_USAGE_ROWS_FILE: rows, RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family' };
    const run = (args, extra = {}) => spawnSync(process.execPath, [USAGE, ...args], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 60_000 }).stdout.split('\n');
    writeReading(h.cache, { ageS: 10, five: 5, week: 3 });

    const fam = run(['--account', 'family']);
    assert.deepEqual([fam[0].split(' ')[0], fam[1].split(' ')[0], fam[2], fam[3]], ['70%', '40%', '', 'account: family (--account; accounts: main, family)']);
    assert.deepEqual(tokens(usage), ['stand-in-token-family']);
    const kept = JSON.parse(fs.readFileSync(h.cache, 'utf8'));
    assert.deepEqual([kept.five_hour.left, kept.seven_day.left, kept.accounts[family].five_hour.left, kept.accounts[family].seven_day.left], [5, 3, 70, 40]);
    assert.match(run([], { RT_CLAUDE_ACCOUNTS: 'main=~/.claude-family' })[0], /^70% left, /, "a main in ~/.claude-family is never served ~/.claude's reading");
    assert.match(run([], { RT_CLAUDE_ACCOUNTS: 'family=~/.claude' })[0], /^5% left, /, "a family in ~/.claude reads ~/.claude's");

    const main = run([]);
    assert.deepEqual([main[0].split(' ')[0], main[3]], ['5%', 'account: main (the default; accounts: main, family)']);
    assert.match(main[2], /^read \d+ s ago$/);
    assert.match(run([], { CLAUDE_CONFIG_DIR: `${family}/` })[0], /^70% left, /, "the conductor's own folder picks family");
    assert.match(run([], { CLAUDE_CONFIG_DIR: `${family}/` })[3], /^account: family \(CLAUDE_CONFIG_DIR; /);
    assert.match(run([], { CLAUDE_CONFIG_DIR: path.join(h.home, 'elsewhere') })[3], /^account: main \(CLAUDE_CONFIG_DIR .*elsewhere is no account's folder: the default; /);
    assert.equal(usage.requests(), 1, 'each account inside its minute asks nothing');
    assert.deepEqual(rowsOf(rows).map((r) => [r.account, r.usage_from, r.five_hour_left_pct]), [['family', 'live', 70]]);

    assert.match(run(['--account=family'])[3], /^account: family \(--account; /, 'the = form names it too (A1)');
    assert.match(run(['--account='])[3], /^account: \? no account ""/);
    const none = run(['--account', 'work']);
    assert.equal(none[3], 'account: ? no account "work" in RT_CLAUDE_ACCOUNTS (main, family)');
    assert.match(none[0], /^\? no account "work"/);
    assert.match(run([], { RT_CLAUDE_ACCOUNTS: 'main=.claude' })[3], /^account: \? .*\(RT_CLAUDE_ACCOUNTS\) is not name=<config dir> pairs/);
    assert.equal(usage.requests(), 1, 'an account that cannot be named reads nothing');
  });

  await withStandIns([OK(70, 40)], async ({ usage, h }) => {
    const family = accountDir(h, 'family');
    const out = spawnSync(process.execPath, [USAGE], { env: { ...gateEnv(h, usage), CLAUDE_CONFIG_DIR: family }, encoding: 'utf8', timeout: 60_000 }).stdout.split('\n');
    assert.equal(out[3], 'account: main');
    assert.deepEqual(tokens(usage), ['stand-in-token-839'], 'one account: ~/.claude, as before #1777');
  });
});

test('#1777 a table without the account column: the row goes again without it', async () => {
  const sent = [];
  const warned = [];
  const refuse = (table) => async (t) => (sent.push(t[table][0]), 'account' in t[table][0] ? { ok: false, error: `${table}: row 0 refused: [{"reason":"invalid","message":"no such field: account."}]` } : { ok: true });
  assert.equal(await recordRow(JSON.stringify({ read_id: 'r', account: 'main' }), { env: {}, write: refuse('usage_reads'), warn: (l) => warned.push(l) }), 0);
  assert.deepEqual(sent, [{ read_id: 'r', account: 'main' }, { read_id: 'r' }]);
  const ran = await writeGateRun({ run_id: 'g', account: 'family' }, { env: {}, write: refuse('gate_runs'), warn: (l) => warned.push(l) });
  assert.equal(ran.ok, true);
  assert.deepEqual(sent.slice(2), [{ run_id: 'g', account: 'family' }, { run_id: 'g' }]);
  assert.deepEqual(warned, ['== usage_reads: written without account (bash rational-trains/quality/setup.sh --tables adds it)', '== gate_runs: written without account (bash rational-trains/quality/setup.sh --tables adds it)']);

  sent.length = 0;
  warned.length = 0;
  await recordRow(JSON.stringify({ read_id: 'r', account: 'main' }), { env: {}, write: async (t) => (sent.push(t), { ok: false, error: 'usage_reads: 404 Not found' }), warn: (l) => warned.push(l) });
  await writeGateRun({ run_id: 'g', account: 'main' }, { env: {}, write: async (t) => (sent.push(t), { ok: false, error: 'gate_runs: 404 Not found' }), warn: (l) => warned.push(l) });
  assert.equal(sent.length, 2, 'another refusal is sent once');
  assert.equal(warned.length, 2);
  for (const name of ['usage_reads', 'gate_runs']) assert.equal(columns(name).find((c) => c.name === 'account')?.mode, 'NULLABLE', name);
});

test('#1777 --best: the most weekly window over its reserve', async () => {
  const accounts = [{ name: 'main', dir: '/a' }, { name: 'family', dir: '/b' }, { name: 'work', dir: '/c' }];
  const figures = { main: ['45 x', '12 y', ''], family: ['30 x', '60 y', ''], work: ['5 x', '90 y', ''] };
  const env = { GATE_RESERVE_NOW: '10', GATE_WEEKLY_RESERVE_NOW: '10' };
  assert.deepEqual(await bestAccount(accounts, { env, read: async (a) => figures[a.name] }), ['family', 'main: 5-hour 45% left, weekly 12% left', 'family: 5-hour 30% left, weekly 60% left', 'work: 5-hour 5% left, weekly 90% left']);
  assert.equal((await bestAccount(accounts.slice(0, 2), { env, read: async () => ['50 x', '50 y', ''] }))[0], 'main');
  assert.equal((await bestAccount(accounts, { env, read: async () => ['? HTTPError 429, 3 tries', '? HTTPError 429, 3 tries', ''] }))[0], '? no account has room (reserves: 5-hour 10%, weekly 10%)');
  assert.equal((await bestAccount(accounts, { env: { GATE_RESERVE_NOW: '10', GATE_WEEKLY_RESERVE_NOW: '0' }, read: async (a) => (a.name === 'work' ? ['50 x', '? KeyError', ''] : figures[a.name]) }))[0], 'family');
  const plans = { main: ['none on this plan', '40 y', ''], family: ['50 x', 'none on this plan', ''], work: ['5 x', '90 y', ''] };
  assert.deepEqual(await bestAccount(accounts, { env, read: async (a) => plans[a.name] }), ['family', 'main: 5-hour none on this plan, weekly 40% left', 'family: 5-hour 50% left, weekly none on this plan', 'work: 5-hour 5% left, weekly 90% left'], 'acme#2197: a window the plan lacks holds no account back');

  await withStandIns([LIMITED], async ({ usage, h }) => {
    const family = accountDir(h, 'family');
    writeReading(h.cache, { ageS: 10, five: 45, week: 12 });
    const whole = JSON.parse(fs.readFileSync(h.cache, 'utf8'));
    fs.writeFileSync(h.cache, JSON.stringify({ ...whole, accounts: { [family]: { read_at: whole.read_at, five_hour: { left: 30, resets_at: 'x' }, seven_day: { left: 60, resets_at: 'y' } } } }));
    const r = spawnSync(process.execPath, [USAGE, '--best'], { env: { ...gateEnv(h, usage), RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family' }, encoding: 'utf8', timeout: 60_000 });
    assert.deepEqual(r.stdout.trim().split('\n'), ['family', 'main: 5-hour 45% left, weekly 12% left', 'family: 5-hour 30% left, weekly 60% left']);
    assert.equal(usage.requests(), 0);
  });
});
