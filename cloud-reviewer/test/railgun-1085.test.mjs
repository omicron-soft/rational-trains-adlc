// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ID_OF } from '../../quality/journal.mjs';
import { MAIN_LOG_ARGS, mainRows, parseMainLog, pathClass } from '../../quality/railgun.mjs';
import { BASELINE, WEEKS_CASE, WEEKS_COLUMNS, WEEKS_WANT, baselineMisses, checkBaseline, railgunSql } from '../../quality/railgun-check.mjs';
import { FLOOR, planPrs, unseenCommits, waitFor } from '../../quality/backfill-railgun.mjs';
import { VIEWS } from '../../quality/journal-install.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const quality = (rel) => fs.readFileSync(path.join(systemRoot(), 'quality', rel), 'utf8');
const views = () => Object.fromEntries(fs.readdirSync(path.join(systemRoot(), 'quality/views')).map((f) => [f.replace(/\.sql$/, ''), quality(`views/${f}`)]));
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

// What `git log` (MAIN_LOG_ARGS) prints: \x01 before each commit's header, a NUL and a newline after it, then
// NUL-separated numstat, a rename as "A\tD\t" and its two paths, a binary file as "-\t-".
const LOG = [
  `\x01${A}\t${B} ${C}\t2026-10-16T15:50:27+02:00\tMerge pull request #1130 from o/train/0.5.19.1\0\n`,
  '352\t0\t.claude/skills/x/SKILL.md\0',
  '4\t2\t\0old/name.mjs\0new/name.mjs\0',
  '-\t-\tdocs/img/ride.png\0',
  `\n\x01${B}\t${C}\t2026-09-11T22:01:33+02:00\tA subject\twith a tab\0\n`,
  '10\t1\tsrc/a.js\0',
  `\x01${C}\t\t2026-09-10T19:27:54+02:00\tInitial commit\0`,
].join('');

test("#1085 main's history: git's numstat parsed into raw rows, each commit's own row last", () => {
  assert.ok(MAIN_LOG_ARGS.includes('--first-parent') && MAIN_LOG_ARGS.includes('--diff-merges=first-parent') && MAIN_LOG_ARGS.includes('-z'));
  const parsed = parseMainLog(LOG);
  assert.deepEqual(
    parsed.map((c) => [c.sha[0], c.parents, c.subject, c.files.length]),
    [
      ['a', 2, 'Merge pull request #1130 from o/train/0.5.19.1', 3],
      ['b', 1, 'A subject\twith a tab', 1],
      ['c', 0, 'Initial commit', 0],
    ],
  );
  assert.deepEqual(parsed[0].files, [
    { path: '.claude/skills/x/SKILL.md', previousPath: null, additions: 352, deletions: 0 },
    { path: 'new/name.mjs', previousPath: 'old/name.mjs', additions: 4, deletions: 2 },
    { path: 'docs/img/ride.png', previousPath: null, additions: 0, deletions: 0 },
  ]);
  const rows = mainRows(parsed, { recordedAt: '2026-10-16T12:00:00.000Z' });
  assert.deepEqual(
    rows.map((r) => [r.sha[0], r.path, r.additions, r.deletions]),
    [
      ['a', '.claude/skills/x/SKILL.md', 352, 0],
      ['a', 'new/name.mjs', 4, 2],
      ['a', 'docs/img/ride.png', 0, 0],
      ['b', 'src/a.js', 10, 1],
      ['a', null, 356, 2],
      ['b', null, 10, 1],
      ['c', null, 0, 0],
    ],
  );
  assert.equal(rows[4].committed_at, '2026-10-16T13:50:27.000Z');
  assert.equal(rows[4].subject, 'Merge pull request #1130 from o/train/0.5.19.1');
  assert.equal(rows[1].previous_path, 'old/name.mjs');
  const columns = JSON.parse(quality('schema/main_commits.json'));
  const names = columns.map((c) => c.name);
  for (const row of rows) {
    for (const key of Object.keys(row)) assert.ok(names.includes(key), `main_commits: ${key} is no column`);
    for (const c of columns.filter((c) => c.mode === 'REQUIRED')) assert.ok(row[c.name] != null, `main_commits: ${c.name} is required`);
  }
  assert.ok(!names.some((n) => /class|rate|rg_|speed|week/.test(n)), 'main_commits stores no computation');
  assert.notEqual(ID_OF.main_commits(rows[0]), ID_OF.main_commits(rows[4]));
  assert.ok(ID_OF.main_commits(rows[4]).endsWith(':2026-10-16T12:00:00.000Z'));
  assert.deepEqual(parseMainLog(''), []);
});

