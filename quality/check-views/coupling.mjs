// Trains 9201-9211, one a day from 2026-10-01: 9201 is outside the last 10. A release PR is no car.
import { body, rowsOf } from './fixture.mjs';

const CARS = { pr: 'INT64', car_issue: 'INT64', train_issue: 'INT64', branch: 'STRING', merged_at: 'TIMESTAMP' };
const LINES = { kind: 'STRING', pr: 'INT64', path: 'STRING', class: 'STRING', additions: 'INT64', deletions: 'INT64' };
const SRC = 'src';
const day = (train) => `2026-10-${String(train - 9200).padStart(2, '0')}T12:00:00Z`;

/** @type {Record<string, any>[]} */
const cars = [];
/** @type {Record<string, any>[]} */
const lines = [];
/** @param {number} pr @param {number} train @param {(string | [string, string, number, number])[]} files */
const car = (pr, train, files, { car_issue = pr, branch = `feat/${pr}-car`, merged_at = day(train) } = {}) => {
  cars.push({ pr, car_issue, train_issue: train, branch, merged_at });
  for (const f of files) {
    const [path, cls, additions, deletions] = Array.isArray(f) ? f : [f, 'code', 10, 2];
    lines.push({ kind: 'diff', pr, path, class: cls, additions, deletions });
  }
};

for (let t = 9201; t <= 9211; t += 1) car(t + 300, t, [`${SRC}/utils/analytics.js`]);
for (const t of [9209, 9210, 9211]) car(t + 400, t, [`${SRC}/context/UserContext.js`]);
car(9620, 9210, [`${SRC}/pages/login/Login.js`]);
car(9621, 9211, [`${SRC}/pages/login/Login.js`]);
for (const t of [9201, 9202, 9211]) car(t + 500, t, [`${SRC}/pages/dashboard/streams.js`]);

const X = `${SRC}/pages/library/Library.js`;
const Y = `${SRC}/components/Header/Header.js`;
car(9301, 9209, [X, Y, ...Array.from({ length: 38 }, (_, i) => `${SRC}/pages/sweep/f${String(i).padStart(2, '0')}.js`)]);
car(9302, 9210, [X, Y]);
car(9303, 9210, [X, Y]);

const EXPENSE = `${SRC}/pages/property/ExpenseFormDialog.js`;
const RECEIPT = `${SRC}/pages/property/RentReceiptFormDialog.js`;
/** @type {[string, string, number, number][]} */
const NOISE = [
  [`${SRC}/test/property/expense.test.js`, 'tests', 20, 0],
  [`${SRC}/pages/property/OldName.js`, 'code', 0, 0],
  [`${SRC}/utils/ledger.generated.js`, 'code', 50, 50],
];
car(9304, 9210, [EXPENSE, RECEIPT, ...NOISE]);
car(9305, 9210, [EXPENSE, RECEIPT, ...NOISE]);
car(9306, 9211, [EXPENSE, RECEIPT, ...NOISE]);
car(9307, 9211, [EXPENSE]);
car(9317, 9211, [RECEIPT], { car_issue: 9307, merged_at: '2026-10-11T13:00:00Z' });
car(9399, 9211, [EXPENSE, RECEIPT, `${SRC}/pages/login/Login.js`], { car_issue: 9211, branch: 'train/0.5.99', merged_at: '2026-10-12T12:00:00Z' });

const HERO = `${SRC}/pages/myRatioV2/HeroBand.js`;
const RENT_TAX = `${SRC}/shared/domain/property/rentTax.js`;
for (const [pr, t] of [[9308, 9210], [9309, 9210], [9310, 9211], [9311, 9211]]) car(pr, t, [HERO, RENT_TAX]);
car(9312, 9211, [RENT_TAX]);
car(9313, 9211, [RENT_TAX]);
for (const pr of [9314, 9315, 9316]) car(pr, 9211, ['package.json', `${SRC}/package.json`]);

export const COUPLING_ROWS = Object.freeze({ cars, lines });

