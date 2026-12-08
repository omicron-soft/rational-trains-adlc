// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check } from '../adapters/supabase-migrations/check.mjs';
import { buildContext, logLines, readContextFile, verdict } from '../static/ratchet.mjs';
import { productAdapters } from '../static/registry.mjs';
import { runStage } from '../static/run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SYSTEM = path.resolve(here, '../..');
const FIXTURES = path.join(here, 'fixtures/supabase-migrations');
const ADAPTER = path.join(SYSTEM, 'ci/adapters/supabase-migrations/check.mjs');
const DECLARATION = path.join(SYSTEM, 'ci/adapters/supabase-migrations/supabase-migrations.json');
const DIR = 'supabase/migrations';
const COPY = 'rational-trains/ci/adapters/supabase-migrations/check.mjs';
const CONTEXT = 'rational-trains/ci/static-context.json';
const FOLDER = '.rational/static';
const LEGACY = '20260101000000_legacy_drop.sql';

const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: cleanEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const noGit = () => {
  throw new Error('not a git repository');
};

/** A tree holding `names` from the fixtures in its migrations folder, the system's copy of the adapter and `context`, if any. */
function tree(names, context = null, root = scratch('rt-supabase-')) {
  fs.mkdirSync(path.join(root, DIR), { recursive: true });
  for (const name of names) fs.copyFileSync(path.join(FIXTURES, name), path.join(root, DIR, name));
  fs.mkdirSync(path.dirname(path.join(root, COPY)), { recursive: true });
  fs.copyFileSync(ADAPTER, path.join(root, COPY));
  if (context) fs.writeFileSync(path.join(root, CONTEXT), JSON.stringify({ version: 1, ...context }));
  return root;
}

const added = (names) => ({ files: names.map((n) => `${DIR}/${n}`), added: names.map((n) => `${DIR}/${n}`), removed: [] });

/** @param {any} log @returns {string[]} each result as `rule file:line`, a suppression's reason after it */
const found = (log) =>
  log.runs[0].results.map((r) => {
    const at = r.locations[0].physicalLocation;
    return `${r.ruleId} ${path.basename(decodeURI(at.artifactLocation.uri))}:${at.region.startLine}${r.suppressions ? ` (${r.suppressions[0].justification})` : ''}`;
  });

/** The adapter on fixtures added by the branch, judged from a stand-in context. */
const judged = (...names) => {
  const root = tree(names, added(names));
  return check({ root, dir: DIR, context: path.join(root, CONTEXT), git: noGit });
};

test('#1504 an untouched legacy migration holding drop table raises nothing; only what the branch added is read', () => {
  // protects: the first product's 65 merged files raise nothing until a car touches them
  const root = tree([LEGACY, '20261201000400_bodies.sql'], added(['20261201000400_bodies.sql']));
  const log = check({ root, dir: DIR, context: path.join(root, CONTEXT), git: noGit });
  assert.deepEqual([found(log), log.runs[0].invocations[0].executionSuccessful, log.runs[0].tool.driver.name], [[], true, 'supabase-migrations']);
});

test('#1504 an added migration raises one finding per rule, a column added with a default none', () => {
  // protects: the rules read the first product's contract steps, drop, rename, narrow and data
  assert.deepEqual(found(judged('20261201000000_one_per_rule.sql')), ['drop', 'rename', 'narrow', 'narrow', 'data', 'data'].map((rule, i) => `${rule} 20261201000000_one_per_rule.sql:${[1, 2, 3, 4, 6, 7][i]}`));
});

test('#1504 a check constraint dropped and added again is one narrow finding, at the add', () => {
  // protects: the first product's commonest contract step is counted once
  assert.deepEqual(found(judged('20261201000100_replaced_check.sql')), ['narrow 20261201000100_replaced_check.sql:4']);
});

test('#1504 a -- contract: mark exempts the statement directly below it alone, and one with no reason exempts nothing', () => {
  // protects: one mark never exempts a whole file, and an empty one is a finding of its own
  const reason = 'the account type moved to tax_account_types in 20260917040000; nothing reads this column since 0.6.12';
  assert.deepEqual(found(judged('20261201000200_contract_marks.sql')), [`drop 20261201000200_contract_marks.sql:2 (${reason})`, 'drop 20261201000200_contract_marks.sql:3']);
  assert.deepEqual(found(judged('20261201000300_mark_without_reason.sql')), ['mark 20261201000300_mark_without_reason.sql:1', 'drop 20261201000300_mark_without_reason.sql:2']);
  const loose = tree([], added(['loose.sql']));
  fs.writeFileSync(path.join(loose, DIR, 'loose.sql'), 'alter table public.t add column a int; -- contract: beside, not above\n-- contract: a blank line below\n\nalter table public.t drop column b;\n');
  assert.deepEqual(found(check({ root: loose, dir: DIR, context: path.join(loose, CONTEXT), git: noGit })), ['mark loose.sql:1', 'mark loose.sql:2', 'drop loose.sql:4']);
});

