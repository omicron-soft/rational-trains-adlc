import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isValid, loadSettings, REGISTRY } from '../../lib/settings.mjs';
import { carMaxCodeLines, carSplitCodeLines, LARGE_CODE_LINES, SPLIT_CODE_LINES, LEGACY_CAP_FROM, LEGACY_CAP_UNTIL, prSize, sizeLine, sizeStatusText } from '../../quality/pr-size.mjs';
import { syncRows } from '../../quality/reviews.mjs';
import { capOf, syncPr } from '../../quality/sync.mjs';
import { recordLate } from '../../quality/record.mjs';
import { stored } from '../../quality/sqlite-journal.mjs';
import { tableSchema } from '../../quality/sqlite-schema.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { LATEST_CAP_CASE } from '../../quality/check-views/repo.mjs';
import { capsCounted } from '../../quality/history.mjs';
import { systemPrefix, productRoot } from '../../lib/system-root.mjs';

const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const read = (file) => fs.readFileSync(path.join(productRoot(), `${systemPrefix()}${file}`), 'utf8');

const ENTRY = REGISTRY.find((e) => e.variable === 'RT_CAR_MAX_CODE_LINES');
const code = (lines) => [{ path: 'src/f.js', status: 'added', additions: lines, deletions: 0, comment_additions: 0, comment_deletions: 0, blank_additions: 0, blank_deletions: 0, type_comment_additions: 0, moved_additions: 0, moved_deletions: 0 }];

/** A product file of its own: the loader reads RT_CAR_MAX_CODE_LINES from it alone. @param {string} line */
function productWith(line) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-cap-'));
  made.push(dir);
  fs.writeFileSync(path.join(dir, 'rational-trains.product.conf'), `${line}\n`);
  return loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null });
}

// protects: a cap that is no setting, a default other than today's 250, or a value outside the sane range taken
test('#801 RT_CAR_MAX_CODE_LINES: a product setting, 250 by default, a whole number from 50 to 5000', () => {
  assert.deepEqual([ENTRY.key, [...ENTRY.levels]], ['carMaxCodeLines', ['project', 'system']]);
  assert.match(read('settings.defaults.conf'), /^RT_CAR_MAX_CODE_LINES=250$/m);
  assert.match(read('rational-trains.env.example'), /RT_CAR_MAX_CODE_LINES/);
  assert.match(read('docs/designs/rational-trains-settings.md'), /^\| `RT_CAR_MAX_CODE_LINES` \| env, project, system \| `250` \(system\) \|/m);
  for (const good of ['50', '250', '500', '5000']) assert.ok(isValid(ENTRY, good), good);
  for (const bad of ['49', '5001', '0250', '25.5', '-300', 'abc', '']) assert.ok(!isValid(ENTRY, bad), bad);
  assert.equal(carMaxCodeLines(), LARGE_CODE_LINES);
  assert.equal(carMaxCodeLines(() => null), 250);
  assert.equal(carMaxCodeLines((key) => productWith('RT_CAR_MAX_CODE_LINES=500').get(key)), 500);
  assert.throws(() => carMaxCodeLines((key) => productWith('RT_CAR_MAX_CODE_LINES=20').get(key)), /RT_CAR_MAX_CODE_LINES/);
});

const SPLIT = REGISTRY.find((e) => e.variable === 'RT_CAR_SPLIT_CODE_LINES');

