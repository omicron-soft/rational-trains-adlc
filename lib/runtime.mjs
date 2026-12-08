// @ts-check
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const AT_LEAST = /^>=\s*(\d+(?:\.\d+){0,2})$/;
const SQLITE = 'lib/sqlite.mjs';
const PROBE_MS = 60_000;

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string }} Ran
 * @typedef {(cmd: string, args: string[]) => Ran} Run
 * @typedef {{ ok: boolean, line: string, reason: string | null, fix: string | null, warn?: boolean }} Verdict
 */

/** @type {Run} */
const spawn = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: PROBE_MS });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr || String(r.error ?? '') };
};

/** @param {string} version @returns {number[]} */
const numbers = (version) => [0, 1, 2].map((i) => Number.parseInt(version.split('.')[i] ?? '', 10) || 0);

/** @param {string} version @param {string} floor @returns {boolean} */
export function meets(version, floor) {
  const [have, want] = [numbers(version), numbers(floor)];
  const at = have.findIndex((n, i) => n !== want[i]);
  return at < 0 || have[at] > want[at];
}

/** The tree's engines.node floor, in the one form the system writes; null where it names none. @param {string} tree @returns {string | null} */
export function nodeFloor(tree) {
  const file = path.join(tree, 'package.json');
  if (!fs.existsSync(file)) return null;
  const range = JSON.parse(fs.readFileSync(file, 'utf8'))?.engines?.node;
  if (range == null) return null;
  const floor = AT_LEAST.exec(String(range).trim())?.[1];
  if (!floor) throw new Error(`engines.node is ${JSON.stringify(range)}, not >=N`);
  return floor;
}

/** The tree's check, then its word on this SQLite (a tree from before #664 has none). @param {string} file @returns {string} */
export const sqliteProbe = (file) =>
  `try { const m = await import(${JSON.stringify(pathToFileURL(file).href)}); const db = new (m.loadSqlite().DatabaseSync)(':memory:'); const v = String(db.prepare('SELECT sqlite_version() AS v').get().v); db.close(); console.log(JSON.stringify({ untested: m.untestedSqlite?.(v) ?? null })); } catch (e) { console.log(e?.message ?? e); process.exit(1); }`;

/** @param {string} stdout @returns {string | null} */
const untestedOf = (stdout) => {
  try {
    return JSON.parse(stdout.trim().split('\n').at(-1) ?? '')?.untested ?? null;
  } catch {
    return null;
  }
};

/**
 * This machine's Node against the tree's engines.node, then the tree's own SQLite check in a child of that Node.
 * @param {{ tree: string, node?: string, run?: Run }} o
 * @returns {Verdict}
 */
export function runtimeVerdict({ tree, node = process.versions.node, run = spawn }) {
  /** @type {string | null} */
  let floor = null;
  /** @param {string} reason @returns {Verdict} */
  const refused = (reason) => {
    const major = floor?.split('.')[0];
    const fix = major ? `install Node ${major} (nvm install ${major}; on macOS, brew install node@${major})` : 'install a newer Node LTS';
    return { ok: false, line: `runtime: refused, ${reason}`, reason, fix };
  };
  try {
    floor = nodeFloor(tree);
  } catch (error) {
    return refused(`its package.json gives no Node floor this check reads: ${String(/** @type {Error} */ (error)?.message ?? error)}`);
  }
  if (floor && !meets(node, floor)) return refused(`this release needs Node ≥ ${floor}; this machine runs ${node}`);
  const lib = path.join(tree, SQLITE);
  const probed = fs.existsSync(lib);
  /** @type {string | null} */
  let untested = null;
  if (probed) {
    const r = run(process.execPath, ['--input-type=module', '-e', sqliteProbe(lib)]);
    if (r.status !== 0) return refused(r.stdout.trim().split('\n').at(-1) || r.stderr.trim().split('\n')[0] || `its SQLite check ended with ${r.status ?? 'a signal'}`);
    untested = untestedOf(r.stdout);
  }
  const parts = [`Node ${node}${floor ? ` meets ≥ ${floor}` : ''}`, ...(probed ? [`node:sqlite passes ${SQLITE}'s check`] : []), ...(untested ? [untested] : [])];
  return { ok: true, line: `runtime: ${untested ? 'untested' : 'ok'} (${parts.join('; ')})`, reason: null, fix: null, ...(untested ? { warn: true } : {}) };
}