// protects: [1814-48389b] a marked statement in a file saved with CRLF line endings showing as a finding
test('#1504 a -- contract: mark reads the same in a CRLF file', () => {
  const name = '20261201000200_contract_marks.sql';
  const crlf = tree([], added([name]));
  fs.writeFileSync(path.join(crlf, DIR, name), fs.readFileSync(path.join(FIXTURES, name), 'utf8').replace(/\r?\n/g, '\r\n'));
  assert.deepEqual(found(check({ root: crlf, dir: DIR, context: path.join(crlf, CONTEXT), git: noGit })), found(judged(name)));
});

test('#1504 routine bodies, comments and strings raise nothing, nor a table created in the file, a policy or a function replaced', () => {
  // protects: a stored routine's UPDATE runs later on new rows, and a new table has no older reader
  assert.deepEqual(found(judged('20261201000400_bodies.sql', '20261201000500_created_here.sql')), []);
});

test('#1504 a DO block and a WITH are read; a DO block running dynamic SQL is reported unanalysed, never passed', () => {
  // protects: the grill's G2, dollar quoting alone exempts nothing executable
  const log = judged('20261201000600_destructive_do.sql', '20261201000700_dynamic_do.sql', '20261201000800_data_modifying_with.sql');
  assert.deepEqual(found(log), ['data 20261201000600_destructive_do.sql:1', 'data 20261201000800_data_modifying_with.sql:1']);
  const [inv] = log.runs[0].invocations;
  assert.equal(inv.executionSuccessful, false);
  assert.deepEqual(inv.toolExecutionNotifications.map((n) => n.message.text), [`${DIR}/20261201000700_dynamic_do.sql:1: a DO block runs dynamic SQL (EXECUTE), which this check cannot read`]);
  const called = tree([], added(['call.sql']));
  fs.writeFileSync(path.join(called, DIR, 'call.sql'), 'create function public.backfill() returns void language sql as $$ update public.profiles set locale = $q$en$q$ $$;\nselect public.backfill();\n');
  assert.deepEqual(found(check({ root: called, dir: DIR, context: path.join(called, CONTEXT), git: noGit })), ['data call.sql:2']);
});

test('#1504 round 1: an upsert with no space before its target, a temporary table, a nested routine and a table a DO block creates', () => {
  // protects: PR #1627's C1 to C4, each a statement read as the database runs it
  const sql = {
    'upsert.sql': 'insert into public.profiles(id) values (1) on conflict(id) do update set id = excluded.id;\n',
    'temp.sql': 'create temp table profiles as select id from public.profiles;\nupdate public.profiles set name = null where id in (select id from pg_temp.profiles);\n',
    'nested.sql': 'do $$ begin create function public.touch() returns void language sql as $fn$ update public.profiles set name = null $fn$; end $$;\n',
    'fresh.sql': 'do $$ begin create table public.fresh(id int); alter table public.fresh add constraint fresh_id_check check (id > 0); end $$;\n',
    'nested-do.sql': 'do $$ begin do $inner$ begin delete from public.profiles; end $inner$; end $$;\n',
  };
  const root = tree([], added(Object.keys(sql)));
  for (const [name, text] of Object.entries(sql)) fs.writeFileSync(path.join(root, DIR, name), text);
  assert.deepEqual(found(check({ root, dir: DIR, context: path.join(root, CONTEXT), git: noGit })), ['data nested-do.sql:1', 'data temp.sql:2', 'data upsert.sql:1']);
});

