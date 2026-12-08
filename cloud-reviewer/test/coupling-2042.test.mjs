import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { COUPLING_COLUMNS, COUPLING_ROWS, COUPLING_WANT, couplingRow, couplingSql } from '../../quality/check-views/coupling.mjs';
import { AMBULANCE, ambulancePairs, couplingReport, hotSql, pairsSql, partners, readCoupling } from '../../quality/coupling.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';

const root = productRoot();
const read = (/** @type {string} */ p) => fs.readFileSync(path.join(root, p), 'utf8');
const views = path.join(systemRoot(), 'quality/views');
const sql = Object.fromEntries(fs.readdirSync(views).filter((f) => f.endsWith('.sql')).map((f) => [f.replace(/\.sql$/, ''), fs.readFileSync(path.join(views, f), 'utf8')]));
const code = (/** @type {string} */ name) => sql[name].replace(/--[^\n]*/g, '');

const asRows = (/** @type {string} */ view) => COUPLING_WANT[view].map((row) => Object.fromEntries(COUPLING_COLUMNS[view][0].split(' ').map((k, i) => [k, row[i]])));
const PAIRS = asRows('v_cochange');
const HERO_PAIR = PAIRS.find((p) => p.file_a.endsWith('HeroBand.js'));
const HOT = asRows('v_hot_paths');

test('#2042 the coupling fixture reads no journal table, and wants every column', () => {
  for (const view of Object.keys(COUPLING_COLUMNS)) {
    const text = couplingSql(sql, view).bigquery;
    assert.ok(!text.includes('{{project}}.{{dataset}}'), `${view} reads the dataset`);
    for (const row of COUPLING_WANT[view]) assert.equal(row.length, COUPLING_COLUMNS[view][0].split(' ').length, `${view}: a want per column`);
  }
  assert.ok(COUPLING_ROWS.lines.filter((l) => l.pr === 9301).length === 40, 'the sweep is a 40-file car');
  assert.deepEqual(couplingRow({ cross_domain: 'true', jaccard: '1.0', cochanges: '4', train_issues: '9211' }, 'v_cochange').filter((v) => v != null), [true, 4, 1, '9211']);
  assert.deepEqual(couplingRow({ domain_a: '.', domain_b: '.' }, 'v_cochange').slice(2, 4), ['.', '.'], "the root's domain read as itself, never as a number (rt#410)");
});

test('#2042 the views keep small cars, product code, and the last 10 trains', () => {
  for (const name of ['v_cochange', 'v_hot_paths']) {
    const text = code(name);
    assert.match(text, /l\.kind = 'diff' AND l\.class = 'code' AND IFNULL\(l\.additions, 0\) \+ IFNULL\(l\.deletions, 0\) > 0/, name);
    assert.match(text, /NOT REGEXP_CONTAINS\(l\.path, r'\\\.generated\\\.\[\^\/\]\+\$\|\(\^\|\/\)dist\/'\)/, name);
    assert.match(text, /NOT STARTS_WITH\(IFNULL\((?:c\.)?branch, ''\), 'train\/'\)/, name);
  }
  assert.match(code('v_cochange'), /GROUP BY repo, car HAVING COUNT\(\*\) <= 15/);
  assert.match(code('v_cochange'), /HAVING COUNT\(\*\) >= 3/);
  assert.match(code('v_cochange'), /IFNULL\(car_issue, pr\) AS car/);
  assert.match(code('v_cochange'), /ORDER BY i LIMIT 1\),\n\s+'\.'\) AS domain/, "a file with no domain is '.', one domain for all of them");
  assert.match(code('v_hot_paths'), /WHERE rn <= 10/);
  assert.match(code('v_hot_paths'), /HAVING COUNT\(DISTINCT c\.train_issue\) >= 3/);
  const page = read('docs/designs/quality-metrics.md');
  const skip = code('v_cochange').match(/seg NOT IN \(([^)]+)\)/)[1].replace(/'/g, '').split(', ');
  for (const folder of skip) assert.ok(page.includes(`\`${folder}\``), `the page names ${folder} as structure`);
});

