import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig, NO_BILLING_ROWS, renderTemplate } from '../../lib/config.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { BILLING_VIEWS, billConfig, billNow, billSetting, readsAsSaid } from '../../quality/billing.mjs';
import { installViews } from '../../quality/journal-install.mjs';
import { billNotRead, renderHistory } from '../../quality/summary.mjs';
import { fakeTables } from './fixtures/bigquery-tables.mjs';

const ROOT = systemRoot();
const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const TABLE = 'example-project.cost_export.gcp_billing_export_v1_0A';
const OTHER = 'example-project.another_export.gcp_billing_export_v1_0B';
/** @param {Record<string, string>} env */
const cfgOf = (env) => loadConfig({ root: null, env: { ...NAMES_ENV, ...env }, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null } });
const JOURNAL = `${cfgOf({}).project}.${cfgOf({}).dataset}.`;
const rendered = (/** @type {any} */ cfg) => BILLING_VIEWS.map((v) => renderTemplate(read(`quality/views/${v}.sql`), cfg, { fact: () => null }));
/** Every backquoted table a text reads but the journal's own. @param {string} sql */
const tablesRead = (sql) => [...sql.matchAll(/`([^`]+\.[^`]+\.[^`]+)`/g)].map((m) => m[1]).filter((t) => !t.startsWith(JOURNAL));

// protects: a billing account's export written into a shipped file, or a view that reads one whatever the setting says
test('[1986-ec5954] no shipped view or SQL file names a billing export table; with RT_BILLING_EXPORT both views read it, with none they read none and say the cost is not read', () => {
  const sqlFiles = ['quality/views', 'quality/views-sqlite', 'report'].flatMap((dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.sql')).map((f) => `${dir}/${f}`));
  for (const file of sqlFiles) assert.doesNotMatch(read(file), /billing_export\.\w+`|gcp_billing_export_v1_/, file);
  for (const view of BILLING_VIEWS) assert.match(read(`quality/views/${view}.sql`), /FROM \{\{billing_export\}\}/, view);

  for (const table of [TABLE, OTHER]) {
    const views = rendered(cfgOf({ RT_BILLING_EXPORT: table }));
    assert.deepEqual(views.map(tablesRead), [[table], [table]], table);
    assert.ok(views.every((v) => !v.includes(NO_BILLING_ROWS) && readsAsSaid(v, { state: 'read', table, why: null })));
    assert.match(views[0], /FROM UNNEST\(\[CAST\(NULL AS STRING\)\]\) AS why\nWHERE why IS NOT NULL/, 'no row says the bill is not read');
    assert.match(views[1], /CAST\(NULL AS STRING\) AS bill_not_read/);
  }
  for (const [env, why] of /** @type {const} */ ([[{ RT_BILLING_EXPORT: 'none' }, 'RT_BILLING_EXPORT is none'], [{}, 'RT_BILLING_EXPORT is unset']])) {
    const views = rendered(cfgOf(env));
    assert.deepEqual(views.map(tablesRead), [[], []], why);
    assert.ok(views.every((v) => v.includes(NO_BILLING_ROWS) && readsAsSaid(v, { state: 'none', table: null, why })), why);
    assert.match(views[0], /SELECT CURRENT_DATE\('[^']+'\), CAST\(NULL AS INT64\), 'billing_export', CONCAT\('not read: ', why\), CAST\(NULL AS FLOAT64\)/);
    assert.ok(views[0].includes(`FROM UNNEST(['${why}']) AS why`), why);
    assert.ok(views[1].includes(`'${why}' AS bill_not_read`), why);
  }
  const unread = billNow(billSetting(TABLE), () => 'no such table');
  const views = rendered(billConfig(cfgOf({ RT_BILLING_EXPORT: TABLE }), unread));
  assert.deepEqual(views.map(tablesRead), [[], []], 'a table not read is read by neither view');
  assert.ok(views[0].includes(`FROM UNNEST(['RT_BILLING_EXPORT names ${TABLE}, which is not read: no such table']) AS why`));
});

