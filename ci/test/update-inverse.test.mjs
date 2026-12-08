import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { activationLock } from '../../lib/files.mjs';
import { tryHold } from '../../lib/lock.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { inversesOf, keepMigrated, keepUpdate, ledgerFile, migrateText, readLedger, REMOVE, restoreOwned, restoreText, writeLedger } from '../../lib/update-migrations.mjs';
import { migrateMachine } from '../../train/update-migrate.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-inverse-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const BIN = path.join(dir, 'bin');
fs.mkdirSync(BIN);
for (const tool of ['systemctl', 'crontab']) fs.writeFileSync(path.join(BIN, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const [OLD, NEW, GONE, PATH_KEY, NAME] = ['RT_OLD_KEY', 'RT_NEW_KEY', 'RT_GONE_KEY', 'RT_PATH_KEY', 'RT_NAME_KEY'];
const RENAME = { renamed: [[OLD, NEW]], removed: [] };
const DROP = { renamed: [], removed: [GONE] };
const VALUES = { renamed: [], removed: [], values: [[PATH_KEY, (v) => v.replace('/old/', '/new/')], [NAME, (v) => (v === 'Old name' ? REMOVE : null)]] };
const ENV = '/x/rational-trains.env';
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

/** @param {string} text @param {object} change */
const migrated = (text, change) => {
  const m = migrateText(text, ENV, /** @type {any} */ (change));
  assert.notEqual(m.text, text);
  return m;
};

// protects: an inverse that loses a byte of what the migration rewrote: its spacing, export, quotes, comments, line endings or a duplicate
test('#952 G10 a rewrite comes back byte for byte: spacing, an export prefix, quotes, comments, removed lines, duplicates, CRLF', () => {
  const cases = [
    ['spacing and an export prefix', `# head\n  export  ${OLD} = 1   # a note\nRT_KEPT=2\n`, RENAME],
    ['quotes, renamed and removed side by side', `${OLD}="a b"\n${GONE}='c d'\n`, { renamed: RENAME.renamed, removed: DROP.removed }],
    ['a removed line between comments', `# one\n${GONE}=1\n# two\n`, DROP],
    ['the last line, with no newline after it', `RT_KEPT=1\n${GONE}=2`, DROP],
    ['every line removed, with no newline after the last', `${GONE}=1\n${GONE}=2`, DROP],
    ['duplicate assignments, apart and side by side', `${OLD}=1\nRT_KEPT=2\n${OLD}=1\n${OLD}=1\n`, RENAME],
    ['the new name already set to the same value', `${OLD}=1\n${NEW}=1\n`, RENAME],
    ['a CRLF file with a project part', `# head\r\nexport ${OLD}=1   # note\r\n${GONE}="a b"\r\n# ---- project ----\r\n${GONE}=mine\r\n`, { renamed: RENAME.renamed, removed: DROP.removed }],
    ['values rewritten and removed, the other value kept', `${PATH_KEY}="~/old/x.sh"\n${NAME}=Old name\n${NAME}=Mine\n`, VALUES],
  ];
  for (const [name, text, change] of cases) {
    const m = migrated(text, change);
    const r = restoreText(m.text, ENV, m.edits);
    assert.deepEqual([r.text, r.left, r.restored.length], [text, [], m.edits.length], name);
  }
  const m = migrated(cases[0][1], RENAME);
  const theirs = (/** @type {string} */ t) => `${t.replace('RT_KEPT=2', 'RT_KEPT=5')}RT_MINE=3\n`;
  assert.equal(restoreText(theirs(m.text), ENV, m.edits).text, theirs(cases[0][1]), 'an edit beside it since stays');
});

// protects: an inverse applied over a person's later edit, or guessed between two places that read the same
test('#952 G10 an edit made since, a key set again, two places that read alike and moved neighbours are named and left as they are', () => {
  const left = (text, change, edit) => {
    const m = migrated(text, change);
    const now = edit(m.text);
    const r = restoreText(now, ENV, m.edits);
    assert.equal(r.text, now);
    return r.left.map((l) => l.why);
  };
  assert.deepEqual(left(`${OLD}=1\n`, RENAME, (t) => t.replace('=1', '=2')), ['it no longer reads as the migration left it: an edit made since']);
  assert.deepEqual(left(`# one\n${GONE}=1\n# two\n`, DROP, (t) => `${t}${GONE}=9\n`), [`${GONE} set on another line since`]);
  assert.deepEqual(left(`# one\n${OLD}=1\n# two\n`, RENAME, (t) => `${t}${OLD}=9\n`), [`${OLD}, ${NEW} set on another line since`]);
  assert.deepEqual(left(`A=1\n${OLD}=1\nB=1\n`, RENAME, (t) => `${t}${t}`), ['what it wrote stands in 2 places, so which one is its own is not known']);
  assert.deepEqual(left(`# one\n${GONE}=1\n# two\n`, DROP, (t) => t.replace('# two', '# three')), ['the lines around where it stood changed since']);
});

const RECORDS = inversesOf({ update: '0.9.0-0.9.1', entry: '0.9.1', file: '/x/dispatch.env', edits: migrateText(`${OLD}=1\n`, '/x/dispatch.env', RENAME).edits, now: new Date('2026-11-12T08:00:00Z') });

// protects: G9, the history a later ledger write drops: the range kept, a step applied, the machine step passed
test('#952 G9 the history survives every ledger write, a ledger from before it reads with none, and the file stays mode 600', () => {
  const ledger = path.join(dir, 'g9', 'update-migrations.json');
  fs.mkdirSync(path.dirname(ledger));
  fs.writeFileSync(ledger, `${JSON.stringify({ applied: { '0.9.0 settings': 't' }, migrated: '0.9.0' })}\n`);
  assert.deepEqual(readLedger(ledger), { applied: { '0.9.0 settings': 't' }, history: [], migrated: '0.9.0' });
  writeLedger(ledger, (l) => l.history.push(...RECORDS));
  keepUpdate(ledger, { from: '0.9.0', to: '0.9.1' });
  assert.deepEqual([readLedger(ledger).history, readLedger(ledger).update], [RECORDS, { from: '0.9.0', to: '0.9.1' }]);
  writeLedger(ledger, (l) => {
    l.applied['0.9.1 machine mark'] = 't';
  });
  assert.deepEqual(readLedger(ledger).history, RECORDS);
  keepMigrated(ledger, '0.9.1');
  const l = readLedger(ledger);
  assert.deepEqual([l.history, l.update, l.migrated, Object.keys(l.applied)], [RECORDS, undefined, '0.9.1', ['0.9.0 settings', '0.9.1 machine mark']]);
  assert.equal(fs.statSync(ledger).mode & 0o777, 0o600);
});

/** A HOME and a checkout's rational-trains.env, CRLF with a project part, and the deployment's dispatch.env. @param {string} name */
function machine(name) {
  const [root, home] = ['product', 'home'].map((n) => path.join(dir, name, n));
  const files = { env: path.join(root, 'rational-trains.env'), dispatch: path.join(home, '.config', 'rt-train', 'dispatch.env') };
  const was = { env: `# this machine\r\nexport ${OLD}="a b"   # renamed by 0.9.1\r\n${PATH_KEY}=~/old/x.sh\r\n# ---- project ----\r\n${OLD}=project\r\n`, dispatch: `# the machine's own\n${GONE}=1\nRT_KEEP=2\n` };
  for (const [k, file] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, was[k]);
  }
  return { root, home, files, was, ledger: ledgerFile(home, null), env: { HOME: home, RT_PRODUCT_ROOT: root, PATH: String(process.env.PATH) } };
}
const LIST = Object.freeze([
  { version: '0.9.1', settings: RENAME, machine: [] },
  { version: '0.9.2', settings: DROP, machine: [] },
  { version: '0.9.3', settings: { renamed: [], removed: [], values: [VALUES.values[0]] }, machine: [] },
]);
const UPDATE = '0.9.0-0.9.3';
const QUIET = () => ({ status: 0, stdout: 'done\n', stderr: '' });
const migrate = (m) => migrateMachine({ from: '0.9.0', to: '0.9.3', env: m.env, run: QUIET, list: /** @type {any} */ (LIST) });
const now = (m) => [read(m.files.env), read(m.files.dispatch)];
const NOW = [`# this machine\r\nexport ${NEW}="a b"   # renamed by 0.9.1\r\n${PATH_KEY}=~/new/x.sh\r\n# ---- project ----\r\n${OLD}=project\r\n`, "# the machine's own\nRT_KEEP=2\n"];

// protects: a migration that cannot be undone, a restore that misses a byte, and an update after a restore that skips what it undid
test('#952 a renamed, a removed and a values entry: recorded before each write, restored byte for byte, and applied again by the same update', () => {
  const m = machine('restore');
  const first = migrate(m);
  assert.equal(first.ok, true, first.why);
  assert.equal(first.did[0], `the migrations 0.9.0 → 0.9.3: applied 0.9.1 settings, 0.9.2 settings, 0.9.3 settings`);
  assert.deepEqual(now(m), NOW);
  assert.deepEqual(readLedger(m.ledger).history.map((r) => [r.update, r.entry, r.file, r.names]), [[UPDATE, '0.9.1', m.files.env, [OLD, NEW]], [UPDATE, '0.9.2', m.files.dispatch, [GONE]], [UPDATE, '0.9.3', m.files.env, [PATH_KEY]]]);
  assert.deepEqual(restoreOwned({ ledger: m.ledger, update: '0.9.0-0.9.9' }).lines, [`nothing recorded for the update 0.9.0-0.9.9 in ${m.ledger}; it records ${UPDATE}`]);

  const dry = restoreOwned({ ledger: m.ledger, update: UPDATE, dry: true });
  assert.deepEqual([dry.restored.length, dry.left, now(m), readLedger(m.ledger).history.length], [3, [], NOW, 3], 'a dry run writes nothing');
  const r = restoreOwned({ ledger: m.ledger, update: UPDATE });
  assert.deepEqual(r.restored, [`${m.files.env}, line 3: ${PATH_KEY} (0.9.3) restored`, `${m.files.dispatch}, line 2: ${GONE} (0.9.2) restored`, `${m.files.env}, line 2: ${OLD}, ${NEW} (0.9.1) restored`]);
  assert.deepEqual(now(m), [m.was.env, m.was.dispatch]);
  assert.deepEqual([readLedger(m.ledger).history, readLedger(m.ledger).applied], [[], {}]);

  const again = migrate(m);
  assert.equal(again.did[0], first.did[0]);
  assert.deepEqual([now(m), readLedger(m.ledger).history.length], [NOW, 3]);
});

// protects: a value a person edited after the update, put back to the update's own value by the restore
test('#952 a value edited by hand after the update is named and left, its record and entry kept; the rest is restored', () => {
  const m = machine('edited');
  assert.equal(migrate(m).ok, true);
  fs.writeFileSync(m.files.env, NOW[0].replace('"a b"', '"mine"'));
  const r = restoreOwned({ ledger: m.ledger, update: UPDATE });
  assert.deepEqual(r.left, [`${m.files.env}, line 2: ${OLD}, ${NEW} (0.9.1) left: it no longer reads as the migration left it: an edit made since`]);
  assert.deepEqual(now(m), [m.was.env.replace(`${OLD}="a b"`, `${NEW}="mine"`), m.was.dispatch]);
  const l = readLedger(m.ledger);
  assert.deepEqual([l.history.map((x) => x.entry), Object.keys(l.applied)], [['0.9.1'], ['0.9.1 settings']]);
});

// protects: G9, a ledger that cannot be read taken for an empty one and written over, its history lost
test('#952 G9 a ledger whose history cannot be read is refused by every write, the restore and the machine step, and stays byte for byte', () => {
  const m = machine('broken');
  fs.mkdirSync(path.dirname(m.ledger), { recursive: true });
  const bad = ['{"applied":{},"migrated":"0.9.0","history":{}}', `{"history":[${JSON.stringify({ ...RECORDS[0], file: 'dispatch.env' })}]}`, '{"history":[', '[]'];
  for (const text of bad) {
    fs.writeFileSync(m.ledger, text);
    const l = readLedger(m.ledger);
    assert.ok(l.broken, text);
    if (text.includes('migrated')) assert.equal(l.migrated, '0.9.0', 'its other parts read as before');
    for (const write of [() => keepUpdate(m.ledger, { from: '0.9.0', to: '0.9.3' }), () => keepMigrated(m.ledger, '0.9.3'), () => writeLedger(m.ledger, () => {})]) assert.throws(write, /nothing writes over it/, text);
    assert.match(String(restoreOwned({ ledger: m.ledger, update: UPDATE }).why), /nothing writes over it/, text);
    const step = migrate(m);
    assert.deepEqual([step.ok, /^the migrations 0\.9\.0 → 0\.9\.3: .*update-migrations\.json: .*nothing writes over it/.test(String(step.why))], [false, true], text);
    assert.deepEqual([read(m.ledger), ...now(m)], [text, m.was.env, m.was.dispatch], text);
  }
});

const cli = (m, ...args) => {
  const p = spawnSync(process.execPath, [path.join(systemRoot(), 'train/update-migrate.mjs'), ...args], { env: { HOME: m.home, PATH: m.env.PATH }, encoding: 'utf8' });
  let said = null;
  try {
    said = JSON.parse(p.stdout.trim().split('\n').at(-1) ?? '');
  } catch {
    said = null;
  }
  return { status: p.status, said, out: p.stdout + p.stderr };
};

// protects: a restore that runs under an activation, writes on a dry run, or takes an option it does not know
test('#952 --restore --update <from>-<to> [--dry-run]: one JSON line, dry while an activation runs, refused under it otherwise', () => {
  const m = machine('cli');
  assert.equal(migrate(m).ok, true);
  for (const args of [['--restore'], ['--restore', '--update', '0.9'], ['--restore', '--update', UPDATE, '--from', '0.9.0'], ['--restore', '--update', UPDATE, '--held'], ['--machine', '--update', UPDATE]]) {
    const p = cli(m, ...args);
    assert.equal(p.status, 2, `${args.join(' ')}: ${p.out}`);
  }
  const fd = tryHold(activationLock(m.home));
  assert.ok(fd != null);
  try {
    const dry = cli(m, '--restore', '--update', UPDATE, '--dry-run');
    assert.deepEqual([dry.status, dry.said?.ok, dry.said?.dry, dry.said?.restored.length, now(m)], [0, true, true, 3, NOW], dry.out);
    const busy = cli(m, '--restore', '--update', UPDATE);
    assert.deepEqual([busy.status, /an activation runs/.test(String(busy.said?.why)), now(m)], [1, true, NOW], busy.out);
  } finally {
    fs.closeSync(Number(fd));
  }
  const r = cli(m, '--restore', '--update', UPDATE);
  assert.deepEqual([r.status, r.said?.ok, r.said?.update, r.said?.restored.length, r.said?.left, now(m)], [0, true, UPDATE, 3, [], [m.was.env, m.was.dispatch]], r.out);
  assert.equal(fs.statSync(m.ledger).mode & 0o777, 0o600);
});
