// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { loadFacts } from '../../lib/product.mjs';
import { display, isTrainLine, next, parse, trainLine } from '../../train/versions.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const RT = systemRoot();
const ROOT = productRoot();

function closure(rel, seen = new Set()) {
  if (seen.has(rel)) return seen;
  seen.add(rel);
  const text = fs.readFileSync(path.join(RT, rel), 'utf8');
  for (const [, spec] of text.matchAll(/^import\s[^;]*?from\s+'(\.{1,2}\/[^']+)';/gm)) closure(path.posix.join(path.posix.dirname(rel), spec), seen);
  return seen;
}

/**
 * A scratch checkout with a copy of versions.mjs and its imports, and `product` as its product file (null: none).
 * @param {string | null} product
 */
function scratch(product) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'version-line-1924-')));
  fs.mkdirSync(path.join(dir, '.git'));
  for (const rel of [...closure('train/versions.mjs'), 'settings.defaults.conf']) {
    fs.mkdirSync(path.join(dir, 'rational-trains', path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(RT, rel), path.join(dir, 'rational-trains', rel));
  }
  if (product != null) fs.writeFileSync(path.join(dir, PRODUCT_FILE), product);
  return dir;
}

function cli(dir, args) {
  const r = spawnSync(process.execPath, [path.join(dir, 'rational-trains/train/versions.mjs'), 'next', ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir }, timeout: 30_000 });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

/** The loader over a fixture checkout's product file alone. @param {string} dir @param {Record<string, string>} [env] */
const fixture = (dir, env = {}) => loadSettings({ env, root: null, repoRoot: dir, localDir: null });

test('#1924 with 0.5 handed in, next --train and --manual print what they printed before', (t) => {
  const dir = scratch('RT_VERSION_LINE=0.5\n');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pinned = [
    ['0.5.36.1', ['--train'], '0.5.37.0'],
    ['0.5.36.1', ['--manual'], '0.5.36.2'],
    ['0.5.36.1', ['--train', '--phase', '6'], '0.6.0.0'],
    ['0.5.0.0', ['--train'], '0.5.1.0'],
    ['0.1.243', ['--train'], '0.5.0.0'],
    ['0.1.243.0', ['--train'], '0.5.0.0'],
    ['0.1.243', ['--manual'], '0.1.244.0'],
  ];
  const [a, b, c, d] = /** @type {number[]} */ (parse(fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8')));
  const now = `${a}.${b}.${c}.${d}`;
  pinned.push([now, ['--train'], `${a}.${b}.${c + 1}.0`], [now, ['--manual'], `${a}.${b}.${c}.${d + 1}`]);
  for (const [from, args, want] of pinned) {
    const r = cli(dir, [...args, '--from', from]);
    assert.deepEqual([r.status, r.out, r.err], [0, `${want}\n`, ''], `next ${args.join(' ')} --from ${from}`);
  }
});

test('#1924 no version line: one error naming the file and the key, no version', (t) => {
  for (const product of ['RT_APP_DIR=app\n', null]) {
    const dir = scratch(product);
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const args of [['--train'], ['--manual'], ['--train', '--phase', '1']]) {
      const r = cli(dir, [...args, '--from', '0.0.0']);
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.err}`);
      assert.equal(r.out, '', 'no version printed');
      const lines = r.err.trim().split('\n');
      assert.equal(lines.length, 1, r.err);
      assert.match(lines[0], /^!! versions: .*RT_VERSION_LINE.*rational-trains\.product\.conf has no RT_VERSION_LINE/);
    }
  }
  const none = () => null;
  assert.throws(() => trainLine(none), (e) => e instanceof ConfigError && e.variable === 'RT_VERSION_LINE' && e.message.includes(PRODUCT_FILE));
  const empty = scratch('RT_APP_DIR=app\n');
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  assert.throws(() => trainLine((k) => fixture(empty).get(k)), ConfigError);
});

test("#1924 another product's line: its own numbers, from its own file", (t) => {
  const dir = scratch('RT_VERSION_LINE=1.0\n');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const line = trainLine((k) => fixture(dir).get(k));
  assert.deepEqual(line, [1, 0]);
  assert.deepEqual(next('0.0.0', { kind: 'train', line }), [1, 0, 0, 0], 'no history: the line\'s first train');
  assert.deepEqual(next('1.0.0.0', { kind: 'train', line }), [1, 0, 1, 0]);
  assert.deepEqual(next('1.0.4.2', { kind: 'manual', line }), [1, 0, 4, 3]);
  assert.deepEqual(next('1.0.4.0', { kind: 'train', phase: 2, line }), [1, 2, 0, 0], 'a new phase keeps the major');
  assert.deepEqual(next('0.9.7', { kind: 'manual', line }), [0, 9, 8, 0], 'an older line takes NN+1');
  assert.equal(isTrainLine('0.9.7.0', line), false);
  assert.equal(display('0.9.7.0', line), '0.9.7');
  assert.equal(display('1.0.0.0', line), '1.0.0.0');
  for (const [file, want] of [['RT_VERSION_LINE=1.0\n', '1.0']]) {
    const cliDir = scratch(file);
    t.after(() => fs.rmSync(cliDir, { recursive: true, force: true }));
    assert.equal(cli(cliDir, ['--train', '--from', '0.0.0']).out, `${want}.0.0\n`);
  }
  assert.deepEqual(trainLine((k) => fixture(dir, { RT_VERSION_LINE: '2.3' }).get(k)), [2, 3]);
  for (const bad of ['01.0', '1', '1.0.0', 'v1.0', '1.x']) {
    const badDir = scratch(`RT_VERSION_LINE=${bad}\n`);
    t.after(() => fs.rmSync(badDir, { recursive: true, force: true }));
    assert.throws(() => fixture(badDir).get('versionLine'), (e) => e instanceof ConfigError && /RT_VERSION_LINE.*is not major\.phase/.test(e.message), bad);
  }
});

test('#1924 the facts switched off: the line is still the product\'s', (t) => {
  const dir = scratch('RT_VERSION_LINE=0.5\n');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const off = fixture(dir, { RT_PRODUCT_FACTS: 'off' });
  assert.equal(loadFacts({ env: { RT_PRODUCT_FACTS: 'off' }, settings: off }).on, false);
  assert.deepEqual(trainLine((k) => off.get(k)), [0, 5]);
  assert.ok(!off.entry('versionLine').productFact, 'not a fact: no old path');
});
