import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { journalRows, JOURNAL_TABLES, makeBundle, redactor, Stop } from '../../lib/bundle.mjs';
import { loadSettings, TEST_REAL_HOME } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { REPO } from '../../lib/test-names.mjs';

const AT = '2026-11-11T09:00:00.000Z';
const TOPIC = 'rt-ops';
const PUSH = `tk"/+${'q'.repeat(3)}zebra-orchid`;
const BARE = `plain${'walrus'}-lantern-42`;
const SHAPED = `${['gh', 'p_'].join('')}${'A1b2'.repeat(9)}`;
const KEPT_VALUE = `migration-${'value'}-kept-out`;

const roots = [];
after(() => roots.forEach((root) => fs.rmSync(root, { recursive: true, force: true })));

/** A deployment's HOME, its local settings folder and the environment a child of it runs in. */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.homedir(), 'rt-955-'));
  roots.push(root);
  const [home, local] = [path.join(root, 'home'), path.join(root, 'local')];
  fs.mkdirSync(local, { recursive: true });
  fs.writeFileSync(path.join(local, 'notify.env'), [`NTFY_TOPIC=${TOPIC}`, `NTFY_TOKEN=${PUSH}`, ''].join('\n'));
  const state = path.join(home, '.rational-trains', 'deployments', 'smoke');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'update-migrations.json'), JSON.stringify({ records: [{ value: KEPT_VALUE }] }));
  const own = Object.entries(process.env).filter(([name]) => !/(?:^|_)(?:TOKEN|SECRET|PASSWORD|PASSWD|KEY|APIKEY|CREDENTIALS?)(?:_|$)/i.test(name));
  const env = { ...Object.fromEntries(own), HOME: home, [TEST_REAL_HOME]: home, RT_DEPLOYMENT: 'smoke', RT_LOCAL_SETTINGS_DIR: local, RT_GCP_PROJECT: 'none', DEEPSEEK_API_KEY: BARE };
  return { root, home, local, state, env };
}

/** @param {string} dir */
const bundles = (dir) => fs.readdirSync(dir).filter((f) => f.startsWith('diagnostic-bundle-'));