test('#2042 coupling.mjs prints the pairs, the hot paths and the Ambulance list from fixture rows', async () => {
  /** @type {string[]} */
  const sent = [];
  const queryImpl = async (/** @type {{ bigquery: string }} */ q) => {
    sent.push(q.bigquery);
    return q.bigquery.includes('v_cochange') ? PAIRS : HOT;
  };
  const data = await readCoupling({ train: 9211, token: 'stand-in', queryImpl: /** @type {any} */ (queryImpl) });
  assert.equal(sent.length, 2);
  for (const q of sent) assert.match(q, /WHERE repo = '\{\{repo\}\}' AND 9211 IN UNNEST\(train_issues\)/);
  const md = couplingReport(data, { train: 9211, top: 15 });
  assert.match(md, /^### Coupling in train #9211/);
  assert.match(md, /\*\*Cross-domain share: 1 of 3 pairs \(33%\)\*\*/);
  assert.match(md, /2 pairs at Jaccard ≥ 0\.8/);
  assert.match(md, /\| `src\/pages\/property\/ExpenseFormDialog\.js` \| `src\/pages\/property\/RentReceiptFormDialog\.js` \| 4 \| 4 \/ 4 \| 1\.00 \| property \(one\) \|/);
  assert.match(md, /\| `src\/context\/UserContext\.js` \| 3 \| 3 \| 30 \| 6 \|/);
  const ambulance = md.slice(md.indexOf("#### For the Ambulance's decision list"));
  assert.match(ambulance, /HeroBand\.js.*rentTax\.js.*myRatioV2 → property/);
  assert.doesNotMatch(ambulance, /ExpenseFormDialog/);
  assert.deepEqual(ambulancePairs(PAIRS), [HERO_PAIR]);
  assert.deepEqual(AMBULANCE, { jaccard: 0.5, cochanges: 4 });
  assert.deepEqual(partners(PAIRS)[0], { file: HERO_PAIR.file_a, partners: 1, cochanges: 4 });
  assert.match(couplingReport({ pairs: [], hot: [] }), /0 of 0 pairs \(no pairs\)[\s\S]*#### Hot paths\n\nNone\./);
  assert.equal(couplingReport(new Error('403 Access Denied\nmore')), '### Coupling\n\nNot read: 403 Access Denied.');
  assert.doesNotMatch(pairsSql().bigquery, /UNNEST/);
  assert.doesNotMatch(hotSql().bigquery, /UNNEST/);
  assert.throws(() => pairsSql({ train: '1; DROP' }), /not a train issue/);
});

test("#2042 the weekly report, the close-out and the Ambulance read it; journal-install.mjs's list makes the views", () => {
  const queries = read(`${systemPrefix()}report/queries.sql`);
  const q16 = queries.slice(queries.indexOf('-- 16. Coupling'), queries.indexOf('-- 17. '));
  assert.equal((q16.match(/`\{\{project\}\}\.\{\{dataset\}\}\.v_cochange` WHERE repo = '\{\{journal_repo\}\}'/g) ?? []).length, 3);
  assert.match(q16, /COUNTIF\(jaccard >= 0\.8\) tight/);
  const skill = read(`${systemPrefix()}skills/train-weekly-report/SKILL.md`);
  assert.equal(read('.claude/skills/train-weekly-report/SKILL.md'), skill);
  assert.match(skill, /coupling \(query 16, #2042\)/);
  assert.match(read('.github/ISSUE_TEMPLATE/train-close-out.md'), /node rational-trains\/quality\/coupling\.mjs --train <train issue>\n {2}node rational-trains\/quality\/history\.mjs --post/);
  assert.match(read('.github/ISSUE_TEMPLATE/ambulance-train.md'), /`\/deslop-shared-libs` starts from `node rational-trains\/quality\/coupling\.mjs`/);
  assert.match(VIEWS.join(' '), /v_pr_size v_hot_paths v_cochange trains_latest/);
});
