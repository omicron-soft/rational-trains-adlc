import { test } from 'node:test';
import assert from 'node:assert/strict';

import { carSide, layoutOf, SIDE_LABELS, sideOf } from '../../lib/boundary.mjs';
import { EXIT, sidesReport } from '../../train/touches.mjs';

const SYSTEM_FILES = ['lib/boundary.mjs', 'lib/product.mjs', 'train/touches.mjs', 'ci/copy-refresh.mjs', 'quality/journal.mjs', 'cloud-reviewer/claude-pr.mjs', 'cloud-reviewer/test/deepseek-train-987.test.mjs', 'docs/designs/rational-trains-settings.md'];
const REPOSITORY_FILES = ['package.json', 'package-lock.json', 'rational-trains.product.conf', 'docs/designs/updating.md', 'docs/README.md', 'changelog.d/README.md', 'README.md', 'VERSION', 'CHANGELOG.md'];
const ROOT_TREE = [...SYSTEM_FILES, ...REPOSITORY_FILES];
const PRODUCT = SIDE_LABELS.product;
const PRODUCT_TREE = [...SYSTEM_FILES.map((f) => (f.startsWith('docs/') ? f : `rational-trains/${f}`)), ...REPOSITORY_FILES, 'apps/web/src/x.js'];

const PLAN = [
  '| # | car | depends on | touches | developer effort | status |',
  '|---|---|---|---|---|---|',
  '| 1 | #304: update bridge | — | `package.json`, `package-lock.json`, `rational-trains.product.conf`, `ci/copy-refresh.mjs`, `docs/designs/updating.md` | high | ⏳ |',
  '| 2 | #186: reviewer lists | — | `changelog.d/186.md`, `cloud-reviewer/test/deepseek-train-987.test.mjs`, `docs/designs/rational-trains-settings.md`, `rational-trains.product.conf` | high | ⏳ |',
  '| 3 | #900: a page | — | `docs/designs/updating.md` | high | ⏳ |',
].join('\n');

test('the layouts the fixtures stand for', () => {
  assert.equal(layoutOf(ROOT_TREE), 'root');
  assert.equal(layoutOf(PRODUCT_TREE), 'nested');
});

// protects: the system's repository reads its own files as the system's, and the shared ones stay shared
test("at the root, the system's folders and the repository's package files are the system's", () => {
  const side = (t) => sideOf(t, ROOT_TREE).side;
  for (const t of ['train/touches.mjs', 'lib/', 'quality/journal.mjs', 'cloud-reviewer/claude-pr.mjs', 'train/a-file-a-car-will-make.mjs', 'package.json', 'package-lock.json', 'rational-trains.product.conf', 'docs/designs/rational-trains-settings.md']) assert.equal(side(t), 'system', t);
  for (const t of ['docs/designs/updating.md', 'docs/README.md', 'changelog.d/308.md', 'README.md', 'VERSION', 'CHANGELOG.md']) assert.equal(side(t), 'shared', t);
  assert.equal(side('apps/web/src/x.js'), 'product', "a product's folder the root does not hold is still the product's");
  assert.equal(side('a-new-top-level.mjs'), null);
  assert.match(sideOf('package.json', ROOT_TREE).why, /this repository is the system/);
});

test('at the root, #304 and #186 read clear with label rational-trains', () => {
  const r = sidesReport({ plan: PLAN, files: ROOT_TREE, labelsOf: () => ['rational-trains', 'P2'] });
  assert.equal(r.code, EXIT.clear, r.lines.join('\n'));
  assert.ok(r.lines.includes('sides: #304 system: package.json (system), package-lock.json (system), rational-trains.product.conf (system), ci/copy-refresh.mjs (system), docs/designs/updating.md (shared); label rational-trains'), r.lines.join('\n'));
  assert.ok(r.lines.some((l) => l.startsWith('sides: #186 system: ')), r.lines.join('\n'));
  assert.match(r.lines.at(-1), /^sides: clear: 3 cars/);
});

