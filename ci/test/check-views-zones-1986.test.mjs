import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pinZone, wall } from '../../quality/check-views/fixture.mjs';
import { availabilitySql } from '../../quality/check-views/availability.mjs';

const RT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(RT, 'quality/check-views');
const ZONE = /'UTC'|Warsaw|\b(?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\/\w/;
const views = Object.fromEntries(fs.readdirSync(path.join(RT, 'quality/views')).filter((f) => f.endsWith('.sql')).map((f) => [f.slice(0, -4), fs.readFileSync(path.join(RT, 'quality/views', f), 'utf8')]));

// protects: a fixture's day moved by the deployment's zone, or a zone written into the views' self-check
test("[1986-b07b9a] quality/check-views/ names no zone, its times are the deployment's wall clock, and the fixtures pass in UTC and Asia/Tokyo", () => {
  assert.deepEqual(fs.readdirSync(DIR).filter((f) => ZONE.test(fs.readFileSync(path.join(DIR, f), 'utf8'))), []);
  assert.deepEqual(['UTC', 'Asia/Tokyo'].map((zone) => wall('2026-11-02T00:10', zone)), ['2026-11-02T00:10:00Z', '2026-11-01T15:10:00Z']);
  assert.equal(wall('2026-11-06T11:15:00.500', 'Asia/Tokyo'), '2026-11-06T02:15:00.500Z');
  assert.match(availabilitySql(pinZone(views, 'Asia/Tokyo'), 'v_availability'), /'Asia\/Tokyo'/);

  for (const zone of ['UTC', 'Asia/Tokyo']) {
    const env = { ...process.env, NODE_TEST_CONTEXT: undefined, RT_TIME_ZONE: zone };
    const run = spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'ci/test/sqlite-reviewers.test.mjs', 'ci/test/sqlite-railgun.test.mjs'], { cwd: RT, encoding: 'utf8', env });
    assert.equal(run.status, 0, `${zone}:\n${run.stdout.slice(-4000)}`);
    assert.match(run.stdout, /ℹ fail 0/);
  }
});
