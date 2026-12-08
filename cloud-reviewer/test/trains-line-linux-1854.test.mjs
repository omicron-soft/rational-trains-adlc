import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NOW = new Date('2026-11-29T12:00:00Z');
const AT = NOW.toISOString();
const train = (overrides = {}) => ({ train: 16, kind: 'standard', state: 'running', go: 'xxx', cars: [{ car: 1, state: 'merged' }, { car: 2, state: 'working' }], ...overrides });
const snapshot = (t, overrides = {}) => ({ at: AT, status: { deployment: { system_name: 'Shop' }, trains: [t], ...overrides } });
const signal = (outcome, first = null) => ({ train: 16, at: AT, last_tick: AT, outcome, first });

async function readOnPlatform(platform, snapshots = [], folder = null) {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...original, value: platform });
  try {
    const reader = await import(`../../train/watch/trains-line.mjs?platform1854=${platform}`);
    return {
      bars: Array.from({ length: 7 }, (_, cells) => reader.barOf(cells, 'mark')),
      normal: [reader.barOf(2), reader.barOf(2, 'blink'), reader.barOf(6)],
      rows: snapshots.map((snap) => reader.linesOf([snap], NOW)[0]),
      bands: folder ? snapshots.map((snap) => reader.bandOf(folder, [{ key: 'shop', snap }], NOW)) : [],
    };
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
}

function linuxBar(bar, cells) {
  assert.doesNotMatch(bar, /⏥/, 'Linux must replace the FLATNESS glyph that looks like an empty cell');
  assert.equal([...bar].length, 6, 'the fallback keeps six cells');
  assert.ok(bar.startsWith('▰'.repeat(Math.min(cells, 5))), 'completed cells keep their progress');
}

test('[1854-c5aaa9] Linux standing bars avoid the indistinguishable mark at every position', async () => {
  const { bars, normal } = await readOnPlatform('linux');
  bars.forEach((bar, cells) => linuxBar(bar, cells));
  assert.deepEqual(normal, ['▰▰▱▱▱▱', '▰▰▰▱▱▱', '▰▰▰▰▰▰']);
});

test('[1854-c5aaa9] Linux lines keep the reason for standing while using the legible bar', async (t) => {
  const cases = [
    ['go', snapshot(train({ state: 'draft', go: 'xx-', cars: [] })), 0, /👉 (?:waits for your go|your go)$/, true],
    ['gate failure', snapshot(train({ gate: { verdict: 'STOP', car: 2 } })), 2, /❌ (?:gate )?FAIL.*#2$/, true],
    ['gate wait', snapshot(train({ gate: { verdict: 'WAIT', car: 2 } })), 2, /⏳ (?:gate )?WAIT.*#2$/, false],
    ['refused car', snapshot(train(), { waiting: [{ train: 16, car: 2, kind: 'refused' }] }), 2, /❌.*#2/, true],
    ['red signal', snapshot(train({ state: 'ready', cars: [] }), { signal: signal('red', { kind: 'window' }) }), 0, /⏳ window$/, false],
    ['unread signal', snapshot(train({ state: 'ready', cars: [] })), 0, /❔ (?:signal unread|unread)$/, false],
    ['blocking manual tail', snapshot(train({ state: 'arrived', cars: [{ car: 1, state: 'merged' }], manual: { open: [{ what: 'manual step' }] } }), { dispatch: [{ train: 22, holds: [{ train: 16 }] }] }), 6, /🔨 1.*⛔ #22$/, false],
  ];
  for (const [name, snap, cells, phrase, holds] of cases) {
    await t.test(`[1854-c5aaa9] ${name}`, async () => {
      const { rows: [row] } = await readOnPlatform('linux', [snap]);
      assert.ok(row, 'a standing train remains visible');
      linuxBar(row.line.split(' ')[2], cells);
      assert.match(row.line, phrase);
      assert.equal(row.blink, null, 'a standing train does not blink');
      assert.equal(row.holds, holds);
    });
  }
});

for (const platform of ['darwin', 'win32']) {
  test(`[1854-ea6d36] ${platform} keeps the original standing mark`, async () => {
    const { bars, rows: [row] } = await readOnPlatform(platform, [snapshot(train({ state: 'draft', go: 'xx-', cars: [] }))]);
    assert.deepEqual([bars[0], bars[2], bars[6]], ['⏥▱▱▱▱▱', '▰▰⏥▱▱▱', '▰▰▰▰▰⏥']);
    assert.equal(row.line, '🚅 #16 ⏥▱▱▱▱▱ 👉 your go');
  });
}

test('[1854-c488d3] Linux keeps READY, BLOCKED and unread badges distinct with the fallback', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trains-line-linux-1854-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'rational-trains.product.conf'), 'RT_SYSTEM_NAME=Shop\n');
  const ready = train({ state: 'ready', cars: [] });
  const readings = [signal('green'), signal('red', { kind: 'window' }), null, signal('red', { kind: 'go' })];
  const { bands } = await readOnPlatform('linux', readings.map((reading) => snapshot(ready, { signal: reading })), dir);
  assert.deepEqual(bands.map((band) => band.badge), [
    { text: 'READY', color: 'success' },
    { text: 'READY · BLOCKED', color: 'warning' },
    { text: 'READY', color: 'inactive' },
    { text: 'WAITS FOR YOU', color: 'warning' },
  ]);
  assert.doesNotMatch(bands[1].tip, /⏥/);
});
