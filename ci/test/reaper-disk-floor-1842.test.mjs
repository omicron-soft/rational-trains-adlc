// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { bytesSaid, floorCheck, GB, inventory, sizeOf } from '../../train/disk.mjs';
import { reapStep } from '../../train/reap-step.mjs';
import { processCwds } from '../../lib/platform.mjs';
import { parseEnvLines, REGISTRY } from '../../lib/settings.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { cliEnv, lineOf, NOW, REAPER, sized, world } from './fixtures/reaper-world.mjs';

const GATE = path.join(systemRoot(), 'train/gate.sh');
const FIGURE = '\\d+(?:\\.\\d)? [kMG]B';
const summaryOf = (/** @type {{ stdout: string }} */ r) => r.stdout.trim().split('\n').at(-1) ?? '';
/** A dry run ends with its `removal:` line (#2110), so the reaper's summary is found by its start. */
const reaperSummary = (/** @type {{ stdout: string }} */ r) => r.stdout.split('\n').findLast((l) => l.startsWith('worktrees: ')) ?? '';

/** A world with one finished sandbox, a finished car, and what must stay: an open lane, an unmerged car, a busy car. @param {ReturnType<typeof world>} w */
function cast(w) {
  const done = w.sandbox('d15c0001');
  const car = w.car(51);
  const lane = w.sandbox('d15c0002', { agent: 1 });
  const lock = 'claude agent agent-d15c0003 (pid 4321 start 7)';
  const locked = w.sandbox('d15c0003');
  w.git(w.primary, 'worktree', 'lock', '--reason', lock, locked);
  const open = w.car(52);
  w.prs['feat/52-x'] = [{ number: 52, state: 'OPEN', closedAt: null }];
  const unmerged = w.car(53, { merge: false });
  const busy = w.car(54);
  const reader = { alive: (/** @type {number} */ pid) => pid === 4321, cwds: () => [{ pid: process.pid, cwd: os.tmpdir() }, { pid: 4242, cwd: busy }] };
  return { done, car, lane, locked, open, unmerged, busy, reader };
}

