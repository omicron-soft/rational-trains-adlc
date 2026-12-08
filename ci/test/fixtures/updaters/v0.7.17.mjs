// The settings migration step of the released 0.7.17 updater, from v0.7.17's train/update-trial.mjs (#1982), verbatim but for
// its runner, always this runCommand: the trial calls the target's own update-migrate.mjs with the range, so the target refuses
// a jump past it. Keep it as released.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SYSTEM_DIR = 'rational-trains';
export const MIGRATE = 'train/update-migrate.mjs';
const TIMEOUT_MS = 300_000;
export const STEPS = Object.freeze({ worktree: 'the trial worktree', refresh: 'laying the release (step 3)', migrate: 'the settings migration (step 3)', settings: 'the settings check (step 4)', smoke: 'the smoke (step 5)' });

/** @param {string} cmd @param {string[]} args @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [o] */
export const runCommand = (cmd, args, { cwd, env } = {}) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env, GIT_DIR: undefined, GIT_WORK_TREE: undefined } });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr || String(r.error ?? '') };
};

/** @param {string} text */
const firstLine = (text) => text.trim().split('\n')[0];

export function migrateStep(root, from, to, env = {}) {
  const run = runCommand;
  const tool = path.join(root, SYSTEM_DIR, MIGRATE);
  if (!fs.existsSync(tool)) return { ok: true, files: [], localDir: null, lines: [] };
  const r = run(process.execPath, [tool, '--settings', '--root', root, '--from', from, '--to', to], { cwd: root, env: { ...env, RT_PRODUCT_ROOT: root } });
  /** @type {any} */
  let out = null;
  try {
    out = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '');
  } catch {
    out = null;
  }
  if (r.status === 0 && out?.ok === true) return { ok: true, files: out.files, localDir: out.localDir ?? null, lines: out.steps.map((/** @type {string} */ l) => `the settings migration: ${l}`) };
  return { ok: false, files: [], localDir: null, lines: [`the settings migration: ${out?.why ?? `exit ${r.status}: ${firstLine(r.stderr || r.stdout)}`}`] };
}
