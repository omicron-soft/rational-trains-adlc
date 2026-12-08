#!/usr/bin/env node
// @ts-check
//   node move/publish-review.mjs --tag <v<x.y.z> | rt-v<x.y.z>> [--at <rev>] [--dry-run] [--part <n>] [--repo <checkout>] [--exclude <file>] [--out <dir>] [--model <m>] [--timeout <seconds>]
// The exported tree's user-facing text (#1989), from publish.mjs's dry run, read by Codex in briefs of at most
// BRIEF_BYTES, each in the exported tree written to --out, read-only, journalled by codex-run.mjs. --at reads a commit
// as the tag, tagged in a scratch repository alone. --dry-run lists what each brief would send and sends nothing.
// Exit 0 every brief listed or answered; 1 a brief failed; 2 usage.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { codexRun } from '../cloud-reviewer/codex-run.mjs';
import { CODEX_MODEL, rateWarning, readRates, requireCodexLogin } from '../cloud-reviewer/codex-train.mjs';
import { prompt } from '../lib/prompts.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { productRoot, systemRoot } from '../lib/system-root.mjs';
import { parseTaboo } from '../lib/taboo.mjs';
import { blobs, dryRun, EXCLUDE_FILE, parseBinary, parseExclude, PATTERNS_FILE, scratchRepo, writeTree } from './publish.mjs';

const USER_FACING = Object.freeze([
  /^(?:README|ROADMAP|NOTICE|LICENSE|CHANGELOG|AGENTS)(?:\.md|\.txt)?$/,
  /^(?:docs|instructions|changelog\.d|\.github\/ISSUE_TEMPLATE|train\/setup\/templates)\/.+\.md$/,
  /^(?:prompts|market\/prompts)\//,
  /^\.github\/SECURITY\.md$/,
  /^skills\/[^/]+\/SKILL\.md$/,
  /^\.claude-plugin\/(?:plugin|marketplace)\.json$/,
]);
export const BRIEF_BYTES = 350_000;
const DRY_TREE = '(the exported tree, written at the run)';
const n = (/** @type {number} */ x) => x.toLocaleString('en-US');
/** Exit 2. @param {string} message */
const usage = (message) => Object.assign(new Error(message), { usage: true });

/** The fence's list, or none where the export left it out (a public checkout). @param {string} file @returns {Taboo} */
export const fenceOf = (file) => (fs.existsSync(file) ? parseTaboo(fs.readFileSync(file, 'utf8'), PATTERNS_FILE) : { patterns: [], exceptions: [] });

/** @typedef {{ path: string, from: string, text: string }} Sent */
/** @typedef {import('../lib/taboo.mjs').Taboo} Taboo */

/** The tag's own repository, or a scratch one where `at` is tagged, which `done` removes. @param {string} repo @param {string} tag @param {string | undefined} at */
function tagged(repo, tag, at) {
  if (!at) return { repo, done: () => {} };
  if (at.startsWith('-')) throw usage(`--at takes a commit: ${JSON.stringify(at)}`);
  const commit = execFileSync('git', ['-C', repo, 'rev-parse', '--verify', '-q', `${at}^{commit}`], { encoding: 'utf8' }).trim();
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'rt-publish-review-'));
  const scratch = scratchRepo(tmp, repo);
  execFileSync('git', ['-C', scratch, 'update-ref', `refs/tags/${tag}`, commit]);
  return { repo: scratch, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

/** @param {Sent[]} files @param {number} budget @returns {{ files: Sent[], bytes: number }[]} */
export function pack(files, budget) {
  /** @type {{ files: Sent[], bytes: number }[]} */
  const out = [];
  for (const f of files) {
    const bytes = Buffer.byteLength(f.text);
    const last = out.at(-1);
    if (last && last.bytes + bytes <= budget) Object.assign(last, { files: [...last.files, f], bytes: last.bytes + bytes });
    else out.push({ files: [f], bytes });
  }
  return out;
}

/** @param {{ tag: string, commit: string, part: number, parts: number, tree: string, taboo: Taboo, files: Sent[] }} o */
export function brief({ tag, commit, part, parts, tree, taboo, files }) {
  const fence = taboo.patterns.map((p) => `- ${p.id}: ${p.re.source}`).join('\n') || '- (none listed)';
  const head = prompt('publish-review', { part: String(part), parts: String(parts), tag, commit: commit.slice(0, 12), tree, fence });
  // Joined, not templated: semgrep reads markup in a template string as HTML (#2059).
  const block = (/** @type {Sent} */ f) => ['<file path="', f.path, '"', f.from === f.path ? '' : [' from="', f.from, '"'].join(''), '>\n', f.text, '\n</file>'].join('');
  return `${[head, ...files.map(block)].join('\n\n')}\n`;
}

/**
 * The dry run's published files, the user-facing ones read, packed into briefs; nothing sent.
 * @param {{ repo: string, tag: string, at?: string, exclude: import('./publish.mjs').Exclude[], binary?: import('./publish.mjs').Exclude[], taboo: Taboo, budget?: number, tree?: string }} o
 */
export function plan({ repo, tag, at, exclude, binary = [], taboo, budget = BRIEF_BYTES, tree = DRY_TREE }) {
  const src = tagged(repo, tag, at);
  try {
    const r = dryRun({ repo: src.repo, tag, exclude, binary, taboo, gitleaks: () => [] });
    const facing = r.published.filter((p) => USER_FACING.some((re) => re.test(p.path)));
    const content = blobs(src.repo, [...new Set(facing.map((p) => p.id))]);
    const files = facing.map((p) => ({ path: p.path, from: p.from, text: String(content.get(p.id)) }));
    const packed = pack(files, budget);
    const briefs = packed.map((b, i) => ({ files: b.files, text: brief({ tag, commit: r.commit, part: i + 1, parts: packed.length, tree, taboo, files: b.files }) }));
    const writeTo = (/** @type {string} */ dir) => writeTree(r.published, blobs(src.repo, [...new Set(r.published.map((p) => p.id))]), dir);
    return { r, files, briefs, writeTo, done: src.done };
  } catch (error) {
    src.done();
    throw error;
  }
}

/** @param {ReturnType<typeof plan>} p @param {number} budget @returns {string[]} */
function listing({ r, briefs }, budget) {
  const total = briefs.reduce((s, b) => s + Buffer.byteLength(b.text), 0);
  const files = briefs.flatMap((b, i) => b.files.map((f) => `sends\t${f.path}\t${n(Buffer.byteLength(f.text))} bytes\tbrief ${i + 1}${f.from === f.path ? '' : `\t${f.from}`}`));
  return [
    `== ${r.tag} at ${r.commit.slice(0, 12)}: ${files.length} user-facing file(s) of ${r.published.length} published, in ${briefs.length} brief(s) of at most ${n(budget)} bytes of text, ${n(total)} bytes in all`,
    ...files,
    ...briefs.map((b, i) => `== brief ${i + 1}: ${b.files.length} file(s), ${n(Buffer.byteLength(b.text))} bytes`),
    `== the export's taboo and binary scan: ${r.findings.length} finding(s); move/publish.mjs --dry-run names them and runs gitleaks`,
  ];
}

/** @param {string[]} argv */
function parsed(argv) {
  const a = parseArgs({ args: argv, options: { tag: { type: 'string' }, at: { type: 'string' }, 'dry-run': { type: 'boolean' }, part: { type: 'string' }, repo: { type: 'string' }, exclude: { type: 'string' }, out: { type: 'string' }, model: { type: 'string', default: CODEX_MODEL }, timeout: { type: 'string', default: '1800' } } }).values;
  if (!a.tag) throw usage('name the release tag');
  if (a.part !== undefined && !/^[1-9]\d*$/.test(a.part)) throw usage(`--part takes a brief's number: ${JSON.stringify(a.part)}`);
  if (!/^[1-9]\d*$/.test(String(a.timeout))) throw usage(`--timeout takes whole seconds: ${JSON.stringify(a.timeout)}`);
  return { ...a, tag: a.tag, model: String(a.model), out: a['dry-run'] ? null : path.resolve(a.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'rt-publish-review-'))) };
}