test('#1085 the backfill: merged PRs once, main commits not yet loaded, and a wait at the REST floor', () => {
  const rows = [
    { pr: '1074', car_issue: '872', head: A, merged_at: '1.79E9' },
    { pr: '818', car_issue: '697', head: B, merged_at: '1.78E9' },
    { pr: '1150', car_issue: '1085', head: C, merged_at: null },
    { pr: '483', car_issue: null, head: null, merged_at: '1.77E9' },
  ];
  assert.deepEqual(planPrs(rows), [
    { number: 483, carIssue: null, headRefOid: null, mergedAt: '1.77E9' },
    { number: 818, carIssue: 697, headRefOid: B, mergedAt: '1.78E9' },
    { number: 1074, carIssue: 872, headRefOid: A, mergedAt: '1.79E9' },
  ]);
  assert.deepEqual(planPrs(rows, [1074, 1150]).map((n) => n.number), [1074], 'an open PR is never loaded, even by name');
  const day = (iso) => String(Date.parse(iso) / 1000);
  const october = [{ pr: '1', merged_at: day('2026-10-11T23:59:59Z') }, { pr: '2', merged_at: day('2026-10-12T00:00:00Z') }, { pr: '3', merged_at: '1.7918E9' }];
  assert.deepEqual(planPrs(october, [], '2026-10-12').map((n) => n.number), [2, 3], 'since: merged on or after that UTC day');
  assert.throws(() => planPrs(october, [], '12.10.2026'), /--since 12\.10\.2026: not a day/);
  const parsed = parseMainLog(LOG);
  assert.deepEqual(unseenCommits(parsed, [A, C]).map((c) => c.sha), [B]);
  assert.equal(waitFor({ remaining: FLOOR, reset: 0 }), 0);
  assert.equal(waitFor({ remaining: FLOOR - 1, reset: 2_000 }, 1_000_000), 1_005_000);
  assert.equal(waitFor({ remaining: 0, reset: 100 }, 1_000_000), 5_000, 'a reset already past waits only the margin');
  assert.equal(waitFor(undefined), 0);
});

