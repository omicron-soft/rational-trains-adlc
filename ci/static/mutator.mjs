// mutator: the mutation score of the source files changed since the coverage build's base, report-only (#744); each
// file with every test that can notice it (#551), in a copy of the tree under ctx.tmp.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { coveringTests } from '../covering-tests.mjs';
import { measuredSources, stage } from './crapper.mjs';
import { parseEdn } from './edn.mjs';
import { SYSTEM_DIR } from './ratchet.mjs';
import { GROUPS, MAX_LIMIT_MS } from './run.mjs';
import { product, testTiers } from '../../lib/product.mjs';
import { loadSettings } from '../../lib/settings.mjs';

export const AFTER_TESTS = 'it mutates the changed files under the LCOV the coverage build leaves';
export const REPORT_ONLY = 'a mutation score is reported for two weeks before any gate, rt#690';
export const FROM_PATH = ['mutator'];
export const LIMIT_MS = MAX_LIMIT_MS;
export const RULE = 'mutant-survived';
/** The part of the limit kept to stop the tests and return the files that finished. */
export const RESERVE_MS = 20_000;
/** Inherited by every process a run starts, so one that left mutator's groups is still found and stopped. */
export const MARK = 'MUTATOR_RUN_MARK';
const SKIP = new Set(['.git', '.metrics', 'target']);
const OUTPUT_TAIL = 64 * 1024;

const quote = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const changedPaths = (context) => [...new Set(Array.isArray(context?.paths) ? context.paths : Object.keys(context?.files ?? {}))];

/** Real files, never links: mutator's overlay copies only the importers it finds as files. @param {string} from @param {string} to @returns {string[]} */
export function copyTree(from, to, rel = '') {
  fs.mkdirSync(path.join(to, rel), { recursive: true });
  return fs.readdirSync(path.join(from, rel), { withFileTypes: true }).flatMap((e) => {
    const next = rel ? `${rel}/${e.name}` : e.name;
    const [src, dst] = [path.join(from, next), path.join(to, next)];
    if (SKIP.has(e.name) || (e.isDirectory() && fs.existsSync(path.join(src, '.git')))) return [];
    if (e.name === 'node_modules' || e.isSymbolicLink()) {
      fs.symlinkSync(e.name === 'node_modules' ? src : fs.readlinkSync(src), dst);
      return [];
    }
    if (e.isDirectory()) return copyTree(from, to, next);
    if (!e.isFile()) return [];
    fs.copyFileSync(src, dst);
    return [next];
  });
}

/**
 * It records its session first: mutator starts each test command apart from its own group.
 * @param {{ suite: 'system' | 'app', scope: string, paths: string[] }} covering @param {{ prefix: string, appDir: string, sessions: string }} where
 */
export function testCommand(covering, { prefix, appDir, sessions }) {
  const record = `echo $$ >> ${quote(sessions)}; `;
  if (covering.suite === 'system') return `${record}exec node --test --test-concurrency=1 --import ./${prefix}lib/test-names.mjs ${covering.paths.map(quote).join(' ')}`;
  const related = covering.scope === 'full' ? ['run'] : ['related', ...covering.paths.map((p) => quote(path.posix.relative(appDir, p))), '--run'];
  return `${record}cd ${quote(appDir)} && exec ./node_modules/.bin/vitest ${related.join(' ')} --maxWorkers=1`;
}

/** A recorded session's group, and on Linux whatever carries the run's mark; resolves to the pids that outlived it. */
async function stopAll({ sessions, token }) {
  const kill = (pid) => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone already.
    }
  };
  const groups = fs.existsSync(sessions) ? fs.readFileSync(sessions, 'utf8').split('\n').map(Number).filter((n) => Number.isInteger(n) && n > 1) : [];
  for (const group of groups) kill(-group);
  fs.rmSync(sessions, { force: true });
  if (!fs.existsSync('/proc/self/environ')) return [];
  const marked = () =>
    fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid && readEnv(pid).includes(`${MARK}=${token}`));
  for (let round = 0; round < 50; round += 1) {
    const left = marked();
    if (!left.length) return [];
    left.forEach((pid) => kill(Number(pid)));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return marked();
}