const ROOT_PLAN = [
  ...PLAN.split('\n'),
  '| 4 | #385: a scan rule | — | `osv-scanner.toml`, `.semgrep.yml` | high | ⏳ |',
  '| 5 | #386: a flow | — | `tools/qa/flows/x.mjs` | high | ⏳ |',
  '| 6 | #387: both | — | `train/touches.mjs`, `.prettierrc` | high | ⏳ |',
].join('\n');
const relabel = (car) => `!! #${car}: labelled ${PRODUCT}, and this repository is the system: label it rational-trains (the release queue takes no ${PRODUCT} car here)`;

// protects: the forming check refuses every car with the product's label at the root, as the release queue does
test("at the root, every product's label is held, whatever its touches decide", () => {
  const r = sidesReport({ plan: ROOT_PLAN, files: ROOT_TREE, labelsOf: () => [PRODUCT] });
  assert.equal(r.code, EXIT.held, r.lines.join('\n'));
  for (const car of [304, 186, 900, 385, 386, 387]) assert.ok(r.lines.includes(relabel(car)), `#${car}\n${r.lines.join('\n')}`);
  assert.ok(!r.lines.some((l) => l.includes(`labelled ${PRODUCT}, and its touches land on`)), r.lines.join('\n'));
  assert.match(r.lines.at(-1), /^sides: HOLD: #186, #304, #385, #386, #387, #900 are not/);
});

// protects: a root car on the product's side is told its touches are wrong, never to take the label the queue refuses
test("at the root, touches on the product's side are held, and never pointed at the product's label", () => {
  for (const labelsOf of [() => ['rational-trains'], () => [], () => [PRODUCT, 'rational-trains'], null]) {
    const r = sidesReport({ plan: ROOT_PLAN, files: ROOT_TREE, labelsOf });
    const text = r.lines.join('\n');
    assert.equal(r.code, EXIT.held, text);
    assert.ok(r.lines.includes("!! #385: `osv-scanner.toml` is on the product's side, and this repository is the system: it belongs in a product's repository, or it is written wrong"), text);
    assert.ok(r.lines.includes("!! #386: `tools/qa/flows/x.mjs` is on the product's side, and this repository is the system: it belongs in a product's repository, or it is written wrong"), text);
    assert.ok(r.lines.some((l) => l.startsWith("!! #387: `.prettierrc` is on the product's side")), text);
    assert.ok(!r.lines.some((l) => /#387: its touches land on both sides/.test(l)), text);
    assert.ok(!r.lines.some((l) => l.startsWith('!!') && new RegExp(`\\b${PRODUCT}\\b`).test(l)), text);
  }
  const one = sidesReport({ plan: PLAN, files: ROOT_TREE, labelsOf: () => [] });
  assert.ok(one.lines.includes('!! #900: no side label: it takes exactly one, rational-trains: this repository is the system'), one.lines.join('\n'));
  const two = sidesReport({ plan: ROOT_PLAN, files: ROOT_TREE, labelsOf: () => [PRODUCT, 'rational-trains'] });
  assert.ok(two.lines.includes('!! #385: both side labels: it takes exactly one, rational-trains: this repository is the system'), two.lines.join('\n'));
});

// protects: a product's repository keeps today's verdicts, #304 there still on both sides
test('in a product beside the system, the same plan gives today\'s verdicts', () => {
  const side = (t) => sideOf(t, PRODUCT_TREE).side;
  for (const t of ['package.json', 'rational-trains.product.conf']) assert.equal(side(t), 'product', t);
  assert.equal(side('ci/copy-refresh.mjs'), 'system');
  assert.equal(side('rational-trains/train/touches.mjs'), 'system');
  assert.equal(side('package-lock.json'), null);
  assert.equal(carSide(['package.json', 'ci/copy-refresh.mjs'], PRODUCT_TREE).side, 'both');
  const r = sidesReport({ plan: PLAN, files: PRODUCT_TREE, labelsOf: (car) => (car === 900 ? [PRODUCT] : ['rational-trains']) });
  assert.equal(r.code, EXIT.held);
  assert.ok(r.lines.some((l) => l.startsWith('!! #304: its touches land on both sides (system: ci/copy-refresh.mjs; product: package.json, rational-trains.product.conf)')), r.lines.join('\n'));
  assert.ok(r.lines.some((l) => l.startsWith('!! #186: its touches land on both sides')), r.lines.join('\n'));
  assert.ok(!r.lines.some((l) => l.startsWith('!! #900')), r.lines.join('\n'));
});