test('#1085 the horizons: H1/H2 derived in v_railgun, H3 a view over main; no stored label', () => {
  const sql = views();
  assert.match(sql.v_railgun, /IF\(go_at IS NOT NULL, 'H1', 'H2'\) AS horizon/);
  assert.match(sql.v_railgun, /IF\(s_window >= 300, \(code_add \+ tests_add\) \/ \(s_window \/ 3600\), NULL\) AS rg_pr_window/);
  for (const table of ['car_diffs', 'car_commits', 'main_commits', 'cars']) assert.ok(!quality(`schema/${table}.json`).includes('"horizon"'), `${table} stores a horizon`);
  for (const [p, want] of [
    ['apps/web/src/metrics/formulas.generated.json', 'code'],
    ['packages/mail-templates/dist/invite.html', 'code'],
    ['apps/web/src/utils/changelog.generated.json', 'release'],
  ])
    assert.equal(pathClass(p), want, p);
  const setup = quality('setup.sh');
  assert.match(setup, /^table main_commits recorded_at sha,path "/m);
  const at = (v) => VIEWS.indexOf(v);
  assert.ok(at('main_commits_latest') >= 0 && at('main_commits_latest') < at('railgun_lines'));
  assert.ok(at('railgun_lines') < at('v_railgun_weeks'));
  assert.match(sql.railgun_lines, /SELECT 'main' AS kind, CAST\(NULL AS INT64\) AS pr/);
  assert.match(sql.v_railgun_weeks, /DATE\(c\.committed_at, '\{\{time_zone\}\}'\)/);
  const weeks = railgunSql(sql, 'v_railgun_weeks');
  assert.ok(!weeks.includes('{{project}}.{{dataset}}'), 'the weekly fixture reads a production table');
  assert.equal(WEEKS_WANT[0].length, WEEKS_COLUMNS.length);
  assert.equal(new Set(WEEKS_CASE.map((r) => r.sha)).size, 4);
  assert.match(sql.v_railgun_weeks, /GREATEST\(1, LEAST\(7, /, 'a week of a future-dated commit never has 0 days');
});

test("#1085 the baseline pins: a row that misses its hand figure is named, a missing row is a miss", () => {
  assert.ok(BASELINE.cars.length >= 5 && BASELINE.trains.length >= 3 && BASELINE.weeks.length >= 3);
  assert.ok(BASELINE.cars.some((c) => c.horizon === 'H2'), 'an H2 car is pinned');
  const exact = {
    cars: BASELINE.cars.map((c) => ({ ...c })),
    trains: BASELINE.trains.map((t) => ({ ...t })),
    weeks: BASELINE.weeks.map((w) => ({ ...w })),
  };
  assert.deepEqual(baselineMisses(exact), []);
  const off = structuredClone(exact);
  off.cars[0].rg_net = Number(off.cars[0].rg_net ?? 0) + 5;
  off.trains.pop();
  const misses = baselineMisses(off);
  assert.equal(misses.length, 2);
  assert.match(misses.join(' '), /rg_net/);
  assert.match(misses.join(' '), /no row/);
});

// protects: #874 the baseline reads its owner's rows only, never another repository's sharing a PR, train or week
test('#874 the baseline filters every view by the repository it was measured on, whichever deployment runs it', async () => {
  const owner = 'example-owner/first-product';
  const conflict = (rows) => [...rows.map((r) => ({ ...r, repo: REPO, code_add: 222, lines: 1, commits: 1 })), ...rows.map((r) => ({ ...r, repo: owner }))];
  const live = { v_railgun: conflict(BASELINE.cars), v_railgun_trains: conflict(BASELINE.trains), v_railgun_weeks: conflict(BASELINE.weeks) };
  const asked = [];
  const query = async (sql) => {
    asked.push(sql);
    const rows = live[/\.(v_railgun\w*)`/.exec(sql)[1]];
    return sql.includes(`repo = '${owner}'`) ? rows.filter((r) => r.repo === owner) : rows;
  };
  const said = [];
  await checkBaseline({ query, token: 't', say: (ok, line) => said.push([ok, line]), repo: owner });
  assert.equal(asked.length, 3);
  for (const sql of asked) assert.ok(sql.includes(`repo = '${owner}'`), sql);
  assert.deepEqual(said.map(([ok]) => ok), [true], said[0]?.[1]);
  assert.deepEqual(baselineMisses({ cars: live.v_railgun, trains: live.v_railgun_trains, weeks: live.v_railgun_weeks }, owner), []);
});

// protects: #874 with no baseline repository set the check reads not applicable, never a FAIL nor a pass
test('#874 the baseline with RT_RAILGUN_BASELINE_REPO unset is not applicable and queries nothing', async () => {
  const said = [];
  await checkBaseline({ query: async () => assert.fail('no query'), token: 't', say: (ok, line) => said.push([ok, line]), repo: null });
  assert.equal(said.length, 1);
  assert.equal(said[0][0], null);
  assert.match(said[0][1], /not applicable, RT_RAILGUN_BASELINE_REPO/);
});

// protects: #874 a malformed RT_RAILGUN_BASELINE_REPO fails the check, never a silent not applicable
test('#874 a bad baseline repository setting fails the baseline, naming it', async () => {
  const said = [];
  const before = process.env.RT_RAILGUN_BASELINE_REPO;
  process.env.RT_RAILGUN_BASELINE_REPO = 'no-slash';
  try {
    await checkBaseline({ query: async () => assert.fail('no query'), token: 't', say: (ok, line) => said.push([ok, line]) });
  } finally {
    if (before === undefined) delete process.env.RT_RAILGUN_BASELINE_REPO;
    else process.env.RT_RAILGUN_BASELINE_REPO = before;
  }
  assert.equal(said.length, 1);
  assert.equal(said[0][0], false);
  assert.match(said[0][1], /RT_RAILGUN_BASELINE_REPO/);
});
