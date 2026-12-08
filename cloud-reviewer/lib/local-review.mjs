// @ts-check
// The pull-request path's own review steps on base..head of a local checkout: claude-pr.mjs and the benchmark's arm B. #789
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildDiff, listFiles, renamesOf } from './diff.mjs';
import { buildPrompt, reviewedSystemFolder, reviewFacts } from './prompt.mjs';
import { changedReads } from './check-quotes.mjs';
import { knownIssuesOf, leftOut, MAX_ROUNDS } from './ladder.mjs';
import { hideAgentInstructions, refuseLinksOut } from './pr-checkout.mjs';
import { ratesFile, readRates } from './deepseek.mjs';
import { methodologyVersion } from '../../lib/methodology.mjs';

export const GEMINI = 'gemini';

const REVIEW_JOB = fileURLToPath(new URL('../review.mjs', import.meta.url));
const execAsync = promisify(execFile);
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();

/** @param {string} base @param {string} head */
export const localLine = (base, head) => `Changes ${base}..${head}. See them with: git diff ${base} ${head} -- <path>`;

/**
 * The review's diff and prompt, as every reviewer path builds them.
 * @param {{ cwd: string, repo?: string, base: string, head: string, prLine: string, focus?: string, paths?: string[] | null, facts?: import('../../lib/prompts.mjs').Facts | null }} o
 */
export function promptFor({ cwd, repo = cwd, base, head, prLine, focus, paths = null, facts = reviewFacts(repo, base) }) {
  const { diff, included, omitted, skipped, binary } = buildDiff(cwd, base, head, paths);
  const prompt = buildPrompt({ prLine, focus, diff, omitted, skipped, binary, readOnlyTools: true, facts, rt: reviewedSystemFolder(cwd) });
  return { prompt, included, omitted, skipped, binary };
}

/** @param {string} cwd @param {string} head */
function readyCheckout(cwd, head) {
  if (git(cwd, 'status', '--porcelain', '--untracked-files=normal')) throw new Error('reviewLocal: the checkout has uncommitted changes, and the reviewer reads the working tree as head');
  const tree = (/** @type {string} */ ref) => git(cwd, 'rev-parse', '--verify', '--end-of-options', `${ref}^{tree}`);
  if (tree('HEAD') !== tree(head)) throw new Error(`reviewLocal: the checkout is not at ${head}`);
  const all = listFiles(cwd);
  refuseLinksOut(cwd, all);
  return hideAgentInstructions(cwd, all);
}

/**
 * One review of base..head: the diff, the prompt, the reviewer's read-only run and the quote gate.
 * @param {object} o
 * @param {string} o.cwd  a checkout at head, whose files the reviewer opens
 * @param {string} [o.repo]  where base's files are read
 * @param {string} o.base
 * @param {string} o.head
 * @param {string} [o.reviewer]  GEMINI, or a reviewer of claude-pr.mjs's PATHS
 * @param {number} [o.round]
 * @param {string} [o.prLine]
 * @param {string} [o.focus]
 * @param {string} [o.model]  the settings' when left out
 * @param {string} [o.effort]  the settings' when left out
 * @param {string[] | null} [o.allFiles]  the PR path's checkout, its agents' rules already removed; else the checkout is checked and they are hidden
 * @param {(text: string) => string} [o.clean]
 * @param {(prompt: string) => Promise<{ code: number | null, signal: string | null, error: string | null, stdout: string, stderr: string }>} [o.run]  a stand-in, or the PR path's run with its journal
 * @param {(name: string, text: string) => void} [o.keep]  prompt.txt, events.jsonl and answer.md, each as it is made
 * @param {object | null} [o.rates]  a stand-in for DeepSeek's or Kimi's rates file
 */
