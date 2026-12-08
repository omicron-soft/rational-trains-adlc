#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/review.mjs --repo <checkout> --base <sha> --head <sha> [--pr-line "..."] [--focus "..."]
//        [--paths a,b | --paths-json '[...]'] [--out <dir>] [--model <REVIEW_MODEL: gemini-3.1-pro-preview>] [--timeout <s>] [--harness agentic|toolless] [--car <issue>]
// One review, diff to quote gate, on a laptop or in the Cloud Run Job; prints ONE JSON line (one Cloud Logging entry).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { spawnSync, execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { listFiles, renamesOf } from './lib/diff.mjs';
import { reviewFacts } from './lib/prompt.mjs';
import { localLine, promptFor } from './lib/local-review.mjs';
import { checkReport, NO_FINDINGS } from './lib/check-quotes.mjs';
import { parseStream, heapOutOfMemory } from './lib/stream.mjs';
import { costOf } from './lib/gemini-rates.mjs';
import { sideNotesOf } from './lib/ladder.mjs';
import { accessToken, nodeFetch, reviewToolless, HARNESS as TOOLLESS, TIMEOUT_SECONDS } from './lib/direct.mjs';
import { hideAgentInstructions, linksOutOfCheckout } from './lib/pr-checkout.mjs';
import { reviewerSetting, vertexProject } from './lib/reviewer-settings.mjs';
import { methodologyVersion } from '../lib/methodology.mjs';
import { ownProvenance } from '../lib/provenance.mjs';
import { rtVersion } from '../lib/version.mjs';
import { carIssueOf } from '../lib/car-issue.mjs';

const { values: a } = parseArgs({
  options: {
    repo: { type: 'string', default: process.cwd() },
    base: { type: 'string' },
    head: { type: 'string', default: 'HEAD' },
    'pr-line': { type: 'string' },
    focus: { type: 'string' },
    paths: { type: 'string' },
    // A file name may hold a comma.
    'paths-json': { type: 'string' },
    out: { type: 'string' },
    model: { type: 'string' },
    timeout: { type: 'string' },
    'allow-other-checkout': { type: 'boolean', default: false },
    harness: { type: 'string', default: 'agentic' },
    car: { type: 'string' },
  },
});
if (!a.base) {
  console.error('--base is required');
  process.exit(2);
}

const out = a.out ?? fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'review-'));
fs.mkdirSync(out, { recursive: true });
// A reused --out must not keep a previous run's verdict if this one crashes.
for (const f of ['result.json', 'answer.md', 'raw.jsonl', 'raw.attempt1.jsonl', 'stderr.txt', 'prompt.txt']) fs.rmSync(path.join(out, f), { force: true });
const started = Date.now();
const timeoutSeconds = Number(a.timeout) > 0 ? Number(a.timeout) : TIMEOUT_SECONDS;

