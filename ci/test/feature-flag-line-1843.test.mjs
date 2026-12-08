// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CAR_LINES, carLines, EXIT, main, settingsColumns, startCheck } from '../../train/settings.mjs';
import { addedOf, missingOf, PENDING_COLUMNS } from '../../quality/check-views/unchanged.mjs';
import { LATE_CAR_COLUMNS, recordCar } from '../../quality/sync.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const DEFAULTS = { developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' };

async function carCommand(car, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-flag-'));
  made.push(dir);
  const file = path.join(dir, 'stand-in.json');
  fs.writeFileSync(file, JSON.stringify({ bodies: { [car]: body }, config: null }));
  return main(['--car', String(car), '--stand-in', file], { env: {} });
}

test('#1843 the Feature flag line: read whole, printed, a refused name stops the gate', async () => {
  assert.equal(CAR_LINES.featureFlag, 'Feature flag');
  for (const good of ['launch-valuables', 'a', '0day', `a${'b'.repeat(63)}`]) assert.deepEqual(carLines(`**Feature flag:** ${good}`, 1), { set: { featureFlag: good }, refused: [] }, good);
  for (const bad of ['Launch-valuables', '-launch', 'launch valuables', 'launch_valuables', 'launch;rm', '--help', `a${'b'.repeat(64)}`, '']) {
    const { set, refused } = carLines(`**Feature flag:** ${bad}`, 1);
    assert.equal(set.featureFlag, undefined, bad);
    assert.deepEqual([refused.length, refused[0]?.key], [1, 'featureFlag'], bad);
  }
  assert.deepEqual(carLines('```\n**Feature flag:** launch-x\n```', 1), { set: {}, refused: [] }, 'a quoted example sets nothing');

  const go = await carCommand(1843, '**Developer effort:** high\n**Feature flag:** launch-market\n');
  assert.equal(go.code, EXIT.go);
  assert.match(go.lines[0], /^settings: car #1843: .*review rounds 2 \(default\), feature flag launch-market \(#1843's line\)$/);
  const none = await carCommand(1843, '**Developer effort:** high\n');
  assert.match(none.lines[0], /, feature flag none \(default\)$/);
  const stop = await carCommand(1843, '**Feature flag:** Launch Market\n');
  assert.equal(stop.code, EXIT.stop);
  assert.match(stop.lines.join('\n'), /^settings: REFUSED #1843's \*\*Feature flag:\*\* line says `Launch Market`, which is not allowed: it takes a feature flag's name/m);
  assert.equal(startCheck({ car: 7, carBody: '**Feature flag:** x y', defaults: DEFAULTS, env: {} }).code, EXIT.stop);
});

test('#1843 the journal: set_feature_flag in the car row, the schema, v_cars and the pending list', () => {
  const row = (body) => settingsColumns({ car: 1, carBody: body, defaults: DEFAULTS });
  assert.deepEqual([row('**Feature flag:** launch-x').set_feature_flag, row('**Feature flag:** launch-x').set_by_issue], ['launch-x', 'feature_flag']);
  assert.deepEqual([row('**Runs alone:** yes\n**Feature flag:** launch-x').set_by_issue], ['runs_alone, feature_flag']);
  assert.deepEqual([row('').set_feature_flag, row('').set_by_issue], [null, '']);
  assert.deepEqual([row('**Feature flag:** Nope').set_feature_flag, row('**Feature flag:** Nope').set_by_issue], [null, '']);
  assert.equal(settingsColumns({}).set_feature_flag, null, 'no car issue read');

  const schema = JSON.parse(read(`${systemPrefix()}quality/schema/cars.json`));
  assert.deepEqual(schema.filter((f) => f.name === 'set_feature_flag').map((f) => [f.type, f.mode]), [['STRING', 'NULLABLE']]);
  assert.match(read(`${systemPrefix()}quality/views/v_cars.sql`), /^ {2}c\.set_feature_flag,$/m);
  assert.deepEqual(PENDING_COLUMNS.filter((e) => e.columns.includes('set_feature_flag')).map((e) => [e.by, e.tables, e.views]), [['#1843', ['cars'], []]]);
  assert.deepEqual(missingOf('cars', new Map()).filter(([c]) => c === 'set_feature_flag'), [['set_feature_flag', 'STRING']]);
  assert.ok(addedOf('v_cars', new Map()).includes('set_feature_flag'), '--unchanged leaves it out until v_cars has it');
  assert.ok(!addedOf('v_cars', new Map([['set_feature_flag', new Set(['v_cars'])]])).includes('set_feature_flag'), 'compared once deployed');
});

test('#1843 a cars table without the column: the row goes again without it, said once', async () => {
  assert.deepEqual(LATE_CAR_COLUMNS, ['set_feature_flag', 'set_max_code_lines', 'set_size_lines', 'set_size_captured', 'set_bug_fix', 'set_locked_test', 'set_developer_executor']);
  const car = { pr: 9, set_feature_flag: 'launch-x', set_by_issue: 'feature_flag' };
  const events = [{ event_id: 'e1' }];
  const calls = [];
  const said = [];
  const behind = async (tables) => {
    calls.push(tables);
    return 'set_feature_flag' in tables.cars[0] ? { ok: false, error: 'cars: insert refused: no such field: set_feature_flag.' } : { ok: true, written: { cars: 1 } };
  };
  assert.equal((await recordCar(car, events, { recordImpl: behind, warn: (l) => said.push(l) })).ok, true);
  assert.deepEqual(calls.map((t) => [Object.keys(t.cars[0]), t.car_events]), [[['pr', 'set_feature_flag', 'set_by_issue'], events], [['pr', 'set_by_issue'], events]]);
  assert.deepEqual(said, ['cars has no set_feature_flag yet (bash rational-trains/quality/setup.sh --tables adds it): PR #9\'s row went without it']);

  calls.length = 0;
  said.length = 0;
  const down = async (tables) => (calls.push(tables), { ok: false, error: '503 backend error' });
  assert.equal((await recordCar(car, events, { recordImpl: down, warn: (l) => said.push(l) })).ok, false);
  assert.deepEqual([calls.length, said], [1, ['not written (503 backend error); nothing else is affected']]);

  calls.length = 0;
  const current = async (tables) => (calls.push(tables), { ok: true, written: { cars: 1 } });
  assert.equal((await recordCar(car, events, { recordImpl: current, warn: (l) => said.push(l) })).ok, true);
  assert.deepEqual(Object.keys(calls[0].cars[0]), ['pr', 'set_feature_flag', 'set_by_issue'], 'a table that has it: one write, the column kept');
});

test('#1843 the template and Train lanes name the line', () => {
  assert.match(read('.github/ISSUE_TEMPLATE/autopilot-train.md'), /`\*\*Feature flag:\*\* <name>`/);
  const lanes = read('docs/designs/train-lanes.md');
  assert.match(lanes, /^\| `\*\*Feature flag:\*\*` \|/m);
  assert.match(lanes, /feature flag none \(default\)/);
  assert.match(lanes, /`rational-trains\/changelog\.d\/<issue>\.md` for a `rational-trains` car/);
});
