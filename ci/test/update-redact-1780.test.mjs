import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { contextOf, ledgerFile, MIGRATIONS, migrateText, readLedger, redact, restoreOwned, writeLedger } from '../../lib/update-migrations.mjs';
import { migrateMachine } from '../../train/update-migrate.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-redact-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const BIN = path.join(dir, 'bin');
fs.mkdirSync(BIN);
for (const tool of ['systemctl', 'crontab']) fs.writeFileSync(path.join(BIN, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

const [OLD, NEW, GONE] = ['RT_OLD_KEY', 'RT_NEW_KEY', 'RT_GONE_KEY'];
const STAND_INS = ['stand-in-retired-token-1780', 'stand-in-supabase-token-1780', 'stand-in-posthog-key-1780', 'stand-in-ntfy-token-1780'];
const [RETIRED, SUPABASE, POSTHOG, NTFY] = STAND_INS;
const ENV_TEXT = `# this machine\n# SUPABASE_ACCESS_TOKEN=${RETIRED}\nexport ${OLD}="a b"   # renamed\nSUPABASE_ACCESS_TOKEN=${SUPABASE}\n${GONE}=2\nPOSTHOG_PERSONAL_API_KEY=${POSTHOG}\n`;
const DISPATCH_TEXT = `# the machine's own\nNTFY_TOKEN=${NTFY}\nRT_KEEP=2\n`;
const RENAME = { renamed: [[OLD, NEW]], removed: [] };
const DROP = { renamed: [], removed: [GONE] };
const LIST = Object.freeze([
  { version: '0.9.1', settings: RENAME, machine: [] },
  { version: '0.9.2', settings: DROP, machine: [] },
  { version: '0.9.3', settings: { renamed: [], removed: ['NTFY_TOKEN'] }, machine: [] },
]);
const QUIET = () => ({ status: 0, stdout: 'done\n', stderr: '' });
const read = (file) => fs.readFileSync(file, 'utf8');
const leaks = (text) => STAND_INS.filter((v) => text.includes(v));

/** A HOME and a checkout whose rational-trains.env and dispatch.env hold a secret beside each line a migration edits. @param {string} name */
function machine(name) {
  const [root, home] = ['product', 'home'].map((n) => path.join(dir, name, n));
  const files = { env: path.join(root, 'rational-trains.env'), dispatch: path.join(home, '.config', 'rt-train', 'dispatch.env') };
  for (const [file, text] of [[files.env, ENV_TEXT], [files.dispatch, DISPATCH_TEXT]]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return { files, ledger: ledgerFile(home, null), env: { HOME: home, RT_PRODUCT_ROOT: root, PATH: String(process.env.PATH) } };
}

// protects: a secret beside an edited line, or an edited secret, copied into the ledger; a placeholder written back by the restore
test('[1780-210d4f] a settings migration beside a secret records its name alone; an edited secret is named, never restored as a placeholder', () => {
  const m = machine('fresh');
  const r = migrateMachine({ from: '0.9.0', to: '0.9.3', env: m.env, run: QUIET, list: /** @type {any} */ (LIST) });
  assert.equal(r.ok, true, r.why);
  assert.deepEqual(leaks(read(m.ledger)), []);
  const history = readLedger(m.ledger).history;
  assert.deepEqual(
    history.map((x) => [x.entry, x.before, x.after, x.above, x.below, x.redacted]),
    [
      ['0.9.1', [`export ${OLD}="a b"   # renamed`], [`export ${NEW}="a b"   # renamed`], contextOf(`# SUPABASE_ACCESS_TOKEN=${RETIRED}`), 'SUPABASE_ACCESS_TOKEN=…', undefined],
      ['0.9.2', [`${GONE}=2`], [], 'SUPABASE_ACCESS_TOKEN=…', 'POSTHOG_PERSONAL_API_KEY=…', undefined],
      ['0.9.3', ['NTFY_TOKEN=…'], [], contextOf("# the machine's own"), 'RT_KEEP=…', ['NTFY_TOKEN']],
    ],
  );
  assert.match(history[0].above ?? '', /^#… [0-9a-f]{16}$/);
  const back = restoreOwned({ ledger: m.ledger, update: '0.9.0-0.9.3' });
  assert.deepEqual(back.left, [`${m.files.dispatch}, line 2: NTFY_TOKEN (0.9.3) left: NTFY_TOKEN: a secret, whose value no record keeps, so none is written back`]);
  assert.deepEqual([read(m.files.env), read(m.files.dispatch)], [ENV_TEXT, "# the machine's own\nRT_KEEP=2\n"]);
  assert.deepEqual(readLedger(m.ledger).history.map((x) => x.entry), ['0.9.3']);
});

// protects: the records an older copy wrote, their neighbours' secrets kept for good, or a redaction that loses the rollback's place
test('[1780-2ec2b6] the next machine step redacts the records already there once, says how many, and they still restore byte for byte', () => {
  const m = machine('old');
  const update = '0.9.0-0.9.2';
  let text = ENV_TEXT;
  const records = [['0.9.1', RENAME], ['0.9.2', DROP]].flatMap(([entry, change]) => {
    const r = migrateText(text, m.files.env, /** @type {any} */ (change));
    text = r.text;
    return r.edits.map((e) => ({ update, entry, file: m.files.env, ...e, at: '2026-11-27T08:00:00.000Z' }));
  });
  fs.writeFileSync(m.files.env, text);
  writeLedger(m.ledger, (l) => {
    l.history.push(.../** @type {any[]} */ (records));
    Object.assign(l.applied, { '0.9.1 settings': 't', '0.9.2 settings': 't' });
  });
  assert.deepEqual(leaks(read(m.ledger)), [RETIRED, SUPABASE, POSTHOG], 'as a copy before #1780 wrote it');

  const entry = MIGRATIONS.find((e) => e.version === '0.7.45');
  assert.deepEqual(entry?.machine, ['history-redact']);
  const step = () => migrateMachine({ from: '0.7.44', to: '0.7.45', env: m.env, run: QUIET, list: [/** @type {any} */ (entry)] });
  const first = step();
  assert.equal(first.ok, true, first.why);
  assert.ok(first.lines.includes(`0.7.45 machine history-redact: 2 of 2 record(s) in ${m.ledger} redacted: a neighbour line kept by its name, a secret's value by none`), first.lines.join('\n'));
  assert.deepEqual(leaks(read(m.ledger)), []);
  assert.deepEqual(readLedger(m.ledger).history, records.map(redact));
  assert.match(step().did[0], /none applied; 1 already applied/);

  const back = restoreOwned({ ledger: m.ledger, update });
  assert.deepEqual([back.restored.length, back.left], [2, []]);
  assert.equal(read(m.files.env), ENV_TEXT, 'the renamed and the removed setting, in place, byte for byte');
});

// protects: C1, a rollback below 0.7.45 whose older restore cannot place the records it keeps, or that writes a secret back to let it
test('[1780-d69d99] a rollback below 0.7.45 hands its older restore the kept records with their plain neighbours verbatim, never a secret', () => {
  const m = machine('bridge');
  const was = `# ---- Google Cloud ----\nRT_GCP_PROJECT=none\nRT_CAR_REVIEWERS=sonnet,codex\nRT_DATASET=quality\nSUPABASE_ACCESS_TOKEN=${SUPABASE}\n${GONE}=2\n# SUPABASE_ACCESS_TOKEN=${RETIRED}\n`;
  fs.writeFileSync(m.files.env, was);
  const list = [{ version: '0.7.37', settings: { renamed: [], removed: ['RT_CAR_REVIEWERS'] }, machine: [] }, { version: '0.7.40', settings: DROP, machine: [] }];
  assert.equal(migrateMachine({ from: '0.7.36', to: '0.7.40', env: m.env, run: QUIET, list: /** @type {any} */ (list) }).ok, true);
  const anchors = () => readLedger(m.ledger).history.map((r) => [r.above, r.below]);
  const redacted = [['RT_GCP_PROJECT=…', 'RT_DATASET=…'], ['SUPABASE_ACCESS_TOKEN=…', contextOf(`# SUPABASE_ACCESS_TOKEN=${RETIRED}`)]];
  assert.deepEqual(anchors(), redacted);

  const down = restoreOwned({ ledger: m.ledger, update: null, above: '0.7.44' });
  assert.deepEqual(down.lines, [`nothing recorded by any update newer than 0.7.44 in ${m.ledger}; it records 0.7.36-0.7.40`, "1 record(s) kept for v0.7.44's own restore, their neighbours read again as their files have them where they hold no secret"]);
  assert.deepEqual(anchors(), [['RT_GCP_PROJECT=none', 'RT_DATASET=quality'], redacted[1]]);
  assert.deepEqual(leaks(read(m.ledger)), []);
  const rows = read(m.files.env).split('\n');
  const older = (/** @type {any} */ r) => rows.some((_, i) => i > 0 && rows[i - 1] === r.above && rows[i] === r.below);
  assert.deepEqual(readLedger(m.ledger).history.map(older), [true, false], 'a restore that reads neighbours verbatim places the plain one alone');

  const up = migrateMachine({ from: '0.7.44', to: '0.7.45', env: m.env, run: QUIET, list: MIGRATIONS.filter((e) => e.version === '0.7.45') });
  assert.ok(up.lines.includes(`0.7.45 machine history-redact: 1 of 2 record(s) in ${m.ledger} redacted: a neighbour line kept by its name, a secret's value by none`), up.lines.join('\n'));
  assert.deepEqual(anchors(), redacted);
  assert.deepEqual(restoreOwned({ ledger: m.ledger, update: null, above: '0.7.36' }).restored.length, 2);
  assert.equal(read(m.files.env), was);
});

// protects: [1912-e5a4c3] a secret commented twice, or with a space between its marks, written word for word into the ledger by the bridge down
test('[1912-e5a4c3] a rollback below 0.7.45 keeps ## SECRET=v and # # SECRET=v redacted, never word for word, in the ledger', () => {
  const m = machine('marks');
  const [twice, spaced] = [`## SUPABASE_ACCESS_TOKEN=${SUPABASE}`, `  # # POSTHOG_PERSONAL_API_KEY=${POSTHOG}`];
  fs.writeFileSync(m.files.env, `RT_GCP_PROJECT=none\n${twice}\n${GONE}=2\n${spaced}\n`);
  assert.equal(migrateMachine({ from: '0.7.39', to: '0.7.40', env: m.env, run: QUIET, list: /** @type {any} */ ([{ version: '0.7.40', settings: DROP, machine: [] }]) }).ok, true);
  const anchors = () => readLedger(m.ledger).history.map((r) => [r.above, r.below]);
  assert.deepEqual(anchors(), [[contextOf(twice), contextOf(spaced)]]);

  restoreOwned({ ledger: m.ledger, update: null, above: '0.7.44' });
  assert.deepEqual(anchors(), [[contextOf(twice), contextOf(spaced)]]);
  assert.deepEqual(leaks(read(m.ledger)), []);
});