export async function reviewLocal({ cwd, repo = cwd, base, head, reviewer = 'sonnet', round = 1, prLine = localLine(base, head), focus, model, effort, allFiles = null, clean, run: runner, keep = () => {}, rates }) {
  const agentic = reviewer === GEMINI ? null : await import('../claude-pr.mjs');
  if (agentic && !Object.hasOwn(agentic.PATHS, reviewer)) throw new Error(`reviewLocal: the reviewer is ${[...Object.keys(agentic.PATHS), GEMINI].join(', ')}, not ${reviewer}`);
  const key = agentic ? agentic.PATHS[reviewer].key : GEMINI;
  if (!Number.isInteger(round) || round < 1 || round > MAX_ROUNDS || leftOut(key, round)) throw new Error(`reviewLocal: ${reviewer} does not review round ${round} (the ladder)`);
  const started = Date.now();
  if (!agentic) return { ...(await viaGemini({ cwd, base, head, prLine, focus, model, keep })), round, seconds: Math.round((Date.now() - started) / 1000) };
  const settled = runner ? null : agentic.settledRun(reviewer, { model, effort });
  clean ??= settled?.clean ?? agentic.cleanerOf(reviewer, null);
  const hidden = allFiles ? null : readyCheckout(cwd, head);
  const putBack = hidden ? putBackOnExit(hidden) : () => {};
  try {
    const method = methodologyVersion();
    const { prompt: built, included, omitted } = promptFor({ cwd, repo, base, head, prLine, focus });
    const prompt = Object.hasOwn(agentic.ENDPOINTS, reviewer) ? clean(built) : built;
    keep('prompt.txt', prompt);
    const run = await (runner ?? ((/** @type {string} */ p) => settled.run(p, cwd)))(prompt);
    keep('events.jsonl', clean(run.stdout));
    const ev = agentic.eventsOf(run, cwd);
    const answer = clean(ev.answer).trim();
    keep('answer.md', answer);
    const files = allFiles ?? hidden.kept;
    const { readable, read } = changedReads({ included, omitted }, files, ev.read);
    const baseFiles = git(repo, 'ls-tree', '-r', '-z', '--name-only', '--end-of-options', base).split('\0').filter(Boolean);
    const readBase = (/** @type {string} */ file) => {
      try {
        return execFileSync('git', ['show', `${base}:${file}`], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        return null;
      }
    };
    const price = Object.hasOwn(agentic.ENDPOINTS, reviewer) ? agentic.priceOutside(reviewer, ev, { rates: rates === undefined ? readRates(ratesFile(reviewer)) : rates, at: new Date(started).toISOString(), model: settled?.model ?? model ?? agentic.PATHS[reviewer].model }) : null;
    const result = agentic.gateRun({ run, ev, answer, readable, read, checkout: cwd, allFiles: files, baseFiles, readBase, renames: renamesOf(repo, base, head) });
    const names = namesOf(reviewer, settled?.model ?? model ?? null, agentic.servedBy);
    return {
      reviewer: key,
      round,
      model: names.model,
      alias: names.alias,
      effort: settled?.effort ?? effort ?? null,
      methodologyVersion: method,
      base,
      head,
      prompt,
      answer,
      gate: result.gate,
      kept: result.kept,
      dropped: result.dropped,
      stray: result.stray ?? [],
      readable: readable.length,
      changedRead: read.length,
      changedFiles: readable,
      unread: readable.filter((f) => !read.includes(f)),
      knownIssues: knownIssuesOf(answer, result.gate, { changedRead: read.length, readable: readable.length }),
      usage: ev.usage,
      costUsd: price ? price.costUsd : ev.costUsd,
      pricedAt: price?.pricedAt ?? null,
      costNote: price?.costNote ?? null,
      cliListCostUsd: ev.costUsd,
      seconds: Math.round((Date.now() - started) / 1000),
      run,
      ev,
    };
  } finally {
    putBack();
  }
}

/**
 * DeepSeek's review names the model that served it and the alias it was sent as, as claude-pr.mjs's result.json does (#1828).
 * @param {string} reviewer @param {string | null} sent @param {(alias: string) => string} servedBy
 * @returns {{ model: string | null, alias: string | null | undefined }}
 */
function namesOf(reviewer, sent, servedBy) {
  if (reviewer !== 'deepseek') return { model: sent, alias: undefined };
  return { model: sent && servedBy(sent), alias: sent };
}

const SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP']);

/** The hidden files back at the end, an exit or a signal, as the Gemini job does. @param {{ restore: () => string[] }} hidden @returns {() => void} */
function putBackOnExit(hidden) {
  const restore = () => {
    const lost = hidden.restore();
    if (lost.length) process.stderr.write(`reviewLocal: could not put back ${lost.join(', ')}: restore them from git\n`);
  };
  const onSignal = (/** @type {NodeJS.Signals} */ signal) => {
    restore();
    process.kill(process.pid, signal);
  };
  process.once('exit', restore);
  for (const signal of SIGNALS) process.once(signal, onSignal);
  return () => {
    process.off('exit', restore);
    for (const signal of SIGNALS) process.off(signal, onSignal);
    restore();
  };
}

/** The Gemini job's own run, review.mjs, on the checkout. @param {{ cwd: string, base: string, head: string, prLine: string, focus?: string, model?: string, keep: (name: string, text: string) => void }} o */
async function viaGemini({ cwd, base, head, prLine, focus, model, keep }) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'local-review-gemini-'));
  try {
    const args = ['--repo', cwd, '--base', base, '--head', head, '--pr-line', prLine, '--out', out, ...(focus ? ['--focus', focus] : []), ...(model ? ['--model', model] : [])];
    const { stdout } = await execAsync(process.execPath, [REVIEW_JOB, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const s = JSON.parse(stdout.trim().split('\n').at(-1));
    const kept = (/** @type {string} */ name) => (fs.existsSync(path.join(out, name)) ? fs.readFileSync(path.join(out, name), 'utf8') : null);
    const [prompt, answer] = [kept('prompt.txt'), kept('answer.md')];
    if (prompt != null) keep('prompt.txt', prompt);
    if (answer != null) keep('answer.md', answer);
    const unread = s.unreadChanged ?? [];
    return { reviewer: GEMINI, model: s.model ?? model ?? null, effort: null, methodologyVersion: s.methodologyVersion ?? null, base, head, prompt, answer, gate: s.gate, kept: s.kept ?? [], dropped: s.dropped ?? [], stray: s.stray ?? [], readable: (s.changedRead ?? 0) + unread.length, changedRead: s.changedRead ?? 0, usage: s.tokens ?? null, costUsd: s.costUsd ?? null, summary: s };
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}
