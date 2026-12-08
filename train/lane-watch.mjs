#!/usr/bin/env node
// @ts-check
// node rational-trains/train/lane-watch.mjs --train N [--root PID] [--json]
// What runs under the conductor's session, per lane and car, and its flags (#1585). It kills nothing, and no command
// line leaves the process reader: a flag carries its pid, lane, car, age, kind and route alone.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { cacheDir, readJson } from '../lib/files.mjs';
import { platformOf, processCwds } from '../lib/platform.mjs';
import { pgrepPatterns, selfMatchingWait, waitLoop } from '../lib/self-matching.mjs';
import { utcMinute } from '../lib/time.mjs';
import { loadSettings, primaryCheckout, REPO_ROOT } from '../lib/settings.mjs';
import { ghText } from '../quality/gh.mjs';
import { issueOf, worktreePrefix } from '../quality/sessions.mjs';
import { flagText, laneWhere, lanesFile, readBeat, stateDir } from './beat-file.mjs';
import { psRows } from './conductor-pane.mjs';
import { laneGroups, registryOf } from './lane-stop.mjs';
import { commandPush, notify } from './notify.mjs';
import { ledgerFile } from './wait-for.mjs';

const EMPTY_WAIT_MIN = 10;
const SILENT_MIN = 30;
const MIN = 60_000;