// protects: [2141-fa9f59] a split threshold that is no setting, a default other than 450, a cap-only product that loses its cap, or a value below the cap taken
test('[2141-fa9f59] RT_CAR_SPLIT_CODE_LINES: 450 from the defaults file, at least the cap without an override, an override below the cap refused', () => {
  assert.deepEqual([SPLIT.key, [...SPLIT.levels]], ['carSplitCodeLines', ['project', 'system']]);
  assert.match(read('settings.defaults.conf'), /^RT_CAR_SPLIT_CODE_LINES=450$/m);
  assert.match(read('rational-trains.env.example'), /RT_CAR_SPLIT_CODE_LINES/);
  assert.match(read('docs/designs/rational-trains-settings.md'), /^\| `RT_CAR_SPLIT_CODE_LINES` \| env, project, system \| `450` \(system\) \|/m);
  for (const bad of ['49', '0450', '4.5', 'abc']) assert.ok(!isValid(SPLIT, bad), bad);
  assert.equal(SPLIT_CODE_LINES, 450);
  assert.equal(carSplitCodeLines(productWith('# none')), 450, 'the system default, over the default cap');
  assert.equal(carSplitCodeLines(productWith('RT_CAR_MAX_CODE_LINES=500')), 500, 'a cap-only 500 keeps working: the split reads as the cap');
  assert.equal(carSplitCodeLines(productWith('RT_CAR_MAX_CODE_LINES=5000')), 5000, 'a cap-only 5000 too');
  assert.equal(carSplitCodeLines(productWith('RT_CAR_SPLIT_CODE_LINES=600')), 600);
  assert.equal(carSplitCodeLines(productWith('RT_CAR_MAX_CODE_LINES=500\nRT_CAR_SPLIT_CODE_LINES=500')), 500, 'equal to the cap is allowed');
  assert.throws(() => carSplitCodeLines(productWith('RT_CAR_SPLIT_CODE_LINES=200')), /RT_CAR_SPLIT_CODE_LINES is 200, .* below RT_CAR_MAX_CODE_LINES \(250\)/);
  assert.throws(() => carSplitCodeLines(productWith('RT_CAR_MAX_CODE_LINES=500\nRT_CAR_SPLIT_CODE_LINES=450')), /below RT_CAR_MAX_CODE_LINES \(500\)/);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'car-split-'));
  made.push(empty);
  const fromEnv = loadSettings({ env: { RT_CAR_SPLIT_CODE_LINES: '100' }, root: empty, repoRoot: empty, localDir: null });
  assert.throws(() => carSplitCodeLines(fromEnv), /RT_CAR_SPLIT_CODE_LINES is 100, from RT_CAR_SPLIT_CODE_LINES in the environment/);
});

// protects: the car report marking a car against 250 when the product set another cap, or naming the wrong one
test('#801 the car report: large over the configured cap, and its lines name that cap', () => {
  assert.deepEqual([prSize(code(300)).cap, prSize(code(300)).large], [250, true], 'the default, as today');
  assert.deepEqual([prSize(code(300), undefined, 500).large, prSize(code(501), undefined, 500).large], [false, true]);
  const over = prSize(code(612), undefined, 500);
  assert.match(sizeLine(over), / · \*\*large\*\*: over 500 code lines without comments and blanks /);
  assert.equal(sizeStatusText(over, undefined), 'large: 612 bare code lines, over 500, no estimate');
  assert.doesNotMatch(sizeLine(prSize(code(300), undefined, 500)), /large/);
});

const node = (merged) => ({ number: 77, title: 'x (#801)', state: merged ? 'MERGED' : 'OPEN', createdAt: '2026-11-09T08:00:00Z', mergedAt: merged ? '2026-11-09T10:30:00Z' : null, headRefName: 'feat/801-car-size-setting', closingIssuesReferences: { nodes: [] } });