function readEnv(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
  } catch {
    return [];
  }
}

function mutate({ dir, args, env, timeoutMs, stop, sessions }) {
  return new Promise((resolve, reject) => {
    const child = spawn('mutator', args, { cwd: dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (child.pid) fs.appendFileSync(sessions, `${child.pid}\n`);
    let output = '';
    let timedOut = false;
    const keep = (chunk) => {
      output = (output + chunk.toString('utf8')).slice(-OUTPUT_TAIL);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Gone already.
      }
    }, Math.max(0, timeoutMs));
    child.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
      clearTimeout(timer);
      reject(new Error(`mutator cannot be started (${error.code ?? error.message})`));
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      stop().then((left) => resolve({ code, signal, timedOut, output, left }), reject);
    });
  });
}

const count = (form, key, i) => {
  if (!Number.isInteger(form[key]) || form[key] < 0) throw new Error(`a mutator snapshot's form ${i} has no whole ${key}`);
  return form[key];
};

/** A finished file's own forms and survivors among every snapshot; throws on another shape. @param {string} dir @param {string} file */
export function readSnapshots(dir, file) {
  const base = path.join(dir, '.metrics/mutate');
  const source = fs.readFileSync(path.join(dir, file));
  const totals = { sites: 0, killed: 0, survived: 0, uncovered: 0 };
  const survivors = [];
  const snapshots = fs.existsSync(base) ? fs.readdirSync(base, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.edn')) : [];
  for (const name of snapshots.sort()) {
    const data = /** @type {any} */ (parseEdn(fs.readFileSync(path.join(base, name), 'utf8')));
    if (data === null || typeof data !== 'object' || !Array.isArray(data.forms) || data.outcomes === null || typeof data.outcomes !== 'object' || Array.isArray(data.outcomes)) {
      throw new Error(`the mutator snapshot ${name} is not {:outcomes {...} :forms [...]}`);
    }
    data.forms.forEach((form, i) => {
      if ((form?.file ?? data.source) !== file) return;
      for (const key of Object.keys(totals)) totals[key] += count(form, key, i);
    });
    for (const [key, status] of Object.entries(data.outcomes)) {
      const id = JSON.parse(key);
      if (!Array.isArray(id) || id[0] !== file || status !== 'survived') continue;
      const [, , form, start, , original, mutant] = id;
      if (!Number.isInteger(start) || start < 0 || start > source.length) throw new Error(`the mutator snapshot ${name} places a mutant outside ${file}`);
      const line = source.subarray(0, start).toString('utf8').split('\n').length;
      const change = mutant === '' ? `delete ${original}` : `${original} -> ${mutant}`;
      survivors.push({ line, description: `${change} in ${String(form).replace(/^defn-?\//, '')}` });
    }
  }
  return { totals, survivors };
}

const defaultWorkers = () => Math.max(1, Math.min(Number(loadSettings().get('vitestWorkers')) || 1, os.availableParallelism()));

/**
 * @param {{ root: string, tmp: string, lcov: string[] }} ctx
 * @param {{ systemDir?: string, appDir?: string, changedLines?: string, workers?: number, budgetMs?: number, tiers?: { always: string[], triggers: string[] } }} [options]
 */
export async function run(ctx, { systemDir = SYSTEM_DIR, appDir = product().appDir, changedLines, workers = defaultWorkers(), budgetMs = LIMIT_MS - RESERVE_MS - performance.now(), tiers = testTiers() } = {}) {
  const until = performance.now() + budgetMs;
  if (!ctx.lcov.length) throw new Error('no LCOV given: mutator runs only in a coverage build');
  const contextFile = changedLines ?? path.join(ctx.root, systemDir, 'ci/changed-lines.json');
  if (!fs.existsSync(contextFile)) return { notApplicable: `no changed lines on this run (${path.relative(ctx.root, contextFile)})` };
  const context = JSON.parse(fs.readFileSync(contextFile, 'utf8'));
  if (context.error || !context.base?.commit) return { notApplicable: `the changed lines are not known: ${context.error ?? 'they name no base'}` };
  const since = `${String(context.base.commit).slice(0, 8)} (${context.base.from ?? context.base.ref ?? 'its base'})`;
  const changed = new Set(changedPaths(context));
  const files = measuredSources(ctx.root, { systemDir, appDir }).filter((f) => changed.has(f));
  if (!files.length) return { notApplicable: `no source file changed since ${since}` };

  const dir = path.join(ctx.tmp, 'root');
  const tree = copyTree(ctx.root, dir);
  const { covered } = stage({ root: ctx.root, tmp: ctx.tmp, files, lcov: ctx.lcov, appDir });
  const own = systemDir === '.';
  const prefix = own ? '' : `${systemDir}/`;
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);
  const session = { sessions: path.join(ctx.tmp, GROUPS), token: randomUUID() };
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...process.env,
    [MARK]: session.token,
    // An npm tree only: a test run through a link stays in the overlay, and so do the scripts it starts (#744).
    ...(own ? { NODE_OPTIONS: [process.env.NODE_OPTIONS, '--preserve-symlinks', '--preserve-symlinks-main'].filter(Boolean).join(' '), RT_TEST_REAL_TOOLS: process.env.RT_TEST_REAL_TOOLS || 'pnpm' } : {}),
  };
  // Under a test runner's child (this adapter's own tests), a nested `node --test` would report to it and run nothing.
  delete env.NODE_TEST_CONTEXT;

  const totals = { files: 0, files_skipped: 0, sites: 0, killed: 0, survived: 0, uncovered: 0 };
  const findings = [];
  const said = [`${plural(files.length, 'source file')} changed since ${since}`];
  if (covered < files.length) said.push(`${files.length - covered} not in the LCOV, their sites uncovered`);
  const failed = [];
  const outlived = [];
  const suite = own ? 'system' : 'app';
  const choose = (file, triggers) => coveringTests({ file, suite, files: tree, read, appDir, prefix, always: tiers.always, triggers });
  for (const [i, file] of files.entries()) {
    let covering = choose(file, tiers.triggers);
    // No test reaches it: the whole suite, as any doubt is (#750), never node's own search for tests.
    if (!covering.paths.length && suite === 'system') covering = choose(file, [path.posix.basename(file)]);
    if (!covering.paths.length && suite === 'system') {
      totals.files_skipped += 1;
      said.push(`no lane test in the tree to run ${file} with`);
      continue;
    }
    const command = testCommand(covering, { prefix, appDir, sessions: session.sessions });
    const args = ['--root', dir, '--use-existing-coverage', '--max-workers', String(workers), '--test-command', command, file];
    const left = until - performance.now();
    const out = left > 0 ? await mutate({ dir, args, env, timeoutMs: left, stop: () => stopAll(session), sessions: session.sessions }) : { timedOut: true, code: null, output: '', left: [] };
    outlived.push(...out.left);
    if (out.timedOut) {
      totals.files_skipped += files.length - i;
      said.push(`the limit was reached at ${file}: it and ${plural(files.length - i - 1, 'file')} after it skipped`);
      break;
    }
    if (out.code === 2 && /Baseline failed/.test(out.output)) {
      totals.files_skipped += 1;
      failed.push(file);
      continue;
    }
    if (out.code !== 0 && out.code !== 3) throw new Error(`mutator exited ${out.code ?? out.signal} on ${file}: ${out.output.split('\n').find((l) => l.trim())?.trim() ?? 'it printed nothing'}`);
    const { totals: counts, survivors } = readSnapshots(dir, file);
    totals.files += 1;
    for (const [key, n] of Object.entries(counts)) totals[key] += n;
    for (const s of survivors) findings.push({ rule: RULE, severity: 'warning', file, line: s.line, description: s.description });
  }
  if (failed.length) said.push(`the tests failed before any mutant in ${failed.join(', ')}`);
  if (outlived.length) said.push(`${outlived.length} test process${outlived.length === 1 ? '' : 'es'} outlived the stop: ${outlived.join(', ')}`);
  const ran = totals.killed + totals.survived;
  const metrics = { ...totals, ...(ran ? { score_pct: Math.round((totals.killed * 1000) / ran) / 10 } : {}) };
  return { version: null, findings, metrics, reason: said.join('; ') };
}