// V8's native stack frames too: they pushed "heap out of memory" out of the tail.
const NOISE_LINE = /True color|Ripgrep is not available|DEP0190|trace-deprecation|^\s*\d+: 0x[0-9a-f]+\b|^-+ Native stack trace -+$|^\s*$/;
const stderrTail = (text) => (text ?? '').split('\n').filter((l) => !NOISE_LINE.test(l)).slice(-15).join('\n').slice(-2000);
// rt_version and the provenance are the image's own: the collector stamps the run's row with them, never with its own (#937, #939).
const finish = (verdict) => {
  const { node_version, settings_digest, settings } = ownProvenance({ withContext: true });
  const carIssue = carIssueOf({ car: Number(a.car) });
  const summary = { ...verdict, ...(carIssue == null ? {} : { carIssue }), rt_version: rtVersion(), node_version, settings_digest, ...(settings ? { settings } : {}) };
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(summary, null, 2));
  process.stdout.write(JSON.stringify(summary) + '\n');
};
const toolless = a.harness === TOOLLESS;
const refuse = (why) => {
  finish({ kind: 'gemini-review', harness: toolless ? TOOLLESS : 'agentic', gate: `FAIL (${why})`, fileReads: 0, kept: [], dropped: [], base: a.base, head: a.head, seconds: Math.round((Date.now() - started) / 1000) });
  process.exit(0);
};
if (!['agentic', TOOLLESS].includes(a.harness)) refuse(`--harness is agentic or ${TOOLLESS}, not ${String(a.harness).slice(0, 40)}`);
/** A setting's value, or the run refused with what is missing. @param {string} variable */
const settingOrRefuse = (variable) => {
  try {
    return reviewerSetting(variable);
  } catch (error) {
    return refuse(String(error?.message ?? error).slice(0, 300));
  }
};
const model = a.model ?? settingOrRefuse('REVIEW_MODEL');
const PROJECT = await vertexProject().catch((error) => refuse(String(error?.message ?? error).slice(0, 300)));
const git = (...args) => execFileSync('git', args, { cwd: a.repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

// Every check before Gemini starts. --version in a throwaway HOME: even it writes Gemini's project files.
let geminiVersion = null;
if (!toolless) {
  const versionHome = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-version-'));
  geminiVersion = spawnSync('gemini', ['--version'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: versionHome } }).stdout?.trim() ?? '';
  fs.rmSync(versionHome, { recursive: true, force: true });
  // The line whose tool allowlist was verified live: a prefix, never a pattern built from a setting.
  const line = settingOrRefuse('RT_GEMINI_CLI_LINE');
  if (!geminiVersion.startsWith(`${line}.`)) refuse(`Gemini CLI ${geminiVersion || 'not found'} is not the verified ${line}.x line; check the tool allowlist on it first`);
}
for (const [flag, ref] of [['--base', a.base], ['--head', a.head]]) {
  if (spawnSync('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], { cwd: a.repo }).status !== 0) refuse(`${flag} ${ref} is not a commit in the checkout`);
}
// The model reads the working tree: it must be exactly the commit under review, or main's files pass the PR's diff.
if (git('status', '--porcelain', '--untracked-files=normal').trim()) refuse('the checkout has uncommitted changes');
if (!a['allow-other-checkout']) {
  const tree = (ref) => git('rev-parse', '--verify', '--end-of-options', `${ref}^{tree}`).trim();
  if (tree('HEAD') !== tree(a.head)) refuse(`the checkout is not --head ${a.head}`);
}
// Workspace config would load hooks, MCP or context under --skip-trust: in the index and on disk (a tracked .gemini
// symlink), and a .env in any parent folder (GEMINI.md only up to the git root).
const allFiles = listFiles(a.repo);
const tracked = allFiles.filter((f) => /(^|\/)\.gemini($|\/)/.test(f) || /(^|\/)GEMINI\.md$/.test(f) || /(^|\/)\.geminiignore$/.test(f) || f === '.env');
const onDisk = ['.gemini', 'GEMINI.md', '.geminiignore', '.env'].filter((f) => { try { fs.lstatSync(path.join(a.repo, f)); return true; } catch { return false; } });
const above = [];
for (let dir = path.dirname(path.resolve(a.repo)); ; dir = path.dirname(dir)) {
  for (const f of ['.env', '.gemini/.env']) if (fs.existsSync(path.join(dir, f))) above.push(path.join(dir, f));
  if (dir === path.dirname(dir)) break;
}
const config = [...new Set([...tracked, ...onDisk, ...above])];
if (config.length && !toolless) refuse(`Gemini workspace config would load: ${config.slice(0, 5).join(', ')}`);
// Links out are refused before anything is hidden; what is hidden comes back at an exit or a signal (SIGKILL aside).
const linksOut = linksOutOfCheckout(a.repo, allFiles);
if (linksOut.length) refuse(`symbolic links out of the checkout (#1144): ${linksOut.slice(0, 5).join(', ')}`);
const hidden = hideAgentInstructions(a.repo, allFiles);
const putBack = () => {
  const failed = hidden.restore();
  if (failed.length) process.stderr.write(`review.mjs: could not put back ${failed.join(', ')}: restore them from git\n`);
};
process.on('exit', putBack);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => {
    putBack();
    process.kill(process.pid, signal);
  });
}
const reviewable = hidden.kept;

let paths = a.paths ? a.paths.split(',').map((p) => p.trim()).filter(Boolean) : null;
if (a['paths-json']) {
  try {
    paths = JSON.parse(a['paths-json']);
  } catch {
    refuse('--paths-json is not JSON');
  }
  if (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string' && p)) refuse('--paths-json is not an array of file names');
}
const prLineOf = () => a['pr-line'] ?? localLine(a.base, a.head);
if (toolless) {
  const summary = await reviewToolless({
    repo: a.repo,
    base: a.base,
    head: a.head,
    paths,
    prLine: prLineOf(),
    focus: a.focus,
    model,
    project: PROJECT ?? refuse('no project for Vertex: GOOGLE_CLOUD_PROJECT (the job has it from deploy.sh) or RT_GCP_PROJECT'),
    location: process.env.GOOGLE_CLOUD_LOCATION ?? 'global',
    out,
    timeoutMs: timeoutSeconds * 1000,
    getToken: () => accessToken(),
    fetchImpl: nodeFetch,
  }).catch((error) => refuse(`the toolless review stopped: ${String(error?.message ?? error).slice(0, 200)}`));
  finish(summary);
  process.exit(0);
}
const prLine = prLineOf();
let facts = null;
try {
  facts = reviewFacts(a.repo, a.base);
} catch (error) {
  refuse(`the product's facts for the prompt: ${String(error?.message ?? error).slice(0, 300)}`);
}
const method = methodologyVersion();
const { prompt, included, omitted, skipped, binary } = promptFor({ cwd: a.repo, base: a.base, head: a.head, paths, prLine, focus: a.focus, facts });
fs.writeFileSync(path.join(out, 'prompt.txt'), prompt);

// Read-only is enforced, not hoped for: headless `--approval-mode plan` alone can switch to YOLO (exit_plan_mode). A
// private HOME whose settings declare file reads only; they also stop the CLI globbing every `@x` of the prompt.
const geminiHome = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'gemini-home-'));
fs.mkdirSync(path.join(geminiHome, '.gemini'));
fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'gemini-settings.json'), path.join(geminiHome, '.gemini', 'settings.json'));