// protects: a bundle that carries a secret's value out of its settings, its log or its command, or reads update-migrations.json
test("a SQLite deployment's bundle: no secret's value in any form, the journal's rows, the command's exit, mode 600", () => {
  const f = fixture();
  const detail = `pushed ${encodeURIComponent(PUSH)} to https://ntfy.sh/${TOPIC}`;
  const seed = `import { append } from './quality/journal.mjs';\nawait append('car_events', [{ event_id: 'e955', recorded_at: ${JSON.stringify(AT)}, source: 's', ts: ${JSON.stringify(AT)}, stage: 'merged', detail: ${JSON.stringify(detail)} }], { token: 'sqlite' });`;
  const seeded = spawnSync(process.execPath, ['--input-type=module', '-e', seed], { cwd: systemRoot(), env: f.env, encoding: 'utf8' });
  assert.equal(seeded.status, 0, seeded.stderr);
  const log = path.join(f.root, 'failure.log');
  fs.writeFileSync(log, [`token ${PUSH}`, `json {"t":${JSON.stringify(PUSH)}}`, `the key ${BARE} was refused`, `gh says ${SHAPED}`, `topic https://ntfy.sh/${TOPIC}/send`, `kept ${TOPIC}x and x${TOPIC}`].join('\n'));
  const out = path.join(f.root, 'out.txt');
  fs.writeFileSync(out, `curl -d hi https://ntfy.sh/${TOPIC}?auth=${encodeURIComponent(PUSH)}\n`);
  const r = spawnSync(process.execPath, ['lib/bundle.mjs', '--log', log, '--rows', '5', '--run', `cat '${out}'; exit 3`], { cwd: systemRoot(), env: f.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [name] = bundles(f.state);
  assert.match(r.stdout, new RegExp(`${name}\\nattach it to your issue`));
  const file = path.join(f.state, name);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const text = fs.readFileSync(file, 'utf8');
  for (const secret of [PUSH, JSON.stringify(PUSH).slice(1, -1), encodeURIComponent(PUSH), `ntfy.sh/${TOPIC}`, BARE, SHAPED, KEPT_VALUE]) assert.ok(!text.includes(secret), `the bundle holds ${secret.slice(0, 3)}…`);
  const b = JSON.parse(text);
  assert.match(b.log.text, /token \[redacted NTFY_TOKEN\]/);
  assert.match(b.log.text, new RegExp(`kept ${TOPIC}x and x${TOPIC}$`));
  assert.deepEqual([b.journal.store, b.journal.rows.map((/** @type {any} */ row) => [row.table, row.event_id, row.recorded_at])], ['sqlite', [['car_events', 'e955', AT]]]);
  assert.match(b.journal.rows[0].detail, /\[redacted NTFY_TOKEN\] to https:\/\/ntfy\.sh\/\[redacted NTFY_TOPIC\]/);
  assert.equal(b.run.exit, 3);
  assert.deepEqual(b.settings.entries.find((/** @type {any} */ e) => e.key === 'ntfyToken'), { key: 'ntfyToken', level: 'local', source: path.join(f.local, 'notify.env'), set: true });
});

// protects: a bundle written, or a matched line echoed, when the product's taboo pattern hits
test('a taboo hit names its source and line, echoes nothing it matched, and writes nothing', async () => {
  const f = fixture();
  const settings = loadSettings({ env: f.env, localDir: f.local });
  const log = path.join(f.root, 'failure.log');
  fs.writeFileSync(log, 'line one\nthe client Acmeworks failed\n');
  const o = { settings, env: f.env, home: f.home, log, readJournal: async () => ({ store: 'sqlite', rows: [], errors: [] }), versions: () => ({ copy: '0.7.26' }), taboo: [{ id: 'P1', re: /\bAcmeworks\b/ }] };
  await assert.rejects(makeBundle(o), (/** @type {Stop} */ e) => e instanceof Stop && e.code === 1 && /^the log, line 2: matches the product's taboo pattern P1\nnothing was written/.test(e.message) && !e.message.includes('Acmeworks'));
  assert.deepEqual(bundles(f.state), []);
  const named = path.join(f.root, 'Acmeworks', 'clean.log');
  fs.mkdirSync(path.dirname(named));
  fs.writeFileSync(named, 'nothing here\n');
  await assert.rejects(makeBundle({ ...o, log: named }), (/** @type {Stop} */ e) => /^the log's path, line 1: matches the product's taboo pattern P1\n/.test(e.message));
  assert.deepEqual(bundles(f.state), []);
  const broken = { ...settings, check: () => assert.fail('the loader cannot read') };
  await assert.rejects(makeBundle({ ...o, settings: broken, taboo: [] }), (/** @type {Stop} */ e) => e instanceof Stop && /could not be redacted: nothing was written/.test(e.message));
  assert.deepEqual(bundles(f.state), []);
});

/** @param {ReturnType<typeof fixture>} f @param {Record<string, string>} more */
const quiet = (f, more = {}) => {
  const env = { ...f.env, ...more };
  return { settings: loadSettings({ env, localDir: f.local }), env, home: f.home, versions: () => ({ copy: '0.7.26' }), taboo: [] };
};

/** @param {string} file */
const written = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// protects: a secret-named environment value under 8 characters written into the bundle as it is
test('#1048 a short environment password is redacted, and a switch named like a secret stops nothing', async () => {
  const f = fixture();
  const log = path.join(f.root, 'failure.log');
  fs.writeFileSync(log, 'connect password=hunter2 refused\n');
  const file = await makeBundle({ ...quiet(f, { DB_PASSWORD: 'hunter2', FEATURE_KEY: 'true' }), log, readJournal: async () => ({ store: 'sqlite', rows: [], errors: [] }) });
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes('hunter2'), 'the short password stayed');
  assert.match(written(file).log.text, /password=\[redacted DB_PASSWORD\] refused/);
});

// protects: a taboo file that names the deployment's own repository stopping every bundle on the journal's repo stamp
test("#1048 the deployment's own names are masked before the taboo scan, and --rows 0 leaves the journal out", async () => {
  const f = fixture();
  const o = { ...quiet(f, { RT_REPO_OWNER: 'acme-owner', RT_REPO_NAME: 'acme-shop' }), taboo: [{ id: 'P1', re: /acme/ }] };
  const row = { table: 'car_events', repo: 'acme-owner/acme-shop@1a2b3c4d', recorded_at: AT, detail: 'merged' };
  const file = await makeBundle({ ...o, readJournal: async () => ({ store: 'sqlite', rows: [row], errors: [] }) });
  const b = written(file);
  assert.equal(b.journal.rows[0].repo, '[masked RT_REPO_OWNER]/[masked RT_REPO_NAME]@1a2b3c4d');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('acme'));
  const titled = { ...row, detail: 'the Acme checkout' };
  await assert.rejects(makeBundle({ ...o, taboo: [{ id: 'P2', re: /Acme/ }], readJournal: async () => ({ store: 'sqlite', rows: [titled], errors: [] }) }), (/** @type {Stop} */ e) => /journal rows, line 1: .*--rows 0 leaves the journal out\)$/s.test(e.message));
  const none = written(await makeBundle({ ...o, now: new Date(AT), rows: 0, readJournal: async () => assert.fail('the journal was read') }));
  assert.deepEqual(none.journal, { store: 'left out (--rows 0)', rows: [], errors: [] });
});