test('[1833-6082eb] a routine run through PERFORM or a trigger is read, and one that runs itself is read once', () => {
  // protects: a backfill hidden behind a trigger or a PERFORM passing because only SELECT and CALL were followed
  const fn = (name, body) => `create function public.${name}() returns trigger language plpgsql as $$ begin ${body}; return new; end $$;\n`;
  const sql = {
    'perform.sql': `${fn('wipe', 'delete from public.profiles')}do $$ begin perform public.wipe(); end $$;\n`,
    'trigger.sql': `${fn('stamp', 'update public.profiles set name = null')}create trigger stamp_it before insert on public.notes for each row execute function public.stamp();\n`,
    'again.sql': `${fn('again', 'perform public.again()')}select public.again();\n`,
    'maybe.sql': `${fn('ensure', 'create table public.audit(id int)')}do $$ begin if to_regclass('public.audit') is null then perform public.ensure(); end if; end $$;\ndelete from public.audit;\n`,
  };
  const root = tree([], added(Object.keys(sql)));
  for (const [name, text] of Object.entries(sql)) fs.writeFileSync(path.join(root, DIR, name), text);
  assert.deepEqual(found(check({ root, dir: DIR, context: path.join(root, CONTEXT), git: noGit })), ['data maybe.sql:3', 'data perform.sql:2', 'data trigger.sql:2'], 'a table a routine creates under an IF exempts nothing');
});

test('#1672 a table a DO block creates under IF NOT EXISTS or an exception handler exempts nothing, in the block or after it', () => {
  // protects: close-out #1669's C7, a conditional create that let a backfill of an old table pass
  assert.deepEqual(found(judged('20261201000900_conditional_create.sql')), ['data 20261201000900_conditional_create.sql:1', 'data 20261201000900_conditional_create.sql:10', 'data 20261201000900_conditional_create.sql:12']);
});

test('#1504 an edited and a removed merged migration are immutable, from a context file', () => {
  // protects: a merged migration is history, whatever it holds
  const root = tree([LEGACY, '20261201000400_bodies.sql'], { files: [`${DIR}/${LEGACY}`, `${DIR}/20261201000400_bodies.sql`, 'src/app.js'], added: [`${DIR}/20261201000400_bodies.sql`], removed: [`${DIR}/20250101000000_gone.sql`, 'supabase/seed.sql'] });
  assert.deepEqual(found(check({ root, dir: `./${DIR}/`, context: path.join(root, CONTEXT), git: noGit })), [`immutable ${LEGACY}:1`, 'immutable 20250101000000_gone.sql:1']);
});

test('#1504 an edited and a removed merged migration are immutable, from git with no context file', () => {
  // protects: the check before the upload, on a checkout, judges what the cloud run will
  const root = tree([LEGACY, '20261201000100_replaced_check.sql']);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  fs.appendFileSync(path.join(root, DIR, LEGACY), '-- edited\n');
  git(root, 'rm', '-q', `${DIR}/20261201000100_replaced_check.sql`);
  fs.copyFileSync(path.join(FIXTURES, '20261201000800_data_modifying_with.sql'), path.join(root, DIR, '20261201000800_data_modifying_with.sql'));
  const log = check({ root, dir: DIR, context: path.join(root, CONTEXT) });
  assert.deepEqual(found(log), [`immutable ${LEGACY}:1`, 'immutable 20261201000100_replaced_check.sql:1', 'data 20261201000800_data_modifying_with.sql:1']);
});

test('#1504 with no context and no git, or a context without its added files, the run says it did not succeed', () => {
  // protects: a run that judges nothing never passes as zero findings
  for (const [context, words] of [[null, 'there is no static context'], [{ files: [], removed: [] }, 'the static context names no added files']]) {
    const root = tree([LEGACY], context);
    const [inv] = check({ root, dir: DIR, context: path.join(root, CONTEXT) }).runs[0].invocations;
    assert.equal(inv.executionSuccessful, false);
    assert.match(inv.toolExecutionNotifications[0].message.text, new RegExp(`^the changed migrations are not known here: ${words}, and git could not compare with origin/main`));
  }
  assert.match(spawnSync(process.execPath, [ADAPTER], { encoding: 'utf8' }).stderr, /^usage: node rational-trains\/ci\/adapters\/supabase-migrations\/check\.mjs <migrations folder>/);
});

test('#1504 the reference declaration passes the validator dry run on a fixture tree', () => {
  // protects: the file a product copies holds the static seam's contract as written
  const root = tree(['20261201000000_one_per_rule.sql'], added(['20261201000000_one_per_rule.sql']));
  const run = spawnSync(process.execPath, [path.join(SYSTEM, 'lib/seams/validate.mjs'), DECLARATION, '--tree', root], { encoding: 'utf8', env: cleanEnv });
  assert.deepEqual([run.status, run.stderr], [0, '']);
  assert.equal(JSON.parse(fs.readFileSync(DECLARATION, 'utf8')).spec.applicable, undefined, 'the grill G3: a removed folder is still judged');
});

