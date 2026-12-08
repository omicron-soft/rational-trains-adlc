import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadSettings } from '../../lib/settings.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const root = productRoot();
const skip = systemPrefix() === '' ? false : 'only where the system is the repository';
const config = async () => (await import(pathToFileURL(path.join(root, 'knip.config.mjs')).href)).default;

// protects: a command started from outside knip's sight reads as an unused file, and a wrong baseline then holds nothing
test('every way the factory is started is an entry: the public paths, its own starters, a helper a test runs', { skip }, async () => {
  const entry = new Set((await config()).entry);
  const publicPaths = Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'ci/public-paths.json'), 'utf8')).paths);
  for (const rel of publicPaths.filter((p) => /\.m?[jt]s$/.test(p))) assert.ok(entry.has(rel), rel);
  const starters = {
    'ci/local-run.sh': ['lib/timeout.mjs', 'ci/link-modules.mjs'],
    'ci/cloud-test.sh': ['quality/record-event.mjs'],
    'hooks/hooks.json': ['hooks/trains-status.mjs'],
    'quality/telemetry/Dockerfile': ['quality/telemetry/receiver.mjs'],
    'cloud-reviewer/test/gate-lease-946.test.mjs': ['cloud-reviewer/test/bq-trap.mjs'],
  };
  for (const [from, files] of Object.entries(starters)) for (const rel of files) assert.ok(entry.has(rel), `${rel}, which ${from} starts`);
  assert.equal(entry.has('lib/line-kinds.mjs'), false, 'a source file a test only names is no entry');
  for (const glob of ['*.config.mjs', 'ci/**/*.test.{mjs,js,ts,mts}']) assert.ok(entry.has(glob), glob);
  assert.deepEqual([...entry].filter((e) => e.includes('*') && e.includes('fixtures')), [], 'a fixture is reached as a test reaches it, never by a glob that keeps what it imports alive');
});

// protects: the floor the adapter checks knip's count against is the same scope the config reads
test('the project is RT_STATIC_SOURCE in RT_STATIC_EXTENSIONS, and every exported kind is counted', { skip }, async () => {
  const s = loadSettings({ env: {}, root: null, localDir: null });
  const ext = s.get('staticExtensions').split(',').map((e) => e.slice(1)).join(',');
  const { project, include, includeEntryExports } = await config();
  assert.deepEqual(project, s.get('staticSource').split(' ').map((folder) => `${folder}/**/*.{${ext}}`));
  assert.deepEqual(include, ['files', 'exports', 'types', 'dependencies', 'unlisted', 'binaries']);
  assert.equal(includeEntryExports, true);
});
