import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { MANUAL_KINDS_CASE, MANUAL_KINDS_COLUMNS, MANUAL_KINDS_ORDER, MANUAL_KINDS_WANT, checkManualKinds, manualKindsRow, manualKindsSql } from '../../quality/check-views/manual-kinds.mjs';
import { VIEWS as order } from '../../quality/journal-install.mjs';
import { twins } from '../../quality/sqlite-views.mjs';
import { ALLOWED_KINDS, KINDS, kindOf, outsideKinds } from '../../train/step-kind.mjs';
import { ingestSteps, stepOf } from '../../train/render.mjs';
import { holdsOf } from '../../train/close-out-close.mjs';
import { manualStep } from '../../train/manual-step.mjs';
import { trainMarks } from '../../quality/train-marks.mjs';

const VIEW = 'v_manual_steps_by_kind';
const quality = path.join(systemRoot(), 'quality');
const read = (file) => fs.readFileSync(path.join(quality, file), 'utf8');
const views = () => Object.fromEntries(fs.readdirSync(path.join(quality, 'views')).filter((f) => f.endsWith('.sql')).map((f) => [f.slice(0, -4), read(`views/${f}`)]));
const NOW = '2026-11-12T10:00:00.000Z';
const CLOSE_OUT = (boxes) => ['- [x] **6. The train report**', "- [ ] **7. The owner's steps between trains**", ...boxes, '- [ ] **8. The retrospective**'].join('\n');
const DEPLOY = '  - [ ] Deploy the reviewer job to Cloud Run: `gcloud run jobs deploy gemini-reviewer`';
const MIGRATION = '  - [ ] Apply the Supabase migration `20261112_x.sql` on dev, then production';
const ARRIVED = { train: 960, state: 'arrived', stateAt: null, kind: null, shortName: null, version: '0.9.1' };

// protects: a kind word list that drifts from what the close-out and the view call allowed
test('#959 the kinds: a cloud deploy, a setting and a machine install outside; the six allowed ones read from their words', () => {
  assert.deepEqual(
    ['Deploy the Supabase function `import`', 'Apply the Supabase migration 2026…', 'Grant the service account roles/run.invoker', 'Raise the billing budget', "Decide: the owner's call on the cap", 'Check the sweep on a real phone', 'Add RT_X=1 to rational-trains.env', 'Install the watchdog timer', 'Drop the old rows from the journal, **Blocks:** next train', 'Drop the old rows from the journal'].map((t) => kindOf(t)),
    ['cloud_deploy', 'migration', 'access', 'money', 'decision', 'device', 'setting', 'other', 'journal', 'journal_update'],
  );
  assert.equal(kindOf('Backfill the journal', { blocks: 'next train' }), 'journal');
  assert.deepEqual(['Grant the service account access to the journal dataset, then remove the old grant', 'Owner decides whether to delete the BigQuery dataset'].map((t) => kindOf(t)), ['access', 'decision'], 'an allowed first match wins over the journal words');
  assert.ok(ALLOWED_KINDS.every((k) => KINDS.includes(k)));
  assert.match(read(`views/${VIEW}.sql`), new RegExp(`IN \\(${ALLOWED_KINDS.map((k) => `'${k}'`).join(', ')}\\)`));
});

// protects: a migration applied by hand read as other, so its tail reads !! (the first product's #2341, its four steps, #2366:m1, m4)
test('#1135 a step that applies a migration reads migration, without the word Supabase; one that does not keeps its kind', () => {
  const FIRST = [
    "after the release, apply #2340's migration (holdings_accounts.benchmark_asset_id, profiles.radar_benchmark_asset_id) by hand on dev, then production",
    'during #2340, apply its reviewed migration on dev by hand, before its types and checks',
    'during #2327, apply its reviewed migration on dev by hand, before its types and checks',
    "after the release, apply #2327's migration on production by hand",
    "before the start, apply #2341's two migrations on production by hand",
    "after the release, apply #2363's migration (the automation log allows thin) on dev and production by hand, before deploying holdings-price-sync",
    'Record `20261113000000_portfolio_benchmark.sql` in the ledger on production',
    'Run `supabase migration repair --status applied 20261113000100` on production',
    'Push the schema with `supabase db push`',
  ];
  assert.deepEqual(FIRST.map((t) => kindOf(t)), FIRST.map(() => 'migration'));
  const others = ['after the release, deploy holdings-price-sync (#2363) to production by hand', 'Write the migration for the new column', 'Apply the new theme to the landing page', 'Check the migration ledger on a real phone', 'Install the watchdog timer'];
  assert.deepEqual(others.map((t) => kindOf(t)), ['cloud_deploy', 'other', 'other', 'device', 'other']);
});