test('#1504 the static context names the files a branch added, beside the changed and the removed ones', () => {
  // protects: the adapter tells an added migration from an edited one in a cloud run, where there is no git
  const repo = scratch('rt-supabase-context-');
  git(repo, 'init', '-q', '-b', 'main');
  for (const name of ['edited.sql', 'removed.sql', 'moved.sql']) fs.writeFileSync(path.join(repo, name), `-- ${name}\n`);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  const mergeBase = git(repo, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'edited.sql'), '-- edited\n');
  git(repo, 'rm', '-q', 'removed.sql');
  git(repo, 'mv', 'moved.sql', 'renamed.sql');
  fs.writeFileSync(path.join(repo, 'added.sql'), '-- added, untracked\n');
  const context = buildContext({ flagContext: { base: { ref: 'origin/train/0.7.38', mergeBase } }, git: (args) => git(repo, ...args) });
  assert.deepEqual([context.added, context.files, context.removed], [['added.sql', 'renamed.sql'], ['added.sql', 'edited.sql', 'renamed.sql'], ['moved.sql', 'removed.sql']]);
  const file = path.join(repo, 'context.json');
  fs.writeFileSync(file, JSON.stringify(context));
  assert.deepEqual(readContextFile(file).changed.added, ['added.sql', 'renamed.sql']);
});

/** A committed product repository with the reference declaration under `enforcement`, its baseline at 0 for every rule. */
function product(enforcement, { names = ['20261201000000_one_per_rule.sql'], context = added(names) } = {}) {
  const root = tree(names, context);
  const declaration = { ...JSON.parse(fs.readFileSync(DECLARATION, 'utf8')), enforcement };
  fs.mkdirSync(path.join(root, FOLDER), { recursive: true });
  fs.writeFileSync(path.join(root, FOLDER, 'supabase-migrations.json'), JSON.stringify(declaration));
  fs.mkdirSync(path.join(root, 'baseline'));
  fs.writeFileSync(path.join(root, 'baseline/supabase-migrations.json'), JSON.stringify({ tool: 'supabase-migrations', mode: enforcement, rules: Object.fromEntries(declaration.spec.sarif.rules.map((r) => [r, 0])) }));
  fs.mkdirSync(path.join(root, 'static'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'the base');
  return root;
}

async function staged(root) {
  const [reportDir, baselineDir, adapters] = [scratch('rt-supabase-report-'), [path.join(root, 'baseline')], productAdapters({ root, folder: FOLDER, record: null })];
  const [result] = await runStage({ root, staticDir: path.join(root, 'static'), baselineDir, reportDir, log: () => {}, changed: null, gates: null, adapters });
  const v = verdict({ reportDir, baselineDir, adapters, noBaselines: false, gates: null });
  return { result, v, lines: logLines(v).join('\n') };
}

test('#1504 through the registry and the SARIF profile: report reports the counts and passes, enforce at 0 fails naming the file and line', async () => {
  // protects: report first, then enforce with a baseline at 0, as the design says
  const reported = await staged(product('report'));
  assert.deepEqual([reported.result.tool, reported.result.status, reported.result.total, reported.v.verdict], ['supabase-migrations', 'ok', 6, 'PASSED']);
  assert.deepEqual([reported.result.rules.drop.count, reported.result.rules.data.count, reported.result.rules.mark.count], [1, 2, 0]);
  const enforced = await staged(product('enforce'));
  assert.equal(enforced.v.verdict, 'FAILED');
  assert.match(enforced.lines, /supabase\/migrations\/20261201000000_one_per_rule\.sql:1/);
});

test('#1504 deleting or moving the last merged migration, its folder gone, is immutable through the registry under enforce', async () => {
  // protects: the grill's G3, a removed folder is no reason not to run
  for (const move of [(root) => git(root, 'rm', '-q', `${DIR}/${LEGACY}`), (root) => git(root, 'mv', `${DIR}/${LEGACY}`, 'supabase/archive.sql')]) {
    const root = product('enforce', { names: [LEGACY], context: null });
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    move(root);
    git(root, 'commit', '-q', '-m', 'the car');
    fs.rmSync(path.join(root, DIR), { recursive: true, force: true });
    const { result, v, lines } = await staged(root);
    assert.deepEqual([result.status, result.rules.immutable.count, v.verdict], ['ok', 1, 'FAILED']);
    assert.match(lines, new RegExp(`supabase/migrations/${LEGACY.replace('.', '\\.')}:1`));
  }
});
