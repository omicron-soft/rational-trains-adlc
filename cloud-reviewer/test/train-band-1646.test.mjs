// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { systemRoot } from '../../lib/system-root.mjs';
import { bandOf } from '../../train/watch/trains-line.mjs';

const NOW = new Date('2026-11-09T12:00:00Z');
const at = (minutesAgo) => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
const car = (n, state, real = 0) => ({ car: n, state, review: { verdicts: [{ real, false: 1 }] }, tests: state === 'merged' ? { verdict: 'PASSED' } : null });
const train = (o = {}) => ({ train: 16, state: 'running', kind: 'standard', version: '0.1.3', short_name: 'Analysers On', go: 'xxxxxx', cars: [car(1, 'merged', 2), car(2, 'merged'), car(3, 'working')], cost: { usd: 1.39 }, ...o });
const snap = (trains, o = {}) => ({ at: at(o.age ?? 1), status: { deployment: { repo: 'acme/shop', system_name: 'Shop' }, trains, waiting: o.waiting ?? [], dispatch: o.dispatch ?? [], signal: o.signal ?? null } });

function product(name = 'Shop') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'train-band-'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), `RT_SYSTEM_NAME=${name}\n`);
  return dir;
}
const bandIn = (dir, s) => bandOf(path.join(dir, 'src'), [{ key: '', snap: { ...snap([train()]), status: { deployment: { system_name: 'Factory' }, trains: [train()] } } }, { key: 'shop', snap: s }], NOW);
const seen = (b) => b && { badge: `${b.badge.text} ${b.badge.color}`, where: b.where, marks: b.marks.map((m) => m.glyph).join('') };

// protects: #1646 running, waits, blocked, fail and arrived read from the snapshot as the line reads it, the product's own deployment with its hub key
test('#1646 the band says the product\'s train in each state, from the line\'s own reader', () => {
  const dir = product();
  try {
    const running = bandIn(dir, snap([train()]));
    assert.deepEqual(seen(running), { badge: 'RUNNING success', where: '2/3', marks: '' });
    assert.deepEqual([running.deployment, running.checkout, running.title, running.version], ['shop', dir, '🚅 #16 Analysers On', '0.1.3']);
    assert.equal(running.tip, 'acme/shop · cars 2/3 merged · reviews 2 real / 3 false · tests 2/2 passed · cost $1.39');
    const waits = bandIn(dir, snap([train({ train: 22, state: 'draft', go: '---', cars: [] })]));
    assert.deepEqual(seen(waits), { badge: 'WAITS FOR YOU warning', where: 'waits for your go', marks: '👉' });
    assert.equal(waits.marks[0].tip, 'Waits for you: tick the go boxes on #22');
    const red = { outcome: 'red', train: 22, at: at(2), last_tick: at(2), first: { kind: 'window', until: null } };
    assert.deepEqual(seen(bandIn(dir, snap([train({ train: 22, state: 'ready', cars: [] })], { signal: red }))), { badge: 'READY · BLOCKED warning', where: 'window', marks: '⏳' });
    assert.deepEqual(seen(bandIn(dir, snap([train({ train: 22, state: 'ready', cars: [] })]))), { badge: 'READY inactive', where: 'signal unread', marks: '' }, 'an unread signal never reads green');
    const fail = bandIn(dir, snap([train({ gate: { verdict: 'STOP', car: 3 } })]));
    assert.deepEqual(seen(fail), { badge: 'GATE FAIL error', where: '2/3', marks: '👉' });
    assert.equal(fail.marks[0].tip, 'Waits for you: gate FAIL, car #3');
    const manual = { open: [{ what: 'run the migration' }, { what: 'send the note' }] };
    const arrived = bandIn(dir, snap([train({ state: 'arrived', manual })], { dispatch: [{ train: 22, holds: [{ train: 16 }] }] }));
    assert.deepEqual(seen(arrived), { badge: 'ARRIVED merged', where: '2 manual', marks: '🔨⛔' });
    assert.deepEqual(arrived.marks.map((m) => m.tip), ['Manual steps: 2 manual: run the migration; send the note', 'Holds a train: blocks #22']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: #1646 a stale reading never reads green; a folder outside any product, another product's, or one with no train draws no band
test('#1646 the band never reads green when stale, and is none outside the product or without a train', () => {
  const dir = product();
  const other = product('Other');
  try {
    assert.deepEqual(seen(bandIn(dir, snap([train()], { age: 90 }))), { badge: 'RUNNING inactive', where: '⚠ old reading · 2/3', marks: '' });
    assert.equal(bandIn(other, snap([train()])), null);
    assert.equal(bandOf(os.tmpdir(), [{ key: 'shop', snap: snap([train()]) }], NOW), null);
    assert.equal(bandIn(dir, snap([train({ state: 'closed', arrived_at: at(5) })])), null, 'the idle line is the status line\'s alone');
    const silent = { silent_after: at(30), last_tick: at(60) };
    assert.equal(seen(bandIn(dir, snap([train({ train: 22, state: 'draft', go: '---', cars: [] })], { signal: silent })))?.badge, 'WAITS FOR YOU warning', 'a silent dispatcher is the status line\'s, not the band\'s');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

// protects: #1646 S1 a partial cost is said as partial; S2 the Start button's hub serves the primary checkout, never the session's worktree
test('#1646 the tooltip names unpriced cars, and a worktree session starts the hub on its primary checkout', () => {
  const dir = product();
  try {
    assert.match(bandIn(dir, snap([train({ cost: { usd: 3, unpriced: [902, 903] } })])).tip, / · cost \$3\.00 \+ 2 cars unpriced$/);
    assert.match(bandIn(dir, snap([train({ cost: { usd: 3, unpriced: [902] } })])).tip, / · cost \$3\.00 \+ 1 car unpriced$/);
    const wt = path.join(dir, 'shop-wt');
    fs.mkdirSync(path.join(dir, '.git', 'worktrees', 'wt'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
    fs.mkdirSync(wt);
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(dir, '.git', 'worktrees', 'wt')}\n`);
    assert.equal(bandOf(wt, [{ key: 'shop', snap: snap([train()]) }], NOW)?.checkout, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: #1646 the hooks module's read: `--band <folder>` prints the view as JSON, null outside a product
test('#1646 trains-line.mjs --band prints the band from the machine\'s snapshots', () => {
  const dir = product();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'train-band-home-'));
  try {
    fs.mkdirSync(path.join(home, '.rational-trains'), { recursive: true });
    fs.writeFileSync(path.join(home, '.rational-trains', 'snapshot.json'), JSON.stringify({ ...snap([train()]), at: new Date().toISOString() }));
    const run = (folder) => spawnSync(process.execPath, [path.join(systemRoot(), 'train/watch/trains-line.mjs'), '--band', folder], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    const band = JSON.parse(run(dir).stdout);
    assert.deepEqual([band.deployment, band.badge.text, band.where], ['', 'RUNNING', '2/3']);
    assert.equal(run(home).stdout, 'null\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});
