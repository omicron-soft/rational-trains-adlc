// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { firstUnmet } from '../../train/snapshot.mjs';
import { EXIT, signal, trainOf } from '../../train/signal.mjs';
import { parseSignal } from '../../train/dispatch.mjs';
import { vnum } from '../../train/ops/core/base.mjs';
import { linesOf } from '../../train/watch/trains-line.mjs';

process.env.TZ = 'UTC';
const NOW = new Date('2026-11-26T20:06:00Z');
const AT = '2026-11-26T20:05:00.000Z';
const WINDOWS = { account: 'main', read_at: AT, five_hour: { left: 4, resets_at: '2026-11-26T22:10:00.000Z', none: false }, seven_day: { left: 60, resets_at: '2026-11-30T09:00:00.000Z', none: false } };

const vehicle = (/** @type {string} */ extra) =>
  trainOf({ number: 22, title: 'Autopilot 22', state: 'OPEN', body: ['**Short name:** T22', '**Version:** 0.1.4', '**State:** ready', extra, '', '## Before the start: the go', '', '- [x] **Box 1**'].join('\n'), projectItems: { nodes: [] }, subIssues: { nodes: [] } });

/** The gate's WAIT through the signal and the dispatcher's parse, as the builder reads it. @param {string} text @param {{ on?: string | null, extra?: string }} [o] */
function firstOf(text, { on = null, extra = '' } = {}) {
  const r = signal({ trains: [vehicle(extra)], blockers: [], comments: () => [], tails: () => [], issues: () => ({}), account: () => on, gate: () => ({ go: false, text }) });
  const f = firstUnmet(parseSignal(EXIT[r.outcome], r.line).reason, WINDOWS);
  return [f?.kind, f?.until];
}

const arrived = (/** @type {number} */ n, /** @type {string} */ version) => ({ train: n, state: 'arrived', kind: 'standard', version, go: 'x', arrived_at: AT, manual: { state: 'open', open: [{ step_id: `${n}:m1` }] }, progress: { current: 'arrived', stages: [] } });
const snap = (/** @type {any[]} */ trains, name = 'Shop') => ({ at: AT, status: { deployment: { system_name: name }, trains } });

// protects: [1765-C2] a four-part and a three-part version in one deployment: the newer train's manual tail
test('#1765 C2: versions pack as four parts, so 0.5.18.1 sorts under 0.5.19', () => {
  assert.ok(vnum('0.5.18.1') < vnum('0.5.19'));
  assert.ok(vnum('0.5.19') < vnum('0.5.19.1'));
  assert.equal(vnum('0.7.25–0.7.26'), vnum('0.7.26.0'));
  const [row] = linesOf([snap([arrived(19, '0.5.19'), arrived(18, '0.5.18.1')])], NOW).map((r) => r.line);
  assert.match(row, /^🚅 #19 /);
});

// protects: [1765-C3] a gate WAIT naming `account work` shows that account's reset, or none
test("#1765 C3: the gate's own `, account X` names the window's account", () => {
  assert.deepEqual(firstOf('WAIT (<10% of the 5-hour window left, account work)'), ['window', null], 'another account than the cache: no reset');
  assert.deepEqual(firstOf('WAIT (<10% of the 5-hour window left, account main)'), ['window', WINDOWS.five_hour.resets_at]);
  assert.deepEqual(firstOf('WAIT (<10% of the weekly window left, resets Mon, account main)'), ['window', WINDOWS.seven_day.resets_at]);
  assert.deepEqual(firstOf('WAIT (<10% of the 5-hour window left, account work)', { on: 'main' }), ['window', null], "the gate's account wins over the signal's");
});

// protects: [1765-C4] a load WAIT under `Weekly window: ignored` reads as load, never as a weekly-window wait
test("#1765 C4: the signal's weekly-ignored note is never the gate's window", () => {
  const extra = '**Weekly window:** ignored';
  assert.deepEqual(firstOf('WAIT (load 12 10 8 above 6, three quarters of 8 cores)', { extra }), ['gate', null]);
  assert.deepEqual(firstOf('WAIT (<10% of the 5-hour window left)', { extra }), ['window', WINDOWS.five_hour.resets_at]);
});

// protects: [1765-L3] a single line of a second deployment carries its name
test("#1765 L3: a lone line is named whenever more than one deployment's snapshot is read", () => {
  const lines = linesOf([snap([], 'Shop'), snap([arrived(19, '0.5.19')], 'Ratio')], NOW).map((r) => r.line);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^Ratio 🚅 #19 /);
  assert.doesNotMatch(linesOf([snap([arrived(19, '0.5.19')], 'Ratio')], NOW)[0].line, /Ratio/, 'one deployment: no name');
});
