import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { loadSettings, REPO_ROOT } from '../../lib/settings.mjs';
import { FACT_KEYS, IDENTITY_KEYS, loadFacts, OLD_PLACES, previewProject, production } from '../../lib/product.mjs';
import { OLD_INSTALL_FILTERS, runnerTag } from '../../ci/runner-tag.mjs';
import { listTools, readBaseline } from '../../ci/static/ratchet.mjs';
import { loadReleaseFiles, OLD_RELEASE_FILES } from '../../train/release-files.mjs';
import { analyticsSource, OLD_ANALYTICS_SOURCE } from '../../quality/tile-check.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

const ROOT = productRoot();
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const committed = (env = {}) => loadSettings({ env, root: null, localDir: null });
const on = () => loadFacts({ env: {}, settings: committed() });
const off = () => loadFacts({ env: { RT_PRODUCT_FACTS: 'off' }, settings: committed({ RT_PRODUCT_FACTS: 'off' }) });
const unset = () => null;
const skip = notHeld(OLD_RELEASE_FILES.versionManifest, OLD_RELEASE_FILES.notesClient);
test("the first product's file names every fact, each the old literal", { skip }, () => {
  const facts = on();
  const project = FACT_KEYS.filter((key) => committed().entry(key).levels.includes('project'));
  const later = new Set(['productionUrl', 'previewProject']);
  for (const key of project) if (!later.has(key)) assert.notEqual(facts.get(key), null, `${key} is in rational-trains.product.conf`);
  assert.deepEqual([production((k) => facts.get(k)), previewProject((k) => facts.get(k))], [production(unset), previewProject(unset)], "production and the Pages project, set or not, are today's");
  assert.deepEqual(loadReleaseFiles({ fact: (k) => facts.get(k) }), loadReleaseFiles({ fact: unset }));
  for (const [key, old] of Object.entries(OLD_RELEASE_FILES)) assert.equal(facts.get(key), old, key);
  assert.equal(analyticsSource((k) => facts.get(k)), analyticsSource(unset));
  assert.equal(facts.get('analyticsSource'), OLD_ANALYTICS_SOURCE);
  const withFacts = runnerTag({ root: ROOT, env: {}, settings: committed() });
  const withoutFacts = runnerTag({ root: ROOT, env: { RT_PRODUCT_FACTS: 'off' }, settings: committed({ RT_PRODUCT_FACTS: 'off' }) });
  assert.deepEqual(withFacts.filters, [...OLD_INSTALL_FILTERS], 'the first product names the old filters');
  assert.deepEqual([withFacts.tag, withFacts.dockerfile, withFacts.hashed], [withoutFacts.tag, withoutFacts.dockerfile, withoutFacts.hashed]);
  const app = JSON.parse(read(OLD_RELEASE_FILES.versionManifest));
  assert.deepEqual([facts.get('testCommand'), facts.get('testReport'), app.scripts.test], ['test', 'vitest-json', 'vitest run']);
  assert.ok(app.scripts.pretest, 'pnpm runs the pretest before it, as the old command did');
  assert.equal(facts.get('testLanes'), 'qa=test:qa');
  assert.match(JSON.parse(read('package.json')).scripts['test:qa'], /^node --test .*'tools\/qa\/test\/\*\.test\.mjs'$/);
  assert.ok(fs.readdirSync(path.join(ROOT, 'tools/qa/test')).some((f) => f.endsWith('.test.mjs')));
});

test('the calibration under .rational/, the old places under off', { skip }, () => {
  assert.equal(on().calibrationPlace('hotFiles'), '.rational/hot-files.json');
  assert.equal(on().calibrationPlace('staticBaselines'), '.rational/baseline');
  assert.deepEqual([off().calibrationPlace('hotFiles'), off().calibrationPlace('staticBaselines')], [OLD_PLACES.hotFiles, OLD_PLACES.staticBaselines]);
  for (const key of FACT_KEYS.filter((k) => !IDENTITY_KEYS.includes(k))) assert.equal(off().get(key), null, `${key} under off`);
  const [now, before] = ['.rational/baseline', OLD_PLACES.staticBaselines].map((d) => path.join(REPO_ROOT, d));
  assert.deepEqual(listTools(now), listTools(before), 'the same tools in both places');
  for (const tool of listTools(now)) for (const dir of [now, before]) assert.equal(readBaseline(dir, tool).tool, tool, `${dir}: ${tool}`);
  for (const file of ['.rational/hot-files.json', OLD_PLACES.hotFiles]) assert.ok(JSON.parse(read(file)).files.length > 0, file);
});