// protects: an open cloud deploy that stops holding, or a done one that holds (#1135 reversed #959's done-or-not)
test('#959 #1135 an open tail of kind cloud deploy reads !! and holds step 7; done, it holds nothing; a Supabase migration never', async () => {
  let body = CLOSE_OUT([DEPLOY, MIGRATION]);
  const ing = ingestSteps({ train: 960, closeOut: 970, body, steps: [], now: NOW });
  assert.deepEqual(ing.rows.manual_steps.map((r) => [r.step_id, r.kind]), [['970:7.1', 'cloud_deploy'], ['970:7.2', 'migration']]);
  assert.match(ing.body, /❌ of kind cloud_deploy, outside the allowed kinds/);
  assert.equal(ing.body.match(/outside the allowed kinds/g).length, 1, 'the migration has no line');
  const ticked = ing.body.replace('- [ ] **7.', '- [x] **7.').replace('- [ ] **8.', '- [x] **8.');
  const openDeploy = ing.steps.map((s) => (s.kind === 'cloud_deploy' ? s : { ...s, status: 'done' }));
  assert.deepEqual(holdsOf({ row: ARRIVED, body: ticked, steps: openDeploy }), ['7.1 "Deploy the reviewer job to Cloud Run: gcloud run jobs deploy gemini-reviewer" open', '7.1 "Deploy the reviewer job to Cloud Run: gcloud run jobs deploy gemini-reviewer" is of kind cloud_deploy, outside the allowed kinds'], 'open, held for its kind with its parent ticked');
  assert.deepEqual(holdsOf({ row: ARRIVED, body: ticked, steps: openDeploy.map((s) => ({ ...s, kind: null })) }).length, 1, 'a legacy NULL kind is unknown, never held for it');
  const done = ing.steps.map((s) => ({ ...s, status: 'done' }));
  const after = ingestSteps({ train: 960, closeOut: 970, body: ing.body.replace(/- \[ \] (Deploy|Apply)/g, '- [x] $1'), steps: done, now: NOW });
  assert.match(after.body, /^- \[x\] \*\*7\./m, 'every step done, whatever its kind: step 7 ticks');
  assert.doesNotMatch(after.body, /outside the allowed kinds/, 'and the done deploy loses its line');
  assert.deepEqual(holdsOf({ row: ARRIVED, body: after.body.replace('- [ ] **8.', '- [x] **8.'), steps: done }), [], 'a done step never holds the close-out');
  body = ing.body;
  process.env.RT_BOARD_NUMBER = 'none';
  const marksOf = async (/** @type {any[]} */ step) => trainMarks({
    trains: [960],
    gh: () => '[]',
    tokenImpl: () => 't',
    manualImpl: async () => ({ manual: false, open: [], done: [], unread: [] }),
    readTrainImpl: () => null,
    journalImpl: async () => ({ trains: new Map([[960, ARRIVED]]), steps: new Map([[960, step]]) }),
    closeOutsImpl: () => new Map([[960, { number: 970, title: 'Close-out: train #960', body, open: true }]]),
    indexImpl: () => [{ train_issue: 960, state: 'arrived' }],
  });
  const kinds = async (/** @type {any[]} */ step) => (await marksOf(step)).warnings.filter((w) => w.includes('outside the allowed kinds')).map((w) => w.split(' "')[0]);
  assert.deepEqual(await kinds(openDeploy), ['#960: 970:7.1'], 'one !! line, for the open deploy alone');
  assert.deepEqual(await kinds(done), [], 'none once it is done');
});