// protects: the reader's filters dropping the not-read row, or a bill not read shown as 0 or as an empty bill
test("the history says the bill is not read where the views say so, and an export read with no charge apart from it", () => {
  const notRead = [{ source: 'billing_export', day: '2026-12-04', item: 'not read: RT_BILLING_EXPORT is none', cost_usd: null, credits_usd: null, net_usd: null, unknown_parts: 1 }];
  assert.equal(billNotRead(notRead), 'RT_BILLING_EXPORT is none');
  const gemini = [{ day: '2026-12-01', runs: '3', estimate_usd: '1.5', unknown_runs: '0', billed_usd: null, final: true, bill_not_read: 'RT_BILLING_EXPORT is none' }];
  const body = renderHistory({ costs: notRead, gemini, updated: '2026-12-04T10:00:00Z' });
  assert.match(body, /_The bill is not read \(RT_BILLING_EXPORT is none\): the cost is unknown, not 0\._/);
  assert.match(body, /\| 2026-12-01 \| 3 \| \$1\.50 \| not read \| not read \|/);
  assert.doesNotMatch(body, /\| 2026-12-04 \|/, 'the row that says so is no day of the bill');
  const empty = renderHistory({ costs: [], gemini: [], updated: '2026-12-04T10:00:00Z' });
  assert.match(empty, /_The billing export is read and holds no charge of this project in the last 14 days\._/);
  assert.equal(billNotRead([]), null);
});

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1986-billing-'));
const on = () => ({ ...process.env, RT_QUALITY_OFF: '0', HOME: home() });
/** The stand-in, and the project, dataset and table of each tables.get it answered. */
function standIn(tables = {}) {
  const fake = fakeTables(tables);
  /** @type {string[]} */
  const got = [];
  const fetchImpl = async (/** @type {any} */ input, /** @type {any} */ init = {}) => {
    const m = /\/projects\/([^/]+)\/datasets\/([^/]+)\/tables\/([^/?]+)$/.exec(String(input));
    if (m && (init.method ?? 'GET') === 'GET') got.push(`${m[1]}.${m[2]}.${m[3]}`);
    return fake.fetchImpl(input, init);
  };
  return { fake, got, fetchImpl };
}
/** @param {ReturnType<typeof standIn>} s @param {string | null} billing */
const install = (s, billing) => installViews({ env: on(), token: 't', fetchImpl: s.fetchImpl, version: '0.8.0', log: () => {}, pause: async () => {}, names: [...BILLING_VIEWS], billing });

// protects: the export read at another place than the setting names, a view kept from an export before, or one not read installed as if read
test('the installer reads the export where RT_BILLING_EXPORT says, and a table not read replaces the views of one read before with views that say so', async () => {
  const s = standIn({ gcp_billing_export_v1_0A: { type: 'TABLE', schema: { fields: [] } }, gcp_billing_export_v1_0B: { type: 'TABLE', schema: { fields: [] } } });
  const a = await install(s, TABLE);
  assert.equal(a.ok, true, a.left.join('\n'));
  assert.ok(s.got.includes(TABLE), s.got.join('\n'));
  assert.ok(a.did[0].endsWith(`; the cost views read ${TABLE}`), a.did[0]);
  for (const v of BILLING_VIEWS) assert.deepEqual(tablesRead(s.fake.tables[v].view.query), [TABLE], v);

  const other = await install(s, OTHER);
  assert.ok(s.got.includes(OTHER), 'a table in another dataset is asked for there');
  assert.ok(other.did[0].startsWith("the journal's views in `example_dataset`: 2 made"), other.did[0]);
  for (const v of BILLING_VIEWS) assert.deepEqual(tablesRead(s.fake.tables[v].view.query), [OTHER], v);

  const gone = 'example-project.cost_export.gcp_billing_export_v1_gone';
  const b = await install(s, gone);
  assert.equal(b.ok, true, b.left.join('\n'));
  assert.ok(s.got.includes(gone));
  assert.match(b.did[0], new RegExp(`: 2 made, 0 unchanged; the cost views say the cost is not read: RT_BILLING_EXPORT names ${gone.replaceAll('.', '\\.')}, which is not read: no such table$`));
  for (const v of BILLING_VIEWS) {
    const query = s.fake.tables[v].view.query;
    assert.deepEqual(tablesRead(query), [], `${v}: neither table A's nor B's`);
    assert.ok(query.includes(NO_BILLING_ROWS) && query.includes('which is not read: no such table'), v);
  }

  const none = await install(s, 'none');
  assert.match(none.did[0], /: 2 made, 0 unchanged; the cost views say the cost is not read: RT_BILLING_EXPORT is none$/);
  const again = await install(s, 'none');
  assert.match(again.did[0], /: 0 made, 2 unchanged; /, 'the same views are not sent again');
});

// protects: a probe of the export that got no answer (a 5xx, a timeout) taken for a table not read, replacing views that read it
test('a probe of the export that gets no answer fails the views step and leaves the views as they are; a refused read is a table not read', async () => {
  const s = standIn({ gcp_billing_export_v1_0A: { type: 'TABLE', schema: { fields: [] } } });
  assert.equal((await install(s, TABLE)).ok, true);
  const before = BILLING_VIEWS.map((v) => s.fake.tables[v].view.query);
  const answering = (/** @type {number} */ status, /** @type {string} */ message) => ({
    ...s,
    fetchImpl: async (/** @type {any} */ input, /** @type {any} */ init = {}) => (String(input).endsWith('/tables/gcp_billing_export_v1_0A') ? new Response(JSON.stringify({ error: { code: status, message } }), { status }) : s.fetchImpl(input, init)),
  });
  const down = await install(answering(503, 'Backend error'), TABLE);
  assert.equal(down.ok, false);
  assert.match(down.left.join('\n'), /views .*RT_BILLING_EXPORT's table could not be checked: .*503 Backend error/);
  assert.deepEqual(BILLING_VIEWS.map((v) => s.fake.tables[v].view.query), before, 'the views that read the table stay');

  const refused = await install(answering(403, 'Access Denied: Table gcp_billing_export_v1_0A'), TABLE);
  assert.equal(refused.ok, true, refused.left.join('\n'));
  assert.match(refused.did[0], /the cost views say the cost is not read: RT_BILLING_EXPORT names .*, which is not read: .*403 Access Denied/);
});