const MINE = { cars_latest: 'cx_cars_latest', railgun_lines: 'cx_railgun_lines' };
const swap = (text) => body(text).replace(/`\{\{project\}\}\.\{\{dataset\}\}\.([A-Za-z0-9_]+)`/g, (whole, name) => MINE[name] ?? whole);
export const COUPLING_COLUMNS = {
  v_hot_paths: ['path trains cars additions deletions train_issues last_merged_at', 'path'],
  v_cochange: ['file_a file_b domain_a domain_b cross_domain cochanges cars_a cars_b jaccard trains train_issues last_merged_at', 'file_a, file_b'],
};
const column = (c) => (c === 'train_issues' ? `ARRAY_TO_STRING(ARRAY(SELECT CAST(t AS STRING) FROM UNNEST(train_issues) AS t), ',') AS train_issues` : /_at$/.test(c) ? `FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', ${c}) AS ${c}` : c);
const sqliteColumn = (c) => (/_at$/.test(c) ? `format_timestamp('%Y-%m-%dT%H:%M:%SZ', ${c}) AS ${c}` : c);

/**
 * BigQuery's text carries `rows`; SQLite's reads the twin in a journal whose cars_latest and railgun_lines are couplingTables(rows).
 * @param {Record<string, string>} sql  view name -> file text @param {string} view @returns {{ bigquery: string, sqlite: string }}
 */
export function couplingSql(sql, view, rows = COUPLING_ROWS) {
  const [columns, order] = COUPLING_COLUMNS[view];
  const ctes = [`cx_cars_latest AS (${rowsOf(rows.cars, CARS)})`, `cx_railgun_lines AS (${rowsOf(rows.lines, LINES)})`];
  return {
    bigquery: `WITH ${ctes.join(',\n')}\nSELECT ${columns.split(' ').map(column).join(', ')} FROM (${swap(sql[view])}) ORDER BY ${order}`,
    sqlite: `SELECT ${columns.split(' ').map(sqliteColumn).join(', ')} FROM ${view} ORDER BY ${order}`,
  };
}

/** fixtureJournal's asRows: the rows as the twins' cars_latest and railgun_lines, each of `repo`. @param {string} repo */
export const couplingTables = (repo, rows = COUPLING_ROWS) => ({
  cars_latest: rows.cars.map((r) => ({ ...r, repo })),
  railgun_lines: rows.lines.map((r) => ({ ...r, repo })),
});

/** @param {Record<string, any>} r @param {string} view */
export const couplingRow = (r, view) =>
  COUPLING_COLUMNS[view][0].split(' ').map((k) => {
    const v = r[k];
    if (v == null) return null;
    if (Array.isArray(v)) return v.map((e) => e.v).join(',');
    if (k === 'cross_domain') return v === true || v === 'true';
    return /^-?\d+(\.\d+)?$/.test(String(v)) && k !== 'train_issues' ? Number(v) : String(v);
  });

const last = '2026-10-11T12:00:00Z';
export const COUPLING_WANT = {
  v_hot_paths: [
    [`${SRC}/context/UserContext.js`, 3, 3, 30, 6, '9209,9210,9211', last],
    [`${SRC}/utils/analytics.js`, 10, 10, 100, 20, '9202,9203,9204,9205,9206,9207,9208,9209,9210,9211', last],
  ],
  v_cochange: [
    ['package.json', `${SRC}/package.json`, '.', '.', false, 3, 3, 3, 1, 1, '9211', last],
    [HERO, RENT_TAX, 'myRatioV2', 'property', true, 4, 4, 6, 0.6667, 2, '9210,9211', last],
    [EXPENSE, RECEIPT, 'property', 'property', false, 4, 4, 4, 1, 2, '9210,9211', '2026-10-11T13:00:00Z'],
  ],
};

/**
 * @param {{ sql: Record<string, string>, run: (q: import('../journal.mjs').Sql) => Promise<Record<string, any>[]>, say: (ok: boolean, line: string) => void }} o
 */
export async function checkCoupling({ sql, run: send, say }) {
  const what = {
    v_hot_paths: 'a path 3 of the last 10 trains changed is hot, one 2 of them changed is not, an 11th train is outside, a release PR is no car',
    v_cochange: 'a 40-file sweep adds no pair; 4 of 4 small cars read Jaccard 1.0, a car of two PRs once; tests, a pure rename and a generated file pair with nothing; a pair across two domains says so, and two files with no domain are one',
  };
  for (const view of Object.keys(COUPLING_COLUMNS)) {
    try {
      const got = (await send(couplingSql(sql, view))).map((r) => couplingRow(r, view));
      const ok = JSON.stringify(got) === JSON.stringify(COUPLING_WANT[view]);
      say(ok, `${view} on fixtures: ${ok ? what[view] : `got ${JSON.stringify(got)}, want ${JSON.stringify(COUPLING_WANT[view])}`}`);
    } catch (error) {
      say(false, `${view} on fixtures: ${error.message}`);
    }
  }
}