// protects: a writer that drops the kind, so a step's later rows read unknown
test('#959 the kind rides every writer: ingest, --add, --done, --drop, and the journal read', async () => {
  const ing = ingestSteps({ train: 960, closeOut: 970, body: CLOSE_OUT([DEPLOY]), steps: [], now: NOW });
  const [s] = ing.steps;
  const ticked = ingestSteps({ train: 960, closeOut: 970, body: ing.body.replace('- [ ] Deploy', '- [x] Deploy'), steps: ing.steps, now: NOW });
  assert.deepEqual(ticked.rows.manual_steps.map((r) => [r.status, r.kind]), [['done', 'cloud_deploy']]);
  const edited = ingestSteps({ train: 960, closeOut: 970, body: ing.body.replace('Deploy the reviewer job to Cloud Run', 'Grant the reviewer job its role'), steps: ing.steps, now: NOW });
  assert.deepEqual(edited.rows.manual_steps.map((r) => r.kind), ['access'], 'words edited: read again');
  const legacy = ingestSteps({ train: 960, closeOut: 970, body: ing.body.replace('- [ ] Deploy', '- [x] Deploy'), steps: [{ ...s, kind: null }], now: NOW });
  assert.deepEqual(legacy.rows.manual_steps.map((r) => r.kind), [null], 'a legacy step stays unknown');
  assert.equal(stepOf({ step_id: '960:m1', train_issue: 960, status: 'open', kind: 'money' }, new Set([960])).kind, 'money');
  const written = [];
  let rows = [];
  const common = { train: 960, token: 't', gh: () => '[]', queryImpl: async (sql) => (sql.includes('manual_steps_latest') ? rows : []), recordImpl: async (t) => (written.push(...t.manual_steps), { ok: true }), now: NOW };
  const added = await manualStep({ ...common, action: 'add', title: 'Redeploy the station on Cloud Run' });
  assert.ok(added.lines.some((l) => /^!! 960:m1 "Redeploy the station on Cloud Run" is of kind cloud_deploy/.test(l)), added.lines.join('\n'));
  rows = [{ ...written[0], train_issue: 960 }];
  await manualStep({ ...common, action: 'done', step: 'm1' });
  await manualStep({ ...common, action: 'drop', step: 'm1', why: 'moved into the update' });
  assert.deepEqual(written.map((r) => [r.status, r.kind]), [['open', 'cloud_deploy'], ['done', 'cloud_deploy'], ['dropped', 'cloud_deploy']]);
});

// protects: a Cloud Run deploy naming its runtime identity or secrets classed as allowed access (#1050 L21)
test('#1050 a deploy that names its service account or secrets is a cloud deploy; a grant beside a deploy stays access', () => {
  assert.deepEqual(
    [
      'Deploy the station to Cloud Run: `gcloud run deploy station --image x --service-account station@rt-prod.iam.gserviceaccount.com --set-secrets K=k:latest`',
      'Redeploy the job: `gcloud run jobs deploy gemini-reviewer --set-secrets=GEMINI_KEY=gemini:latest`',
      'Grant the deployer service account roles/run.admin, then redeploy the station',
      'Run `gcloud run services add-iam-policy-binding station --member=serviceAccount:a@p.iam.gserviceaccount.com`, then deploy',
      'Give Jane access to the Firebase project',
      'Rotate the Gemini API key in Cloud Run',
    ].map((t) => kindOf(t)),
    ['cloud_deploy', 'cloud_deploy', 'access', 'access', 'access', 'access'],
  );
});

// protects: [1831-747d95] a deploy that clears its secrets or impersonates its deployer read as the allowed kind access (#1026)
test('[1831-747d95] a deploy with --clear-secrets or --impersonate-service-account grants nothing: a cloud deploy, as with --set-secrets', () => {
  assert.deepEqual(
    [
      'Redeploy the station: `gcloud run deploy station --image x --clear-secrets`',
      'Deploy the station: `gcloud run deploy station --impersonate-service-account deployer --region europe-west1`',
      'Deploy the job: `gcloud run jobs deploy gemini-reviewer --impersonate-service-account=deployer@rt-prod.iam.gserviceaccount.com`',
      'Deploy the station: `gcloud run deploy station --clear-secrets --service-account=station`',
      'Grant the deployer roles/run.admin, then redeploy with `--clear-secrets`',
    ].map((t) => kindOf(t)),
    ['cloud_deploy', 'cloud_deploy', 'cloud_deploy', 'cloud_deploy', 'access'],
  );
});

// protects: [1831-9de9bc] the system's own settings or journal migration, applied by hand, read as the allowed kind migration (#1457 L1)
test('[1831-9de9bc] a step that applies a settings or journal migration reads setting or a journal kind, never migration, so it holds', () => {
  const own = [
    'Apply the settings migration of 0.7.45 on this machine',
    "apply 0.7.45's settings migrations by hand",
    'Apply the migration renaming RT_TEST_SCOPE on this machine',
    'Apply the journal migration',
    "Apply the journal's schema migration: `quality/setup.sh --tables`",
    'apply the migration on BigQuery by hand',
  ];
  assert.deepEqual(own.map((t) => kindOf(t)), ['setting', 'setting', 'setting', 'journal_update', 'journal_update', 'journal_update']);
  assert.ok(own.every((t) => outsideKinds({ stepId: '960:m1', status: 'open', kind: kindOf(t) })), 'each holds while open');
  assert.equal(kindOf('Apply the journal migration to drop the old column\n**Blocks:** next train'), 'journal', 'a destructive journal change that blocks the next train stays allowed');
  const product = ['Apply the Supabase migration, then note it in the journal', "after the release, apply #2340's migration on production by hand\n  then record it in the journal"];
  assert.deepEqual(product.map((t) => kindOf(t)), ['migration', 'migration'], "a product's migration keeps its kind");
});