// protects: a log or a command whose last line outruns the kept tail, kept as an empty text with no word
test('#1048 a last line longer than the tail keeps the tail itself, not nothing', async () => {
  const f = fixture();
  const log = path.join(f.root, 'one-line.log');
  fs.writeFileSync(log, `${'the line '.repeat(80_000)}end\n`);
  const b = written(await makeBundle({ ...quiet(f), log, readJournal: async () => ({ store: 'sqlite', rows: [], errors: [] }) }));
  assert.equal(b.log.text.length, 512 * 1024);
  assert.match(b.log.text, /the line end\n$/);
  assert.equal(b.log.text_lines_skipped, 0);
});

// protects: a short secret left beside a URL, or one redacted inside a longer word it is only part of
test('redaction: every form of a long value anywhere; a short one only where no token character touches it', () => {
  const redact = redactor([{ variable: 'NTFY_TOPIC', value: 'ops' }, { variable: 'NTFY_TOKEN', value: 'a b"c/d+efgh' }]);
  assert.equal(redact('x/ops, opsx, "ops"'), 'x/[redacted NTFY_TOPIC], opsx, "[redacted NTFY_TOPIC]"');
  assert.equal(redact(`1 a b"c/d+efgh 2 ${JSON.stringify('a b"c/d+efgh')} 3 ${encodeURIComponent('a b"c/d+efgh')} 4 a+b%22c%2Fd%2Befgh`), '1 [redacted NTFY_TOKEN] 2 "[redacted NTFY_TOKEN]" 3 [redacted NTFY_TOKEN] 4 [redacted NTFY_TOKEN]');
});

// protects: a BigQuery deployment's bundle that reads another deployment's rows, or more than it was asked for
test("a BigQuery journal: each table read through the seam, this deployment's rows only, the newest N of them", async () => {
  /** @type {string[]} */
  const sent = [];
  const fetchImpl = /** @type {typeof fetch} */ (async (_url, init = {}) => {
    const { query } = JSON.parse(String(init.body));
    sent.push(query);
    const table = JOURNAL_TABLES.find((t) => query.includes(`.${t}\``));
    const seconds = 1_762_851_600 + JOURNAL_TABLES.indexOf(String(table));
    return new Response(JSON.stringify({ jobComplete: true, schema: { fields: [{ name: 'recorded_at' }, { name: 'repo' }] }, rows: [{ f: [{ v: `${seconds}.0` }, { v: REPO }] }] }));
  });
  const got = await journalRows(2, { token: 't', fetchImpl });
  assert.equal(got.store, 'bigquery');
  assert.equal(sent.length, JOURNAL_TABLES.length);
  for (const q of sent) assert.match(q, new RegExp(`repo = '${REPO}'.*ORDER BY recorded_at DESC LIMIT 2$`));
  assert.deepEqual(got.rows.map((r) => r.table), ['probe_runs', 'test_runs']);
  assert.deepEqual([got.rows[0].recorded_at, got.errors], [new Date((1_762_851_600 + 5) * 1000).toISOString(), []]);
});
