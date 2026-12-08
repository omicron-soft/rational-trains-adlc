// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { countOf } from '../../train/watch/train-bar.mjs';
import { bandOf, linesOf, shortName } from '../../train/watch/trains-line.mjs';
import { cacheFile, check } from '../../train/watch/release-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NOW = new Date('2026-11-09T12:00:00Z');
const later = (/** @type {number} */ minutes) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

// protects: [1821-c1eb04] an exact fraction of the steps shows its whole percent, never one lower
test('[1821-c1eb04] countOf gives 14.5 of 25 steps as 58%, not 57%', () => {
  const dots = (/** @type {number} */ done, /** @type {number} */ half, /** @type {number} */ of) => [{ dots: `${'●'.repeat(done)}${'◐'.repeat(half)}${'○'.repeat(of - done - half)}` }];
  assert.equal(countOf(dots(14, 1, 25)).pct, 58);
  for (let of = 1; of <= 60; of++) for (let twice = 0; twice <= 2 * of; twice++) {
    const { pct } = countOf(dots(Math.floor(twice / 2), twice % 2, of));
    assert.equal(pct, Math.floor((100 * twice) / (2 * of)), `${twice / 2} of ${of}`);
  }
  assert.equal(countOf([]).pct, 0);
});

// protects: [1821-f554be] a word opening with an emoji gives the whole emoji as its initial
test('[1821-f554be] shortName takes whole code points, never a lone surrogate', () => {
  assert.equal(shortName('🚀 Rocket Shop'), '🚀RS');
  assert.equal(shortName('acme shop'), 'AS');
});

/** @param {string | null} until */
const windowLine = (until) => {
  const signal = { at: NOW.toISOString(), last_tick: NOW.toISOString(), train: 22, outcome: 'red', first: { kind: 'window', until } };
  const snap = { at: NOW.toISOString(), status: { trains: [{ train: 22, state: 'ready', kind: 'standard', cars: [] }], signal } };
  return linesOf([snap], NOW, 'auto')[0].line;
};

// protects: [1821-4aeb60] a reset on another day names its weekday or date, so it never reads as later today
test('[1821-4aeb60] clockOf adds the weekday or the date to a moment not today', () => {
  const hm = (/** @type {Date} */ d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const soon = new Date(later(1));
  assert.match(windowLine(soon.toISOString()), new RegExp(`⏳ window (at )?${hm(soon)}$`));
  const days = new Date(later(3 * 24 * 60));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][days.getDay()];
  assert.match(windowLine(days.toISOString()), new RegExp(`⏳ window (at )?${weekday} ${hm(days)}$`));
  const far = new Date(later(10 * 24 * 60));
  const date = `${far.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][far.getMonth()]}`;
  assert.match(windowLine(far.toISOString()), new RegExp(`⏳ window (at )?${date}$`));
});

/** @param {any[]} cars */
function tipOf(cars) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-6-'));
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_SYSTEM_NAME=Shop\n');
    const snap = { at: NOW.toISOString(), status: { deployment: { repo: 'acme/shop', system_name: 'Shop' }, trains: [{ train: 16, state: 'running', kind: 'standard', go: 'xxxxxx', cars }], waiting: [], dispatch: [] } };
    return bandOf(path.join(dir, 'src'), [{ key: 'shop', snap }], NOW)?.tip;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// protects: [1821-9da3b4] a car closed by hand is not counted as merged in the tooltip
test('[1821-9da3b4] the tooltip counts merged cars only', () => {
  const tip = tipOf([{ car: 1, state: 'merged' }, { car: 2, state: 'closed' }, { car: 3, state: 'working' }]);
  assert.match(String(tip), / · cars 1\/3 merged · /);
});

// protects: [1821-622c08] a review count not known yet reads unknown, never a measured zero
test('[1821-622c08] null review counts show as unknown in the tooltip', () => {
  const tip = tipOf([{ car: 1, state: 'merged', review: { verdicts: [{ real: 2, false: 1 }] } }, { car: 2, state: 'working', review: { verdicts: [{ real: null, false: null }] } }]);
  assert.match(String(tip), / · reviews \? real \/ \? false/);
  assert.match(String(tipOf([{ car: 1, state: 'merged', review: { verdicts: [{ real: 2, false: 0 }] } }])), / · reviews 2 real \/ 0 false/);
});

function releaseWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-6-release-'));
  fs.mkdirSync(path.join(dir, 'plugin/.claude-plugin'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, '.claude-plugin/marketplace.json'), path.join(dir, 'plugin/.claude-plugin/marketplace.json'));
  fs.writeFileSync(path.join(dir, 'plugin/.claude-plugin/plugin.json'), JSON.stringify({ name: 'rational-trains', version: '0.7.37' }));
  const reads = { a: 0, b: 0 };
  const adapter = (/** @type {'a' | 'b'} */ k) => ({ name: `https://example.test/${k}/rt.git`, repo: null, pinned: null, tags: async () => (reads[k]++, '0000\trefs/tags/v0.7.38\n'), changelog: async () => null });
  const home = path.join(dir, 'home');
  const run = (/** @type {'a' | 'b'} */ k, minutes = 0) => check({ pluginRoot: path.join(dir, 'plugin'), home, account: path.join(dir, 'account'), now: new Date(later(minutes)), adapter: adapter(k) });
  return { dir, home, reads, adapter, run };
}

// protects: [1821-67b4a1] two installs of different marketplace sources keep a cache each, so neither reads the network every minute
test('[1821-67b4a1] two sources on one machine read their tags once a day each', async () => {
  const w = releaseWorld();
  try {
    for (let minute = 0; minute < 5; minute++) {
      assert.equal((await w.run('a', minute)).latest, '0.7.38');
      assert.equal((await w.run('b', minute)).latest, '0.7.38');
    }
    assert.deepEqual(w.reads, { a: 1, b: 1 });
    assert.notEqual(cacheFile(w.home, w.adapter('a')), cacheFile(w.home, w.adapter('b')));
  } finally {
    fs.rmSync(w.dir, { recursive: true, force: true });
  }
});

// protects: [1821-ad47c3] a state folder made before the 0700 claim is tightened by the release check
test('[1821-ad47c3] an existing looser ~/.rational-trains is chmodded to 0700', async () => {
  const w = releaseWorld();
  try {
    const folder = path.dirname(cacheFile(w.home, w.adapter('a')));
    fs.mkdirSync(folder, { recursive: true, mode: 0o755 });
    fs.chmodSync(folder, 0o755);
    await w.run('a');
    assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  } finally {
    fs.rmSync(w.dir, { recursive: true, force: true });
  }
});