// protects: an open step whose continuation lines change keeping the kind of its old words (#1050 C24)
test('#1050 an open step is classed again on every sync and on its tick, not only on a title change', () => {
  const BACKFILL = ['  - [ ] Backfill the journal rows', '    **Blocks:** next train'];
  const ing = ingestSteps({ train: 960, closeOut: 970, body: CLOSE_OUT(BACKFILL), steps: [], now: NOW });
  assert.deepEqual(ing.rows.manual_steps.map((r) => r.kind), ['journal']);
  const unblocked = ing.body.replace(/\n {4}\*\*Blocks:\*\* next train/, '');
  const synced = ingestSteps({ train: 960, closeOut: 970, body: unblocked, steps: ing.steps, now: NOW });
  assert.deepEqual(synced.rows.manual_steps.map((r) => [r.status, r.kind]), [['open', 'journal_update']]);
  assert.match(synced.body, /❌ of kind journal_update/);
  assert.deepEqual(ingestSteps({ train: 960, closeOut: 970, body: synced.body, steps: synced.steps, now: NOW }).rows.manual_steps, [], 'a second sync writes nothing');
  const ticked = ingestSteps({ train: 960, closeOut: 970, body: unblocked.replace('- [ ] Backfill', '- [x] Backfill'), steps: ing.steps, now: NOW });
  assert.deepEqual(ticked.rows.manual_steps.map((r) => [r.status, r.kind]), [['done', 'journal_update']]);
  assert.match(ticked.body, /^- \[x\] \*\*7\./m, 'the tick closes step 7: done, its kind holds nothing (#1135)');
  const legacy = ingestSteps({ train: 960, closeOut: 970, body: unblocked.replace('Backfill the journal rows', 'Backfill the journal rows again'), steps: ing.steps.map((s) => ({ ...s, kind: null })), now: NOW });
  assert.deepEqual(legacy.rows.manual_steps.map((r) => [r.title, r.kind]), [['Backfill the journal rows again', null]], 'a legacy step edited stays unknown');
});

// protects: a view the setup path never makes, or makes before what it reads
test('#959 the views step makes v_manual_steps_by_kind after what it reads, and it has a SQLite twin', () => {
  assert.ok(order.indexOf('manual_steps_latest') < order.indexOf(VIEW) && order.indexOf('trains_latest') < order.indexOf(VIEW));
  assert.ok(twins().some((t) => t.name === VIEW && t.file));
});

// protects: the SQLite twin answering otherwise than the case check-views.mjs runs on BigQuery
test('#959 SQLite: steps per release by kind, the newest row only, unknown apart, a dropped step counted apart', () => {
  const db = fixtureJournal({ rows: MANUAL_KINDS_CASE });
  try {
    assert.deepEqual(db.query(`SELECT ${MANUAL_KINDS_COLUMNS.join(', ')} FROM ${VIEW} ORDER BY ${MANUAL_KINDS_ORDER}`).map(manualKindsRow), MANUAL_KINDS_WANT);
  } finally {
    db.close();
  }
});

// protects: the BigQuery fixture reading a production table, or check-views judging a wrong answer right
test("#959 BigQuery: the fixture reads only its rows, and check-views' line passes on the want and fails otherwise", async () => {
  const sql = manualKindsSql(views());
  assert.ok(!sql.includes('{{project}}.{{dataset}}'), 'a production table is read');
  for (const table of Object.keys(MANUAL_KINDS_CASE)) assert.match(sql, new RegExp(`fx_${table} AS \\(`));
  const said = [];
  const asRows = (list) => list.map((r) => Object.fromEntries(MANUAL_KINDS_COLUMNS.map((k, i) => [k, r[i]])));
  await checkManualKinds({ sql: views(), run: async () => asRows(MANUAL_KINDS_WANT), say: (ok, line) => said.push([ok, line]) });
  await checkManualKinds({ sql: views(), run: async () => asRows(MANUAL_KINDS_WANT.slice(1)), say: (ok, line) => said.push([ok, line]) });
  assert.deepEqual(said.map(([ok]) => ok), [true, false]);
});

// protects: the weekly report losing the query, or one copy of its skill drifting from the other
test('#959 the weekly report reads manual steps per release by kind, in both copies of its skill', () => {
  const queries = fs.readFileSync(path.join(systemRoot(), 'report/queries.sql'), 'utf8');
  assert.match(queries, /-- 28\. Manual steps per release, by kind[\s\S]*v_manual_steps_by_kind/);
  for (const file of ['skills/train-weekly-report/SKILL.md', '.claude/skills/train-weekly-report/SKILL.md']) assert.match(fs.readFileSync(path.join(productRoot(), file), 'utf8'), /\(query 28, #959, `v_manual_steps_by_kind`\)/, file);
});