// protects: off by default: a floor of 0 never removes, whatever the free space; the tick passes --apply only for hours or a floor
test('[1842-00dddc] with RT_DISK_FLOOR_GB unset or 0 the reaper and its tick are as before, the figures added', () => {
  const w = world();
  try {
    const sandbox = w.sandbox('0ff00001');
    for (const floor of [undefined, 0]) {
      const run = w.reap({ onFloor: true, off: true, ...(floor == null ? {} : { floor }), reader: { free: () => 1e6 } });
      assert.equal(sized(run.summary), "worktrees: 1 removable, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout (off: a dry run at 24 h; worktrees N, 1 MB free)");
      assert.equal(lineOf(run, sandbox), `removable ${sandbox}: its transcript and its session's last written 30 h ago`);
      assert.ok(!run.lines.some((l) => l.startsWith('disk warning: ')), run.lines.join('\n'));
    }
    assert.ok(fs.existsSync(sandbox));
  } finally {
    w.done();
  }
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'reap-1842-'));
  try {
    const script = path.join(wt, systemPrefix(), 'train/worktree-reaper.mjs');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, '');
    const said = 'worktrees: 0 removable, 1 kept: 1 the primary checkout (off: a dry run at 24 h; worktrees 0 kB, 31 GB free)';
    const step = (/** @type {Record<string, string>} */ env, dry = false) => {
      /** @type {string[][]} */
      const calls = [];
      const line = reapStep({ worktree: wt, checkout: '/repo/primary', env }, (_cmd, args) => (calls.push(args.slice(1)), { status: 0, stdout: `${said}\n`, stderr: '', error: null }), { dry });
      return { line, calls };
    };
    assert.deepEqual(step({ RT_WORKTREE_REAP_HOURS: '0', RT_DISK_FLOOR_GB: '0' }), { line: said, calls: [['--checkout', '/repo/primary', '--no-inventory']] });
    assert.deepEqual(step({ RT_WORKTREE_REAP_HOURS: '0', RT_DISK_FLOOR_GB: '50' }).calls, [['--apply', '--checkout', '/repo/primary', '--no-inventory']]);
    assert.deepEqual(step({ RT_DISK_FLOOR_GB: '50' }, true).calls, [['--checkout', '/repo/primary', '--no-inventory']], 'a dry tick never applies');
    assert.match(String(step({ RT_DISK_FLOOR_GB: 'lots' }).line), /^worktree reaper not run \(.*\(RT_DISK_FLOOR_GB\) is not a whole number of gigabytes, 0 \(off\) to 9999: "lots"/);
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

// protects: the byte figure is du's: blocks, a hard link once, no link followed, a nested worktree left to its own count
test('[1842-0e5751] the summary names the worktrees\' bytes and the free space, and says what was not measured', () => {
  const w = world();
  try {
    const car = w.car(60);
    fs.mkdirSync(path.join(car, 'node_modules'));
    fs.writeFileSync(path.join(car, 'node_modules', 'big.bin'), Buffer.alloc(3_000_000, 1));
    const run = w.reap();
    assert.match(run.summary, /\(a dry run at 24 h; worktrees 3\.\d MB|\(a dry run at 24 h; worktrees [3-9] MB/);
    assert.match(run.summary, /, 31 GB free\)$/);
    assert.match(w.reap({ apply: true }).summary, /; worktrees \d+ kB, 31 GB free\)$/, 'a removed worktree is no longer counted');

    const unread = w.reap({ reader: { free: () => null } });
    assert.match(unread.summary, new RegExp(`; worktrees ${FIGURE}, free space unread\\)$`));

    let t = NOW;
    const late = w.reap({ budgetMs: 1000, reader: { clock: () => (t += 600) } });
    assert.match(late.summary, /; worktrees 0 kB, 1 not measured \(this run's time was spent\), 31 GB free\)$/);

    const top = path.join(w.top, 'sizes');
    fs.mkdirSync(path.join(top, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(top, 'a.bin'), Buffer.alloc(100_000, 1));
    fs.linkSync(path.join(top, 'a.bin'), path.join(top, 'a-link.bin'));
    fs.symlinkSync(car, path.join(top, 'to-car'));
    fs.writeFileSync(path.join(top, 'nested', 'n.bin'), Buffer.alloc(100_000, 1));
    const spent = () => false;
    const whole = Number(sizeOf(top, { spent })?.bytes);
    const outer = Number(sizeOf(top, { spent, skip: new Set([path.join(top, 'nested')]) })?.bytes);
    assert.ok(whole >= 200_000 && whole < 300_000, `one copy of a.bin and n.bin, the link to the car unfollowed: ${whole}`);
    assert.ok(whole - outer >= 100_000, `the nested folder left out: ${whole} - ${outer}`);
    assert.deepEqual([bytesSaid(0), bytesSaid(2_400_000), bytesSaid(9_240_000_000), bytesSaid(31_400_000_000)], ['0 kB', '2 MB', '9.2 GB', '31 GB']);
  } finally {
    w.done();
  }
});

// protects: the floor removes on the keep rules alone: a lane open, an unmerged or busy car and the dispatcher's stay
test('[1842-fe64fb] under the floor one run removes only what the rules judge finished, and keeps every worktree in use', () => {
  const w = world();
  try {
    const c = cast(w);
    const met = w.reap({ onFloor: true, off: true, floor: 50, reader: { ...c.reader, free: () => 60 * GB } });
    assert.equal(sized(met.summary).replace(/^worktrees: 2 removable, 7 kept: .* \(/, '('), '(off: a dry run at 24 h; worktrees N, 60 GB free)');
    assert.ok([c.done, c.car].every((d) => fs.existsSync(d)), 'a floor met removes nothing');

    let free = 10 * GB;
    const reader = { ...c.reader, free: () => free, git: (/** @type {string[]} */ args, /** @type {object} */ opts) => {
      if (args.includes('remove')) free += GB;
      return w.reader().git(args, opts);
    } };
    const run = w.reap({ onFloor: true, off: true, floor: 50, reader });
    assert.match(lineOf(run, c.done), /^REMOVED /);
    assert.match(lineOf(run, c.car), /^REMOVED /);
    assert.equal(lineOf(run, c.lane), `kept ${c.lane}: its transcript or its session's was written 1 h ago, under 24 h`);
    assert.match(lineOf(run, c.locked), /^kept \S+: locked \(claude agent agent-d15c0003 /);
    assert.equal(lineOf(run, c.open), `kept ${c.open}: PR #52 is open`);
    assert.match(lineOf(run, c.unmerged), /^kept \S+: 1 commit\(s\) of its HEAD are on no branch the remote advertises/);
    assert.equal(lineOf(run, c.busy), `kept ${c.busy}: process 4242 works inside it`);
    assert.equal(lineOf(run, w.dispatcher), `kept ${w.dispatcher}: the dispatcher's worktree`);
    assert.match(sized(run.summary), /^worktrees: 2 removed, 7 kept: .* \(under the 50 GB floor with 10 GB free: at 24 h; worktrees N, 12 GB free, under the 50 GB floor\)$/);
    assert.deepEqual([fs.existsSync(c.done), fs.existsSync(c.car)], [false, false]);
    assert.ok([c.lane, c.locked, c.open, c.unmerged, c.busy, w.dispatcher].every((d) => fs.existsSync(d)));
  } finally {
    w.done();
  }
});

// protects: an unreadable folder makes the figure a part, said, never a silent zero (rt#1880 C2)
test('[1842-0e5751] a folder the walk cannot list is counted as unread, in the summary and the inventory', { skip: process.getuid?.() === 0 && 'root lists every folder' }, () => {
  const w = world();
  const locked = path.join(w.dispatcher, 'node_modules', 'locked');
  try {
    fs.mkdirSync(locked, { recursive: true });
    fs.writeFileSync(path.join(locked, 'x.bin'), Buffer.alloc(100_000, 1));
    fs.chmodSync(locked, 0o000);
    assert.equal(sizeOf(locked, { spent: () => false })?.unread, 1);
    assert.match(w.reap().summary, new RegExp(`; worktrees ${FIGURE}, in part: 1 folder\\(s\\) or file\\(s\\) could not be read, 31 GB free\\)$`));
    assert.match(inventory([{ name: 'logs', paths: [locked] }], () => false)[0], /^elsewhere: \S+ \S+ logs \(.*\), in part: 1 folder\(s\) or file\(s\) could not be read, never deleted by the reaper$/);
    assert.deepEqual(sizeOf(path.join(w.top, 'no-such'), { spent: () => false }), { bytes: 0, unread: 0 }, 'a place that is not there is no loss');
  } finally {
    fs.chmodSync(locked, 0o755);
    w.done();
  }
});

// protects: hours above 24 under the floor still reap at 24 h; hours under 24 keep their own age (rt#1880 C1)
test('[1842-fe64fb] under the floor with the hours above 24, an --apply run reaps at 24 h', () => {
  const w = world();
  try {
    const car = w.car(80);
    const long = w.reap({ apply: true, onFloor: true, floor: 50, hours: 168, reader: { free: () => 10 * GB } });
    assert.match(lineOf(long, car), /^REMOVED /);
    assert.match(sized(long.summary), /\(under the 50 GB floor with 10 GB free: at 24 h; worktrees N, 10 GB free, under the 50 GB floor\)$/);
    const short = w.car(81, { closed: 20 });
    const twelve = w.reap({ apply: true, onFloor: true, floor: 50, hours: 12, reader: { free: () => 10 * GB } });
    assert.match(lineOf(twelve, short), /^REMOVED /);
    assert.match(twelve.summary, /\(at 12 h; /);
    const met = w.car(82);
    const roomy = w.reap({ apply: true, onFloor: true, floor: 50, hours: 168, reader: { free: () => 60 * GB } });
    assert.equal(lineOf(roomy, met), `kept ${met}: its last PR closed 48 h ago, under 168 h`);
  } finally {
    w.done();
  }
});

// protects: the CLI end to end: hours 0 and a floor over any disk's free space removes with --apply, and only then
test('[1842-fe64fb] the CLI under a floor no disk meets: --apply removes a finished sandbox at 24 h while the hours are 0', () => {
  const w = world();
  try {
    const sandbox = w.sandbox('c11f0001');
    const fresh = w.sandbox('c11f0002', { agent: 1 });
    const cli = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [REAPER, ...args, '--checkout', w.primary], { env: cliEnv(w, { RT_WORKTREE_REAP_HOURS: '0', RT_DISK_FLOOR_GB: '9999' }), encoding: 'utf8', timeout: 60_000 });
    const dry = cli('--no-inventory');
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(reaperSummary(dry), new RegExp(`^worktrees: 1 removable, 3 kept: .* \\(off: a dry run at 24 h; worktrees ${FIGURE}, ${FIGURE} free, under the 9999 GB floor\\)$`));
    assert.ok(fs.existsSync(sandbox), 'no --apply, no removal');
    const on = cli('--apply');
    assert.equal(on.status, 0, on.stderr);
    assert.match(summaryOf(on), new RegExp(`^worktrees: 1 removed, 3 kept: .* \\(under the 9999 GB floor with ${FIGURE} free: at 24 h; `));
    assert.deepEqual([fs.existsSync(sandbox), fs.existsSync(fresh)], [false, true]);
    assert.ok(!on.stdout.includes('elsewhere: '), 'the inventory is the dry run\'s alone');
  } finally {
    w.done();
  }
});

// protects: still under the floor after the run: one warning in the tick's line, and the gate's WAIT naming both figures
test('[1842-bac8c8] still under the floor, the tick warns and the gate refuses a car start with the floor and the free space', () => {
  const w = world();
  try {
    const run = w.reap({ onFloor: true, off: true, floor: 50, reader: { free: () => 10 * GB } });
    assert.equal(run.lines.at(-1), 'disk warning: 10 GB free after this run, under the 50 GB floor (RT_DISK_FLOOR_GB): the gate holds every car start until there is room');
  } finally {
    w.done();
  }
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'reap-1842-'));
  try {
    const script = path.join(wt, systemPrefix(), 'train/worktree-reaper.mjs');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, '');
    const out = 'disk warning: 10 GB free after this run, under the 50 GB floor (RT_DISK_FLOOR_GB): the gate holds every car start until there is room\nworktrees: 0 removed, 1 kept: 1 the primary checkout (under the 50 GB floor with 10 GB free: at 24 h; worktrees 0 kB, 10 GB free, under the 50 GB floor)\n';
    const line = reapStep({ worktree: wt, checkout: '/repo/primary', env: { RT_DISK_FLOOR_GB: '50' } }, () => ({ status: 0, stdout: out, stderr: '', error: null }), { dry: false });
    assert.equal(line, `${out.trim().split('\n')[1]}; ${out.split('\n')[0]}`);
  } finally {
    fs.rmSync(wt, { recursive: true, force: true });
  }
  assert.deepEqual(floorCheck(50, '/v', () => 9.5 * GB), { ok: false, said: "disk: 9.5 GB free on the worktrees' volume, under the floor of 50 GB (RT_DISK_FLOOR_GB): free room, then run the gate again" });
  assert.deepEqual(floorCheck(50, '/v', () => null), { ok: false, said: 'disk: the free space of /v could not be read, and RT_DISK_FLOOR_GB is 50 GB: run the gate again in 10 minutes' });
  assert.deepEqual(floorCheck(50, '/v', () => 80 * GB), { ok: true, said: 'disk: 80 GB free, over the floor of 50 GB' });
  assert.deepEqual(floorCheck(0, '/v', () => { throw new Error('read with the floor off'); }), { ok: true, said: null });

  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_') && !k.startsWith('DISPATCH_') && k !== 'RT_DISK_FLOOR_GB'));
  const gate = (/** @type {Record<string, string>} */ env) => spawnSync('bash', [GATE, '--train', '1784', '--car', '1842'], { env: { ...base, GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50', GATE_NO_BOARD: '1', GATE_LOADAVG: '0.10 0.10 0.10', ...env }, encoding: 'utf8', timeout: 60_000 });
  const held = gate({ RT_DISK_FLOOR_GB: '9999' });
  assert.equal(held.status, 2, held.stdout + held.stderr);
  assert.match(summaryOf(held), new RegExp(`^GATE: WAIT \\(disk: ${FIGURE} free on the worktrees' volume, under the floor of 9999 GB \\(RT_DISK_FLOOR_GB\\): free room, then run the gate again\\)$`));
  const refused = gate({ RT_DISK_FLOOR_GB: 'lots' });
  assert.equal(refused.status, 3, refused.stdout + refused.stderr);
  assert.match(refused.stdout, /\(RT_DISK_FLOOR_GB\) is not a whole number of gigabytes/);
  assert.equal(summaryOf(refused), 'GATE: STOP (settings: RT_DISK_FLOOR_GB could not be read, as said above: fix the value where it is set, then run the gate again)');
  const go = gate({ RT_DISK_FLOOR_GB: '0' });
  assert.equal(summaryOf(go), 'GATE: GO', go.stdout + go.stderr);
  assert.ok(!go.stdout.includes('disk: '), 'a floor of 0 reads nothing and says nothing');
});

// protects: the owner's decision stays theirs: the hours stay 0 and the floor ships off
test('[1842-6ce512] RT_WORKTREE_REAP_HOURS stays 0 and RT_DISK_FLOOR_GB ships 0, both in the system defaults', () => {
  const conf = parseEnvLines(fs.readFileSync(path.join(systemRoot(), 'settings.defaults.conf'), 'utf8'));
  const said = Object.fromEntries(conf.map((e) => [e.name, e.value]));
  assert.deepEqual([said.RT_WORKTREE_REAP_HOURS, said.RT_DISK_FLOOR_GB], ['0', '0']);
  const entry = REGISTRY.find((e) => e.variable === 'RT_DISK_FLOOR_GB');
  assert.ok(entry && entry.levels.includes('local') && entry.readers.includes('rational-trains/train/gate.sh'));
});

// protects: the other places are measured and listed by size, read only: every file is still there after the dry run
test('[1842-b1520b] the inventory lists logs, transcripts and journals by size and deletes none of them', () => {
  const w = world();
  try {
    const sandbox = w.sandbox('1a7e0001');
    const state = path.join(w.top, '.rational-trains');
    const files = {
      log: path.join(w.top, '.claude', 'logs', 'dispatcher.log'),
      transcript: path.join(w.claude, 'projects', '-x', 's1.jsonl'),
      journal: path.join(state, 'journal.db'),
      wal: path.join(state, 'journal.db-wal'),
    };
    const sizes = { log: 50_000, transcript: 900_000, journal: 2_000_000, wal: 300_000 };
    for (const [k, f] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, Buffer.alloc(sizes[/** @type {keyof typeof sizes} */ (k)], 1));
    }
    const lines = inventory([{ name: 'logs', paths: [path.dirname(files.log)] }, { name: 'transcripts', paths: [path.join(w.claude, 'projects')] }, { name: 'SQLite journals', paths: [files.journal, files.wal] }], () => false);
    assert.deepEqual(lines.map((l) => l.replace(/^elsewhere: \S+ \S+ /, '')), ['SQLite journals (' + `${files.journal}, ${files.wal}` + '), never deleted by the reaper', `transcripts (${path.join(w.claude, 'projects')}), never deleted by the reaper`, `logs (${path.dirname(files.log)}), never deleted by the reaper`]);
    assert.match(lines[0], /^elsewhere: 2(?:\.\d)? MB SQLite journals /);
    assert.match(inventory([{ name: 'logs', paths: [path.dirname(files.log)] }], () => true)[0], /^elsewhere: logs \(.*\) not measured: this run's time was spent$/);

    const dry = spawnSync(process.execPath, [REAPER, '--checkout', w.primary], { env: cliEnv(w, { RT_WORKTREE_REAP_HOURS: '0', DISPATCH_LOG: files.log, RT_DEPLOYMENT: '' }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(dry.status, 0, dry.stderr);
    const said = dry.stdout.split('\n').filter((l) => l.startsWith('elsewhere: '));
    for (const name of ["the conductors' folders", 'logs', 'transcripts', 'SQLite journals', "local runs' reports"]) assert.ok(said.some((l) => l.includes(` ${name} (`)), `${name}: ${said.join('\n')}`);
    assert.match(reaperSummary(dry), /^worktrees: 1 removable, /);
    assert.ok(Object.values(files).every((f) => fs.existsSync(f)) && fs.existsSync(sandbox), 'nothing deleted');
  } finally {
    w.done();
  }
});

// protects: a process that starts inside a worktree between the judging and the removal still keeps it under the floor
test('[1842-fe64fb] a live process keeps its worktree through a run under the floor', async () => {
  const w = world();
  const car = w.car(70, { closed: 48 });
  const child = spawn('sleep', ['30'], { cwd: car, stdio: 'ignore' });
  try {
    await new Promise((r) => child.once('spawn', r));
    const run = w.reap({ onFloor: true, off: true, floor: 50, reader: { cwds: () => processCwds(), free: () => GB } });
    assert.equal(lineOf(run, car), `kept ${car}: process ${child.pid} works inside it`);
    assert.ok(fs.existsSync(car));
  } finally {
    child.kill();
    w.done();
  }
});