// protects: a car row that loses the cap it was measured against, or one stamped with a later setting after the merge
test('#801 the car row: the cap stamped while the PR is open, never after the merge, and a refused setting costs only the stamp', async () => {
  assert.equal(syncRows(node(false), [], { maxCodeLines: 250 }).car.set_max_code_lines, 250);
  assert.ok(!('set_max_code_lines' in syncRows(node(true), [], { maxCodeLines: 500 }).car), 'merged: no stamp');
  assert.ok(!('set_max_code_lines' in syncRows(node(false), []).car), 'no cap read: no stamp');

  const said = [];
  assert.equal(capOf(() => 300, (l) => said.push(l)), 300);
  assert.equal(capOf(() => { throw new Error('RT_CAR_MAX_CODE_LINES is not a whole number from 50 to 5000\nmore'); }, (l) => said.push(l)), null);
  assert.deepEqual(said, ['== quality data: RT_CAR_MAX_CODE_LINES not read (RT_CAR_MAX_CODE_LINES is not a whole number from 50 to 5000): the row goes without its cap']);

  const written = [];
  const gh = (state) => (args) => (args[0] === 'repo' ? { owner: { login: 'o' }, name: 'r' } : args[1] === 'graphql' ? { data: { repository: { pullRequest: { ...node(state === 'MERGED'), commits: { nodes: [] } } } } } : { check_runs: [] });
  const quiet = { recordImpl: async (rows) => (written.push(rows.cars[0]), { ok: true }), defaultsImpl: async () => null, ranImpl: () => null, railgunImpl: async () => ({ ok: true }) };
  assert.equal((await syncPr(77, { gh: gh('OPEN'), ...quiet, capImpl: () => 250 })).ok, true);
  assert.equal((await syncPr(77, { gh: gh('MERGED'), ...quiet, capImpl: () => 500 })).ok, true);
  assert.deepEqual(written.map((c) => c.set_max_code_lines), [250, undefined]);
});

// protects: a car row or its events lost on a journal whose cars table has no column yet, in either store's words
test('#801 a cars table without set_max_code_lines: the row and its events go again without it, said once; with it, one write', async () => {
  const car = { pr: 77, recorded_at: '2026-11-09T08:00:00Z', source: 'sync', set_max_code_lines: 250 };
  const events = [{ event_id: '77:pr_opened' }];
  const older = tableSchema('cars').filter((f) => f.name !== 'set_max_code_lines');
  const stores = {
    bigquery: (fields) => async (tables) => ('set_max_code_lines' in tables.cars[0] && !fields.some((f) => f.name === 'set_max_code_lines') ? { ok: false, error: 'cars: insert refused: no such field: set_max_code_lines.', written: {} } : { ok: true, written: { cars: 1, car_events: 1 } }),
    sqlite: (fields) => async (tables) => {
      try {
        stored('cars', fields, tables.cars[0], 0);
        return { ok: true, written: { cars: 1, car_events: tables.car_events.length } };
      } catch (error) {
        return { ok: false, error: error.message, written: {} };
      }
    },
  };
  for (const [name, store] of Object.entries(stores)) {
    const calls = [];
    const said = [];
    const behind = await recordLate({ cars: [car], car_events: events }, { what: "PR #77's row", recordImpl: async (t) => (calls.push(t), store(older)(t)), warn: (l) => said.push(l) });
    assert.equal(behind.ok, true, name);
    assert.deepEqual(calls.map((t) => ['set_max_code_lines' in t.cars[0], t.car_events]), [[true, events], [false, events]], name);
    assert.deepEqual(said, ["cars has no set_max_code_lines yet (bash rational-trains/quality/setup.sh --tables adds it): PR #77's row went without it"], name);

    calls.length = 0;
    said.length = 0;
    const current = await recordLate({ cars: [car], car_events: events }, { recordImpl: async (t) => (calls.push(t), store(tableSchema('cars'))(t)), warn: (l) => said.push(l) });
    assert.deepEqual([current.ok, calls.length, 'set_max_code_lines' in calls[0].cars[0], said], [true, 1, true, []], name);
  }
});

const at = (day, hm) => `${day}T${hm}:00Z`;
const raw = (rows) => Object.fromEntries(Object.entries(rows).map(([table, list]) => [table, list.map((r) => ({ source: 'fixture', head: 'h', ...r }))]));