// Not the caller's tokens, nor its HOME.
const PASS_ENV = ['PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM', 'GOOGLE_APPLICATION_CREDENTIALS'];
const env = Object.fromEntries(PASS_ENV.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
// The private HOME hides gcloud's application-default login: point at it explicitly.
const adc = path.join(os.homedir(), '.config', 'gcloud', 'application_default_credentials.json');
if (!env.GOOGLE_APPLICATION_CREDENTIALS && fs.existsSync(adc)) env.GOOGLE_APPLICATION_CREDENTIALS = adc;
Object.assign(env, {
  HOME: geminiHome,
  GOOGLE_GENAI_USE_VERTEXAI: 'true',
  ...(PROJECT ? { GOOGLE_CLOUD_PROJECT: PROJECT } : {}),
  GOOGLE_CLOUD_LOCATION: process.env.GOOGLE_CLOUD_LOCATION ?? 'global',
  // Else gemini.js relaunches as a child that ignores SIGTERM, and the timeout stops only the wrapper.
  GEMINI_CLI_NO_RELAUNCH: 'true',
});
// The whole budget, preflight and retry included: a task Cloud Run kills at its own limit logs no result.
const deadline = started + timeoutSeconds * 1000;
const MIN_RETRY_MS = 60 * 1000;
// At least 1 ms each: Node reads a timeout of 0 as none and throws on a negative one.
const once = () =>
  spawnSync('gemini', ['-m', model, '--approval-mode', 'plan', '--skip-trust', '-o', 'stream-json', '-p', ''], {
    cwd: a.repo,
    env,
    input: prompt,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: Math.max(1, deadline - Date.now()),
    killSignal: 'SIGKILL',
  });
let run;
let first = null;
try {
  run = once();
  // One retry for an empty answer not stopped (the preview model's habit); never a timeout: double bill, same outcome.
  if (!run.error && !run.signal && !parseStream(run.stdout ?? '', a.repo).answer && deadline - Date.now() >= MIN_RETRY_MS) {
    first = run;
    run = once();
  }
} finally {
  // Its session transcripts hold repository code.
  fs.rmSync(geminiHome, { recursive: true, force: true });
}
const attempts = first ? 2 : 1;
if (first) fs.writeFileSync(path.join(out, 'raw.attempt1.jsonl'), first.stdout ?? '');
fs.writeFileSync(path.join(out, 'raw.jsonl'), run.stdout ?? '');
fs.writeFileSync(path.join(out, 'stderr.txt'), run.stderr ?? '');

const stream = parseStream(run.stdout ?? '', a.repo);
const { answer } = stream;
const tokens = { ...stream.tokens };
const firstStream = first ? parseStream(first.stdout ?? '', a.repo) : null;
if (firstStream) for (const [k, v] of Object.entries(firstStream.tokens)) tokens[k] += v;
// A forbidden tool counts whichever attempt used it: a tidy retry does not clean an empty first attempt.
const attempted = [...new Set([...(firstStream?.forbiddenTools ?? []), ...stream.forbiddenTools])];
const toolCalls = structuredClone(stream.toolCalls);
for (const [name, byStatus] of Object.entries(firstStream?.toolCalls ?? {})) {
  toolCalls[name] ??= {};
  for (const [st, n] of Object.entries(byStatus)) toolCalls[name][st] = (toolCalls[name][st] ?? 0) + n;
}
// Refused as unregistered, it never ran: a warning. Any other outcome may have run something, and fails.
const refusedTools = attempted.filter((name) => Object.keys(toolCalls[name] ?? {}).every((st) => st === 'error:tool_not_registered'));
const forbiddenTools = attempted.filter((name) => !refusedTools.includes(name));
fs.writeFileSync(path.join(out, 'answer.md'), answer);
const cost = costOf(tokens, model, Date.now());

// A run that opened none of the changed source files did not review this change, whatever it says.
const atHead = new Set(reviewable);
const readable = included.filter((f) => atHead.has(f));
const unreadChanged = readable.filter((f) => !stream.reads.has(f));
const baseFiles = git('ls-tree', '-r', '-z', '--name-only', '--end-of-options', a.base).split('\0').filter(Boolean);

let result;
const runFailed = Boolean(run.error || run.signal || run.status !== 0 || !stream.completed || !answer);
if (runFailed) {
  // Fail closed: a run that did not finish is no pass, a timeout after some output included.
  const oom = heapOutOfMemory(run.stderr);
  const oomWhy = oom ? `out of memory: Gemini CLI's Node heap ran out${oom.heapMb ? ` at ${oom.heapMb} MB` : ''}` : null;
  const why = [oomWhy, run.error ? /** @type {NodeJS.ErrnoException} */ (run.error).code : run.signal ? `killed by ${run.signal}` : run.status !== 0 ? `exit ${run.status}` : null, stream.completed ? null : 'no result event', answer ? null : 'empty answer'].filter(Boolean).join(', ');
  result = { gate: `FAIL (${why}${attempts > 1 ? `, after ${attempts} attempts` : ''})`, fileReads: stream.reads.size, kept: [], dropped: [] };
} else {
  const readBase = (file) => {
    try {
      return execFileSync('git', ['show', `${a.base}:${file}`], { cwd: a.repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return null;
    }
  };
  result = checkReport(answer, { root: a.repo, fileReads: stream.reads.size, allFiles: reviewable, baseFiles, forbiddenTools, readBase, renames: renamesOf(a.repo, a.base, a.head) });
  if (readable.length && unreadChanged.length === readable.length && !result.gate.startsWith('FAIL')) {
    result.gate = `FAIL (read none of the ${readable.length} changed file${readable.length > 1 ? 's' : ''})`;
  }
}
finish({
  kind: 'gemini-review',
  harness: 'agentic',
  model,
  geminiVersion,
  methodologyVersion: method,
  checkout: git('rev-parse', 'HEAD').trim(),
  base: a.base,
  head: a.head,
  prLine,
  gate: result.gate,
  fileReads: result.fileReads,
  attempts,
  toolCalls,
  refusedTools,
  changedRead: readable.length - unreadChanged.length,
  unreadChanged,
  kept: result.kept,
  dropped: result.dropped,
  stray: result.stray ?? [],
  noFindings: result.gate === 'PASS (no findings)' && NO_FINDINGS.test(answer),
  sideNotes: sideNotesOf(answer),
  // In the job only this line reaches the log: a failed run carries the CLI's stderr tail, both attempts'.
  stderrTail: runFailed ? (first ? `attempt 1:\n${stderrTail(first.stderr)}\nattempt 2:\n${stderrTail(run.stderr)}` : stderrTail(run.stderr)) : undefined,
  diffFiles: included.length,
  omittedFiles: omitted.length,
  binaryFiles: binary.length,
  skippedFiles: skipped.length,
  tokens,
  costUsd: cost.costUsd,
  ...(cost.tier && cost.tier !== 'flat' ? { priceTier: cost.tier } : {}),
  ...(cost.discount ? { costEffectiveUsd: cost.costEffectiveUsd, discount: cost.discount } : {}),
  seconds: Math.round((Date.now() - started) / 1000),
});