export const KIND = Object.freeze({ self: 'self-matching wait', empty: 'wait on nothing', silent: 'silent lane', overdue: 'step past its ceiling', outside: 'outside wait past its timeout' });
const WHY = Object.freeze({
  [KIND.self]: 'its pgrep -f/pkill -f pattern matches its own shell, so it never ends',
  [KIND.empty]: `nothing under it, and what it names is gone or unchanged for ${EMPTY_WAIT_MIN} min`,
  [KIND.silent]: `no commit, push, PR comment, test run or log for ${SILENT_MIN} min, and no test, review or build running`,
  [KIND.overdue]: 'its group runs a minute past the deadline lane-run.mjs armed at its start: its supervisor is gone',
});
const ROUTE = Object.freeze({
  [KIND.self]: 'its session stops that task (TaskStop) and waits with `node rational-trains/train/wait-for.mjs --pid <p> --timeout 10m` or `node rational-trains/train/wait-for.mjs --line <text> --in <log> --timeout 10m`',
  [KIND.empty]: 'its session stops that task (TaskStop) and waits with `node rational-trains/train/wait-for.mjs --pid <p> --timeout 10m` or `node rational-trains/train/wait-for.mjs --line <text> --in <log> --timeout 10m`',
  [KIND.silent]: 'the conductor asks the lane what it waits on, by SendMessage where the lane is an Agent; a question, not a block',
  [KIND.overdue]: 'the conductor stops it: node train/lane-stop.mjs --car <car> --pid <pid> --reason ceiling',
  [KIND.outside]: 'the conductor names who should act and asks them, or blocks the car; a wait past its timeout is never begun again silently; once answered, `node rational-trains/train/wait-for.mjs <its target> --train <T> --answered` closes it',
});
// A driver lane (lane-exec.mjs, #1736) is a script, not an Agent: no SendMessage reaches it (#1825).
const DRIVER_SILENT = "the conductor reads the driver lane's turn files and logs (node_modules/.lane/ in the car's worktree); it is no Agent, so no SendMessage reaches it; a question, not a block";
/** A driver of the car, by its own arguments: it starts from the conductor's folder, so it is attributed to no car. @param {Node[]} nodes @param {number} car */
const driven = (nodes, car) =>
  nodes.some((n) => {
    const words = n.args.split(/[\s'"]+/);
    const rest = words.slice(words.findIndex((w) => /lane-exec\.mjs$/.test(w)) + 1 || words.length);
    return rest.some((w, i) => w === `--car=${car}` || (w === '--car' && rest[i + 1] === String(car)));
  });
const ACTIONABLE = new Set(/** @type {string[]} */ ([KIND.self, KIND.empty, KIND.overdue, KIND.outside]));

/** @typedef {{ pid: number, ppid: number, seconds: number, args: string, cwd: string | null }} Proc */
/** @typedef {Proc & { car: number | null, conductor: boolean, parent: Node | null }} Node */
/** @typedef {{ kind: string, pid: number | null, lane: string | null, car: number | null, minutes: number, why: string, route: string, wait?: string }} Flag */
/** @typedef {{ lane: string | null, car: number | null, processes: number, running: { what: string, minutes: number }[] }} LaneRow */
/** @typedef {{ at: number | null, unread: string[] }} Activity */
/** @typedef {{ mtime: (file: string) => number | null, prUpdated: (pr: number) => number | null, activity: (car: number) => Activity, logsAt: (car: number) => number | null }} Io */
/** @typedef {{ lane: string | null, car: number, pid: number, minutes: number, ceilingMinutes: number | null }} Step */
/** @typedef {{ at: string, root: number | null, processes: number, lanes: LaneRow[], steps: Step[], flags: Flag[], unknown: { lane: string | null, car: number, sources: string[] }[], error?: string }} Watch */

/** One process of a `/proc` folder, or none when it went or cannot be read. @param {string} dir @param {string} name @param {number} uptime @returns {Proc[]} */
function procOf(dir, name, uptime) {
  try {
    const stat = fs.readFileSync(path.join(dir, name, 'stat'), 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const args = fs.readFileSync(path.join(dir, name, 'cmdline'), 'utf8').split('\0').filter(Boolean).join(' ');
    let cwd = null;
    try {
      cwd = fs.readlinkSync(path.join(dir, name, 'cwd'));
    } catch {
      // Another user's process: its folder is not ours to read.
    }
    // starttime (field 22) is in clock ticks, 100 a second on Linux.
    return [{ pid: Number(name), ppid: Number(fields[1]), seconds: Math.max(0, Math.floor(uptime - Number(fields[19]) / 100)), args, cwd }];
  } catch {
    return [];
  }
}

/** Linux's processes. @param {string} [dir] @returns {Proc[]} */
export function readProc(dir = '/proc') {
  const uptime = Number(fs.readFileSync(path.join(dir, 'uptime'), 'utf8').split(' ')[0]);
  return fs
    .readdirSync(dir)
    .filter((n) => /^\d+$/.test(n))
    .flatMap((n) => procOf(dir, n, uptime));
}

/** macOS's, by `ps`, each folder by `lsof` where it can be read. @param {typeof spawnSync} [run] @param {() => { pid: number, cwd: string }[] | null} [cwds] @returns {Proc[]} */
export function readPs(run = spawnSync, cwds = () => processCwds()) {
  const r = run('ps', ['-A', '-o', 'pid=,ppid=,etime=,args='], { encoding: 'utf8', timeout: 30_000 });
  if (r.status !== 0) throw new Error(`ps exited ${r.status ?? r.signal}`);
  const folders = new Map((cwds() ?? []).map((c) => [c.pid, c.cwd]));
  return psRows(String(r.stdout)).map((p) => ({ ...p, cwd: folders.get(p.pid) ?? null }));
}

const CLAUDE = /^(?:\S*\/)?claude(?:\s|$)|@anthropic-ai\/claude-code\b|claude-code\/cli\.m?js\b/;

/** The nearest Claude Code process above `self`: the conductor's session, its lanes' shells under it. @param {Proc[]} procs @param {number} self */
export function conductorRoot(procs, self) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  let p = byPid.get(self);
  for (let hops = 0; p && hops < 64; hops++) {
    if (CLAUDE.test(p.args)) return p.pid;
    p = byPid.get(p.ppid);
  }
  return null;
}

const SANDBOX = /^(.*\/\.claude\/worktrees\/[^/]+)/;
const sandboxOf = (cwd) => SANDBOX.exec(cwd ?? '')?.[1] ?? null;

/** The car a process names by its folder or a path in its arguments. @param {Proc} p @param {string} prefix */
function ownCar(p, prefix) {
  const fromCwd = issueOf(p.cwd, prefix);
  if (fromCwd != null) return fromCwd;
  for (const token of p.args.split(/[\s'"=]+/)) {
    const car = issueOf(token, prefix);
    if (car != null) return car;
  }
  return null;
}

/** @param {Proc} p @param {Node | null} parent @param {string | null} rootCwd @param {{ prefix: string, sandboxes: Record<string, number> }} o @returns {Node} */
function nodeOf(p, parent, rootCwd, { prefix, sandboxes }) {
  const conductor = Boolean(parent?.conductor || (p.cwd && p.cwd === rootCwd));
  const own = conductor ? null : ownCar(p, prefix);
  const box = sandboxOf(p.cwd);
  if (own != null && box) sandboxes[box] = own;
  return { ...p, car: own ?? parent?.car ?? null, conductor, parent };
}

/** The processes under root, parents first, each with the car it works for. @param {Proc[]} procs @param {number} root @param {{ prefix: string, sandboxes: Record<string, number> }} o */
function treeOf(procs, root, o) {
  const children = new Map();
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
  const rootCwd = procs.find((p) => p.pid === root)?.cwd ?? null;
  /** @type {Node[]} */
  const nodes = [];
  const queue = (children.get(root) ?? []).map((p) => ({ p, parent: null }));
  const seen = new Set([root]);
  while (queue.length) {
    const { p, parent } = queue.shift();
    if (seen.has(p.pid)) continue;
    seen.add(p.pid);
    const node = nodeOf(p, parent, rootCwd, o);
    nodes.push(node);
    for (const c of children.get(p.pid) ?? []) queue.push({ p: c, parent: node });
  }
  // A sandbox's car is learned from any of its lane's processes, so it is given only once all are read.
  for (const n of nodes) n.car ??= n.parent ? n.parent.car : (o.sandboxes[sandboxOf(n.cwd)] ?? null);
  return nodes;
}

const WORK = [
  ['a test run', /ci\/(?:cloud-test|local-run|cloud-e2e|cloud-sweep)\.sh|node --test|\bvitest\b|car-evidence\.mjs|gcloud builds/],
  ['a review', /cloud-reviewer\/\S*-(?:pr|train)\.mjs|claude-pr\.mjs/],
  ['a build', /\b(?:npm|pnpm) (?:ci|install|run)\b|\btsc\b/],
];
/** A fixed word for what a process is, never its command. @param {Proc} p */
const whatOf = (p) => (waitLoop(p.args) ? 'a wait loop' : (WORK.find(([, re]) => /** @type {RegExp} */ (re).test(p.args))?.[0] ?? null));

/** @param {Node} n */
const inLoop = (n) => {
  for (let up = n.parent; up; up = up.parent) if (waitLoop(up.args)) return true;
  return false;
};

/** @param {Node[]} nodes @param {Node} n */
const under = (nodes, n) => nodes.filter((m) => m !== n && ancestorsOf(m).includes(n));
/** @param {Node} n @returns {Node[]} */
const ancestorsOf = (n) => (n.parent ? [n.parent, ...ancestorsOf(n.parent)] : []);

const PIDS = [/\bkill\s+-0\s+(\d+)/g, /\/proc\/(\d+)\b/g, /\bwait\s+(\d+)/g, /\bps\s+(?:-\w+\s+)*-p\s*(\d+)/g];
const PRS = [/--pr[ =](\d+)\b/g, /\bgh\s+pr\s+[a-z]+\s+(\d+)\b/g, /\/pulls\/(\d+)\b/g];
const FILE = /(?:^|[\s'"=<>])((?:~|\/)[\w.@%+/-]+)/g;
const NOT_A_WAIT = /^\/(?:dev|proc|bin|usr|sbin|etc|lib)\/|\/\.claude\/shell-snapshots\/|^\/tmp\/claude-[\w-]+-cwd$|\.(?:m?js|sh|py)$|\/node_modules\//;
const all = (text, res) => res.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]));

/** What a loop's command waits on: pids, patterns, files and PRs, read here and never kept. @param {string} args */
function namesOf(args) {
  const files = all(args, [FILE]).filter((f) => !NOT_A_WAIT.test(f));
  return { pids: all(args, PIDS).map(Number), patterns: pgrepPatterns(args), files: [...new Set(files)], prs: [...new Set(all(args, PRS).map(Number))] };
}

/** @param {Node} loop @param {{ nodes: Node[], procs: Proc[], io: Io, now: number }} ctx */
function waitsOnNothing(loop, { nodes, procs, io, now }) {
  if (under(nodes, loop).some((m) => !/^(?:\S*\/)?sleep\s/.test(m.args))) return false;
  const named = namesOf(loop.args);
  if (!named.pids.length && !named.patterns.length && !named.files.length && !named.prs.length) return false;
  const since = now - EMPTY_WAIT_MIN * MIN;
  const mine = new Set([loop.pid, ...ancestorsOf(loop).map((a) => a.pid), ...under(nodes, loop).map((m) => m.pid)]);
  const others = procs.filter((p) => !mine.has(p.pid));
  if (named.pids.some((pid) => procs.some((p) => p.pid === pid))) return false;
  if (named.patterns.some((re) => others.some((p) => re.test(p.args)))) return false;
  if (named.files.some((f) => (io.mtime(f) ?? 0) >= since)) return false;
  return !named.prs.some((pr) => (io.prUpdated(pr) ?? now) >= since);
}

/** @param {Node[]} nodes @param {number | null} car @param {Io} io @param {number} now */
const busy = (nodes, car, io, now) => car != null && (nodes.some((n) => n.car === car && !waitLoop(n.args) && !inLoop(n) && whatOf(n)) || (io.logsAt(car) ?? 0) >= now - EMPTY_WAIT_MIN * MIN);

/** @param {string} kind @param {{ pid?: number | null, lane: string | null, car: number | null, seconds: number }} o @returns {Flag} */
const flagOf = (kind, { pid = null, lane, car, seconds }) => ({ kind, pid, lane, car, minutes: Math.floor(seconds / 60), why: WHY[kind], route: ROUTE[kind] });

/** @param {Node} n @param {Record<number, string>} laneOf */
const laneFor = (n, laneOf) => (n.car != null ? (laneOf[n.car] ?? null) : n.conductor ? 'conductor' : null);

/** @typedef {{ nodes: Node[], procs: Proc[], io: Io, now: number, laneOf: Record<number, string> }} Ctx */

/** @param {Ctx} ctx @returns {Flag[]} */
function loopFlags({ nodes, procs, io, now, laneOf }) {
  const flags = [];
  for (const loop of nodes.filter((n) => waitLoop(n.args) && !inLoop(n))) {
    const where = { pid: loop.pid, lane: laneFor(loop, laneOf), car: loop.car, seconds: loop.seconds };
    if (selfMatchingWait(loop.args)) flags.push(flagOf(KIND.self, where));
    else if (loop.seconds >= EMPTY_WAIT_MIN * 60 && !busy(nodes, loop.car, io, now) && waitsOnNothing(loop, { nodes, procs, io, now })) flags.push(flagOf(KIND.empty, where));
  }
  return flags;
}

/** @param {{ car: number, lane?: string | null, status?: string, since?: string }[]} inProgress @param {Ctx} ctx */
function silences(inProgress, { nodes, io, now, laneOf }) {
  const flags = [];
  const unknown = [];
  for (const p of inProgress.filter((x) => x.status === 'In Progress')) {
    const car = Number(p.car);
    const lane = p.lane ?? laneOf[car] ?? null;
    if (busy(nodes, car, io, now)) continue;
    const a = io.activity(car);
    if (a.unread.length) unknown.push({ lane, car, sources: a.unread });
    const last = Math.max(a.at ?? 0, Date.parse(p.since ?? '') || 0);
    if (!a.unread.length && last && now - last >= SILENT_MIN * MIN) {
      const flag = flagOf(KIND.silent, { lane, car, seconds: (now - last) / 1000 });
      flags.push(driven(nodes, car) ? { ...flag, route: DRIVER_SILENT } : flag);
    }
  }
  return { flags, unknown };
}

/** @param {Node[]} nodes @param {Record<number, string>} laneOf @returns {LaneRow[]} */
function laneRows(nodes, laneOf) {
  const groups = new Map();
  for (const n of nodes) {
    const key = n.car ?? (n.conductor ? 'conductor' : 'unattributed');
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  return [...groups.values()].map((ns) => {
    const running = new Map();
    for (const n of ns.filter((m) => !inLoop(m))) {
      const what = whatOf(n);
      if (what) running.set(what, Math.max(running.get(what) ?? 0, Math.floor(n.seconds / 60)));
    }
    return { lane: laneFor(ns[0], laneOf), car: ns[0].car, processes: ns.length, running: [...running].map(([what, minutes]) => ({ what, minutes })) };
  });
}

/**
 * The watch over stood-in or read processes; only fixed words and numbers leave it. `sandboxes` (folder to car) learns.
 * `groups`: the steps lane-run.mjs registered, reported by their ceiling and flagged once past it (#1588).
 * @param {{ procs: Proc[], root: number | null, prefix: string, lanes?: Record<string, number>, inProgress?: { car: number, lane?: string | null, status?: string, since?: string }[], now?: Date, io: Io, sandboxes?: Record<string, number>, groups?: import('./lane-stop.mjs').LaneGroup[] }} o
 * @returns {Watch}
 */
export function watch({ procs, root, prefix, lanes = {}, inProgress = [], now = new Date(), io, sandboxes = {}, groups = [] }) {
  const laneOf = Object.fromEntries(Object.entries(lanes).map(([lane, car]) => [Number(car), lane]));
  const nodes = root == null ? [] : treeOf(procs, root, { prefix, sandboxes });
  const ctx = { nodes, procs, io, now: now.getTime(), laneOf };
  const quiet = silences(inProgress, ctx);
  const steps = groups.map((g) => ({ lane: laneOf[g.car] ?? null, car: g.car, pid: g.pid, minutes: g.minutes, ceilingMinutes: g.ceilingMinutes }));
  const overdue = groups.filter((g) => g.overdue).map((g) => flagOf(KIND.overdue, { pid: g.pid, lane: laneOf[g.car] ?? null, car: g.car, seconds: g.minutes * 60 }));
  return { at: now.toISOString(), root, processes: nodes.length, lanes: laneRows(nodes, laneOf), steps, flags: [...loopFlags(ctx), ...overdue, ...quiet.flags], unknown: quiet.unknown };
}

/** @param {string} dir */
function newest(dir) {
  try {
    return Math.max(0, ...fs.readdirSync(dir).map((f) => fs.statSync(path.join(dir, f)).mtimeMs)) || null;
  } catch {
    return null;
  }
}

/** @param {string} file */
function mtimeOf(file) {
  try {
    return fs.statSync(file.replace(/^~(?=\/)/, os.homedir())).mtimeMs;
  } catch {
    return null;
  }
}

/** The files `git status` names, by its `-z` form. @param {string} z */
const changedFiles = (z) => {
  const out = [];
  const entries = z.split('\0');
  for (let k = 0; k < entries.length; k++) {
    if (entries[k].length > 3) out.push(entries[k].slice(3));
    if (/^[RC]/.test(entries[k])) k++;
  }
  return out;
};

/** @param {string} wt @param {{ gh: typeof ghText, run: typeof spawnSync, tests: () => string }} o @returns {Activity} */
export function activityOf(wt, { gh, run, tests }) {
  if (!fs.existsSync(wt)) return { at: null, unread: ['its worktree'] };
  const git = (args) => run('git', ['-C', wt, ...args], { encoding: 'utf8', timeout: 30_000 });
  const [branch, commit, status] = [git(['rev-parse', '--abbrev-ref', 'HEAD']), git(['log', '-1', '--format=%ct']), git(['status', '--porcelain=v1', '-z'])];
  if ([branch, commit, status].some((r) => r.status !== 0)) return { at: null, unread: ['its git'] };
  const name = String(branch.stdout).trim();
  const times = [Number(String(commit.stdout).trim()) * 1000, ...changedFiles(String(status.stdout)).map((f) => mtimeOf(path.join(wt, f))), newest(path.join(wt, 'node_modules/.lane'))];
  const unread = [];
  try {
    times.push(Date.parse(gh(['pr', 'list', '--head', name, '--state', 'all', '--json', 'updatedAt', '--jq', '.[0].updatedAt // empty']).trim()));
  } catch {
    unread.push('its PR');
  }
  try {
    times.push(mtimeOf(path.join(tests(), `${name.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 100)}.json`)));
  } catch {
    unread.push('its test runs');
  }
  const read = times.filter((x) => Number.isFinite(x) && x > 0);
  return { at: read.length ? Math.max(...read) : null, unread };
}

/** This machine's readers. @param {{ prefix: string, primary: string, gh?: typeof ghText, run?: typeof spawnSync }} o @returns {Io} */
export function machineIo({ prefix, primary, gh = ghText, run = spawnSync }) {
  const worktreeOf = (car) => path.join(path.dirname(primary), `${prefix}${car}`);
  const prUpdated = (pr) => {
    try {
      return Date.parse(gh(['pr', 'view', String(pr), '--json', 'updatedAt', '--jq', '.updatedAt']).trim()) || null;
    } catch {
      return null;
    }
  };
  return { mtime: mtimeOf, prUpdated, logsAt: (car) => newest(path.join(worktreeOf(car), 'node_modules/.lane')), activity: (car) => activityOf(worktreeOf(car), { gh, run, tests: () => cacheDir('cloud-test') }) };
}

export const stateFile = (train, dir = stateDir()) => path.join(dir, `lane-watch-${Number(train)}.json`);

/**
 * The train's waits in wait-for's ledger that timed out at least once and began longer ago than the ceiling (#2106).
 * @param {number} train @param {{ open: Record<string, any>, now: number, ceilingMinutes: number }} o @returns {Flag[]}
 */
function outsideWaits(train, { open, now, ceilingMinutes }) {
  return Object.values(open && typeof open === 'object' ? open : {})
    .filter((w) => Number(w?.train) === train && Number(w.timeouts) >= 1 && now - Date.parse(w.since) >= ceilingMinutes * MIN)
    .map((w) => {
      const why = `waiting for ${w.what} since ${utcMinute(w.since)}, past its timeout ${Number(w.timeouts)} time${Number(w.timeouts) === 1 ? '' : 's'}`;
      return { kind: KIND.outside, pid: null, lane: 'conductor', car: null, minutes: Math.floor((now - Date.parse(w.since)) / MIN), why, route: ROUTE[KIND.outside], wait: String(w.id) };
    });
}

/** @param {number} train @param {string} dir @param {Date} now @returns {Flag[]} */
function outsideOf(train, dir, now) {
  try {
    return outsideWaits(train, { open: readJson(ledgerFile(dir), {})?.waits, now: now.getTime(), ceilingMinutes: Number(loadSettings().get('waitCeilingMinutes')) });
  } catch (error) {
    process.stderr.write(`lane watch: the wait ledger was not read (${String(error?.message ?? error).split('\n')[0]})\n`);
    return [];
  }
}

/**
 * The watch as the heartbeat runs it, over this machine's processes; never throws.
 * @param {number} train @param {{ lanes?: Record<string, number>, inProgress?: any[], now?: Date, dir?: string, root?: number | null, read?: () => Proc[], io?: Io, prefix?: string, groups?: () => import('./lane-stop.mjs').LaneGroup[] }} [o]
 * @returns {Watch}
 */
export function watchLanes(train, { lanes = {}, inProgress = [], now = new Date(), dir = stateDir(), root = null, read = () => (platformOf() === 'linux' ? readProc() : readPs()), io, prefix = null, groups = () => laneGroups({ registry: registryOf(dir), now: now.getTime() }) } = {}) {
  const outside = outsideOf(train, dir, now);
  try {
    const procs = read();
    prefix ??= worktreePrefix();
    const top = root ?? conductorRoot(procs, process.pid);
    const kept = readJson(stateFile(train, dir), {});
    const sandboxes = kept.sandboxes ?? {};
    const w = watch({ procs, root: top, prefix, lanes, inProgress, now, io: io ?? machineIo({ prefix, primary: primaryCheckout(REPO_ROOT) ?? REPO_ROOT }), sandboxes, groups: groups() });
    writeState(train, dir, { ...kept, sandboxes });
    return { ...w, flags: [...w.flags, ...outside], ...(top == null ? { error: 'no Claude Code process above this one: run it from the conductor session, or give --root <pid>' } : {}) };
  } catch (error) {
    return { at: now.toISOString(), root, processes: 0, lanes: [], steps: [], flags: outside, unknown: [], error: String(error?.message ?? error).split('\n')[0].slice(0, 200) };
  }
}

/** @param {number} train @param {string} dir @param {object} value */
function writeState(train, dir, value) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(stateFile(train, dir), JSON.stringify(value));
  } catch {
    // Unkept, a sandbox is learned again and a push may be said twice: noisy, never silent.
  }
}

const idOf = (f) => (f.wait ? `${f.kind}:${f.wait}` : `${f.kind}:${f.pid ?? ''}:${f.car ?? ''}`);

/** @param {string} text @param {number} train @param {number | null} car */
const blockPush = (text, train, car) => notify({ source: 'lane-watch', kind: 'stall', severity: 'action', train, car, text }, { push: commandPush(text, { urgent: true, noTopic: true }) });

/** @param {Flag} f @param {number} train */
const blockText = (f, train) =>
  f.kind === KIND.outside
    ? `⛔ BLOCK #${train} ${laneWhere(f)}: an ${f.kind}, ${f.why}. Answer it as a block: ${f.route}.`
    : `⛔ BLOCK #${train} ${laneWhere(f)}: a ${f.kind} (pid ${f.pid}, ${f.minutes} min) is unanswered since the last beat. Stop the car, re-route or block it: ${f.route}.`;

/**
 * An actionable flag the last beat saw too is pushed as a block, once per flag; an outside wait at the first beat, since it outlived its own timeout already (#2106); never throws.
 * @param {number} train @param {Flag[]} flags @param {Flag[]} before @param {{ dir?: string, push?: typeof blockPush }} [o] @returns {string[]} the ids pushed
 */
export function pushUnanswered(train, flags, before, { dir = stateDir(), push = blockPush } = {}) {
  try {
    const kept = readJson(stateFile(train, dir), {});
    const sent = Array.isArray(kept.pushed) ? kept.pushed : [];
    const seen = new Set((before ?? []).map(idOf));
    const due = flags.filter((f) => ACTIONABLE.has(f.kind) && (f.kind === KIND.outside || seen.has(idOf(f))) && !sent.includes(idOf(f)));
    const said = due.filter((f) => push(blockText(f, Number(train)), Number(train), f.car) !== false).map(idOf);
    if (said.length) writeState(train, dir, { ...kept, pushed: [...sent, ...said].slice(-200) });
    return said;
  } catch (error) {
    process.stderr.write(`lane watch: the block was not pushed (${String(error?.message ?? error).split('\n')[0]}); the beat goes on\n`);
    return [];
  }
}

/** The watch's lines for a person: each lane, then each flag. @param {Watch} w @returns {string[]} */
export function watchLines(w) {
  if (w.error && !w.processes) return [`not read (${w.error})`, ...w.flags.map((f) => `⛔ ${flagText(f)}`)];
  const lanes = w.lanes.map((l) => `${laneWhere(l)}: ${l.processes} processes${l.running.length ? `; ${l.running.map((r) => `${r.what} for ${r.minutes} min`).join(', ')}` : ''}`);
  const unknown = w.unknown.map((u) => `#${u.car}: its silence not judged (${u.sources.join(', ')} not read)`);
  const steps = (w.steps ?? []).map((s) => `${laneWhere(s)}: a step under lane-run.mjs (pid ${s.pid}) for ${s.minutes} min${s.ceilingMinutes == null ? '' : ` of its ${s.ceilingMinutes} min ceiling`}`);
  return [...lanes, ...steps, ...unknown, ...(w.flags.length ? w.flags.map((f) => `⛔ ${flagText(f)}`) : ['nothing flagged'])];
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, root: { type: 'string' }, json: { type: 'boolean', default: false } } });
  const train = Number(a.train);
  if (!Number.isInteger(train) || train <= 0 || (a.root !== undefined && !(Number(a.root) > 0))) {
    process.stderr.write('usage: lane-watch.mjs --train N [--root PID] [--json]\n');
    process.exit(2);
  }
  const beat = readBeat(train);
  const w = watchLanes(train, { lanes: readJson(lanesFile(train), {}), inProgress: beat?.inProgress ?? [], root: a.root ? Number(a.root) : null });
  if (a.json) console.log(JSON.stringify(w));
  else for (const line of watchLines(w)) console.log(`== lane watch #${train}: ${line}`);
  process.exitCode = w.error && !w.processes ? 1 : 0;
}