// protects: a resync after a change to 500 serving 500 or NULL on SQLite where the car was measured against 250
test('#801 SQLite: capture at 250, the setting moved to 500, a resync after the merge: cars_latest and v_pr_size keep 250', async () => {
  const written = [];
  const gh = (merged) => (args) => (args[0] === 'repo' ? { owner: { login: 'o' }, name: 'r' } : args[1] === 'graphql' ? { data: { repository: { pullRequest: { ...node(merged), commits: { nodes: [] } } } } } : { check_runs: [] });
  const quiet = { recordImpl: async (rows) => (written.push(rows.cars[0]), { ok: true }), defaultsImpl: async () => null, ranImpl: () => null, railgunImpl: async () => ({ ok: true }) };
  await syncPr(77, { gh: gh(false), ...quiet, capImpl: () => 250 });
  await syncPr(77, { gh: gh(true), ...quiet, capImpl: () => 500 });
  const cars = written.map((c, i) => ({ ...c, recorded_at: at('2026-11-09', i ? '11:00' : '09:00') }));
  const db = fixtureJournal({
    rows: raw({
      cars,
      car_diffs: [{ pr: 77, path: 'src/f.js', status: 'added', additions: 300, deletions: 0, ...code(300)[0], recorded_at: at('2026-11-09', '10:00') }],
      car_commits: [{ pr: 77, sha: 'c77', path: null, recorded_at: at('2026-11-09', '10:00') }],
    }),
  });
  try {
    assert.deepEqual(db.query('SELECT set_max_code_lines FROM cars_latest WHERE pr = 77').map((r) => Number(r.set_max_code_lines)), [250]);
    assert.deepEqual(db.query('SELECT bare_code_lines, max_code_lines, large FROM v_pr_size WHERE pr = 77').map((r) => [Number(r.bare_code_lines), Number(r.max_code_lines), Boolean(r.large)]), [[300, 250, true]]);
  } finally {
    db.close();
  }
  const cap = fixtureJournal({ rows: raw({ cars: LATEST_CAP_CASE.rows }) });
  try {
    assert.deepEqual(cap.query('SELECT pr, set_max_code_lines FROM cars_latest ORDER BY pr').map((r) => [Number(r.pr), r.set_max_code_lines == null ? null : Number(r.set_max_code_lines)]), LATEST_CAP_CASE.want);
  } finally {
    cap.close();
  }
});

// protects: the views' legacy window drifting from the module's, which says where 250 is known without a stamp
test('#801 the legacy window: the same days in both v_pr_size views and pr-size.mjs', () => {
  assert.deepEqual([LEGACY_CAP_FROM, LEGACY_CAP_UNTIL], ['2026-10-29', '2026-11-10']);
  const bigquery = read('quality/views/v_pr_size.sql');
  const sqlite = read('quality/views-sqlite/v_pr_size.sql');
  assert.ok(bigquery.includes(`merged_at >= TIMESTAMP '${LEGACY_CAP_FROM} 00:00:00+00' AND merged_at < TIMESTAMP '${LEGACY_CAP_UNTIL} 00:00:00+00', ${LARGE_CODE_LINES}, NULL`));
  assert.ok(sqlite.includes(`merged_at >= unixepoch('${LEGACY_CAP_FROM} 00:00:00+00:00') AND merged_at < unixepoch('${LEGACY_CAP_UNTIL} 00:00:00+00:00'), ${LARGE_CODE_LINES}, NULL`));
});

// protects: a history label naming today's setting in place of the caps its share counted, mixed or from an older view
test('#801 the history labels: the caps counted, one or each car\'s, never today\'s setting', () => {
  assert.equal(capsCounted([{ large_cap_min: 250, large_cap_max: 250 }]), '250');
  assert.equal(capsCounted([{ large_cap_min: 500, large_cap_max: 500 }, { large_cap_min: 250, large_cap_max: 250 }]), "each car's cap (250 to 500)");
  assert.equal(capsCounted([{ large_cap_min: 200, large_cap_max: 250 }]), "each car's cap (200 to 250)");
  assert.equal(capsCounted([{ large_cap_min: null, large_cap_max: null }]), "each car's cap");
  assert.equal(capsCounted([{ large_cars_pct: '43' }]), '250', 'a view from before #801 counted 250');
});