/**
 * Each chosen brief to Codex in the exported tree, its text and answer kept beside it.
 * @param {{ p: ReturnType<typeof plan>, chosen: { text: string, part: number }[], out: string, tree: string, model: string, timeout: string | undefined, run: typeof codexRun, login: () => unknown, log: (line: string) => void, error: (line: string) => void }} o
 */
async function send({ p, chosen, out, tree, model, timeout, run, login, log, error }) {
  const who = login();
  const rates = readRates();
  const unpriced = rateWarning(model, rates);
  if (unpriced) error(unpriced);
  fs.rmSync(tree, { recursive: true, force: true });
  p.writeTo(tree);
  execFileSync('git', ['init', '-q', tree]);
  let failed = 0;
  for (const b of chosen) {
    const dir = path.join(out, `brief-${b.part}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'brief.txt'), b.text);
    const done = await run({ source: 'review', prompt: b.text, cwd: tree, head: p.r.commit, model, timeoutMs: Number(timeout) * 1000, out: dir, login: who, rates });
    fs.writeFileSync(path.join(dir, 'answer.md'), `${done.answer}\n`);
    failed += Number(done.failed);
    log(`== brief ${b.part}: ${done.failed ? done.row.gate : 'answered'}, ${path.join(dir, 'answer.md')}`);
    log(done.answer);
  }
  return failed ? 1 : 0;
}

/** @param {string[]} argv @param {{ log?: (line: string) => void, error?: (line: string) => void, run?: typeof codexRun, login?: () => unknown }} [io] @returns {Promise<number>} */
export async function main(argv, { log = console.log, error = console.error, run = codexRun, login = requireCodexLogin } = {}) {
  let p;
  try {
    const a = parsed(argv);
    const list = fs.readFileSync(a.exclude ?? path.join(systemRoot(), EXCLUDE_FILE), 'utf8');
    const [exclude, binary] = [parseExclude, parseBinary].map((parse) => parse(list, a.exclude ?? EXCLUDE_FILE));
    const taboo = fenceOf(path.join(systemRoot(), PATTERNS_FILE));
    const tree = a.out ? path.join(a.out, 'tree') : DRY_TREE;
    p = plan({ repo: path.resolve(a.repo ?? productRoot()), tag: a.tag, at: a.at, exclude, binary, taboo, tree });
    for (const line of listing(p, BRIEF_BYTES)) log(line);
    const chosen = p.briefs.map((b, i) => ({ ...b, part: i + 1 })).filter((b) => a.part === undefined || b.part === Number(a.part));
    if (!chosen.length) throw usage(`there is no brief ${a.part}: ${p.briefs.length} in all`);
    if (a.out) return await send({ p, chosen, out: a.out, tree, model: a.model, timeout: a.timeout, run, login, log, error });
    log('== the dry run sends nothing');
    return 0;
  } catch (e) {
    error(`!! publish-review: ${/** @type {Error} */ (e).message}`);
    return /** @type {{ usage?: boolean }} */ (e).usage ? 2 : 1;
  } finally {
    p?.done();
  }
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
