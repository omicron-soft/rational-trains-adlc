// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { readNothing, refusedLine, reviewPr } from '../codex-train.mjs';
import { codexRun, promptFiles, workspaceFiles } from '../codex-run.mjs';
import { carContext } from '../codex-pr.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'codex-bwrap-refused.jsonl');
const LINE = 'bwrap: loopback: Failed RTM_NEWADDR';
const PROC = (/** @type {string} */ file) => (file.endsWith('apparmor_restrict_unprivileged_userns') ? '1\n' : null);
const PLAN = Object.freeze({ kind: 'chatgpt', billing: 'subscription' });
const made = /** @type {string[]} */ ([]);
const tmp = (/** @type {string} */ prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// A stand-in codex: exit 0 with an answer, and the event stream the file named in its stream.txt holds.
const STAND_IN = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.readFileSync(0, 'utf8');
if (args.includes('-o')) fs.writeFileSync(args[args.indexOf('-o') + 1], 'NO FINDINGS');
process.stdout.write(fs.readFileSync(fs.readFileSync(path.join(__dirname, 'stream.txt'), 'utf8'), 'utf8'));
`;

/** @param {string} stream the event file it prints @param {() => Promise<any>} fn */
async function withCodex(stream, fn) {
  const bin = tmp('codex-2100-bin-');
  fs.writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}\n${STAND_IN}`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'stream.txt'), stream);
  const before = { PATH: process.env.PATH, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
  process.env.PATH = `${bin}${path.delimiter}${before.PATH}`;
  delete process.env.OPENAI_API_KEY;
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    return await fn();
  } finally {
    process.stderr.write = write;
    process.env.PATH = before.PATH;
    if (before.OPENAI_API_KEY !== undefined) process.env.OPENAI_API_KEY = before.OPENAI_API_KEY;
  }
}

const command = (/** @type {string} */ cmd) => JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: cmd, aggregated_output: '', exit_code: 0 } });

// protects: [2099-3c42cf] the zero-read rule copied into a caller, or a pwd, a listing or git status counted as a read
test('[2099-3c42cf] readNothing is the one zero-read rule, by content reads: pwd, ls and git status alone read nothing; a cat in an export with no commit reads', () => {
  for (const alone of ['pwd', 'ls -la', "bash -lc 'git status --short'", "/bin/bash -lc 'ls src && git status'", 'git show --name-only HEAD -- src/a.js', 'git show --stat HEAD src/a.js', 'git show -s HEAD:src/a.js']) assert.equal(readNothing({ commands: [alone], files: ['src/a.js'], root: '/w' }), 'read no file', alone);
  assert.equal(readNothing({ commands: ['git show HEAD:src/a.js'], files: ['src/a.js'], root: '/w' }), null, "git show of the file's content reads it");
  assert.equal(readNothing({ commands: ['cat src/a.js'], readable: ['src/a.js', 'src/b.js'], read: [] }), 'read none of the 2 changed files');
  assert.equal(readNothing({ commands: [], readable: ['src/a.js'], read: ['src/a.js'] }), null);

  const exported = tmp('codex-2100-export-');
  git(exported, 'init', '-q');
  fs.mkdirSync(path.join(exported, 'src'));
  fs.writeFileSync(path.join(exported, 'src', 'a.js'), 'export const a = 1;\n');
  const files = workspaceFiles(exported);
  assert.deepEqual(files, ['src/a.js'], 'the untracked files of an export with no commit');
  for (const read of ["bash -lc 'cat src/a.js'", `sed -n 1,40p ${path.join(exported, 'src', 'a.js')}`]) assert.equal(readNothing({ commands: [read], files, root: exported }), null, read);

  const callers = ['cloud-reviewer/codex-train.mjs', 'cloud-reviewer/codex-run.mjs', 'cloud-reviewer/codex-pr.mjs', 'train/grill-brief.mjs', 'train/lane-exec.mjs', 'train/locked-tests.mjs', 'move/publish-review.mjs'];
  const text = Object.fromEntries(callers.map((f) => [f, fs.readFileSync(path.join(HERE, '..', '..', f), 'utf8')]));
  assert.deepEqual(callers.filter((f) => /read none of the|'read no file'/.test(text[f])), ['cloud-reviewer/codex-train.mjs'], 'its words are written once');
  const train = text['cloud-reviewer/codex-train.mjs'];
  assert.match(train.slice(train.indexOf('function prReads'), train.indexOf('export async function reviewPr')), /readNothing\(/);
  assert.match(train.slice(train.indexOf('export async function reviewPr')), /prReads\(/);
  assert.match(text['cloud-reviewer/codex-run.mjs'], /readNothing\(/);
});

function repo() {
  const dir = tmp('codex-2100-repo-');
  git(dir, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'export const a = 1;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'export const a = 2;\n');
  git(dir, 'commit', '-qam', 'change');
  return { dir, base, head: git(dir, 'rev-parse', 'HEAD') };
}

// protects: [2099-8953f7] a refused sandbox read as a review that merely read nothing, its cure named nowhere
test('[2099-8953f7] a refused sandbox: the car review, the close-out and the grill each gate FAIL naming the refusal and the AppArmor cure', async () => {
  const r = repo();
  const cure = refusedLine(LINE, { read: PROC });
  assert.match(cure, /AppArmor userns profile .*, then sudo apparmor_parser -r \/etc\/apparmor\.d\/bwrap$/);
  const review = (/** @type {boolean} */ perCar) => {
    const ctx = { repo: r.dir, checkout: r.dir, to: r.head, out: tmp('codex-2100-out-'), model: 'gpt-6.1-sol', effort: 'high', timeoutMs: 30_000, rates: null, allFiles: ['src/a.js'], login: PLAN, proc: PROC, fallbackKey: () => null, notice: async () => true };
    return reviewPr({ pr: 2100, merge: r.head, base: r.base, title: 'x', open: perCar }, perCar ? carContext(ctx) : ctx);
  };
  const car = await withCodex(FIXTURE, () => review(true));
  assert.equal(car.gate, `FAIL (read none of the 1 changed file: ${cure})`);
  const closeout = await withCodex(FIXTURE, () => review(false));
  assert.equal(closeout.gate, car.gate);

  /** @type {any[]} */
  const kept = [];
  const grill = await withCodex(FIXTURE, () => codexRun({ source: 'grill', train: 2098, prompt: 'grill it', cwd: r.dir, out: tmp('codex-2100-grill-'), login: PLAN, rates: null, notice: async () => true, sandbox: { proc: PROC, remember: (seen) => void kept.push(seen) }, recordImpl: async () => ({ ok: true }) }));
  assert.equal(grill.failed, true);
  assert.equal(grill.row.gate, `FAIL (read no file: ${cure})`);
  assert.deepEqual(kept, [{ state: 'refused', refusal: LINE }], 'the refusal is kept for the next caller');

  const read = path.join(tmp('codex-2100-read-'), 'read.jsonl');
  fs.writeFileSync(read, `${command("bash -lc 'cat src/a.js'")}\n`);
  const good = await withCodex(read, () => codexRun({ source: 'grill', train: 2098, prompt: 'grill it', cwd: r.dir, out: tmp('codex-2100-good-'), login: PLAN, rates: null, notice: async () => true, sandbox: { remember: () => assert.fail('nothing refused') }, recordImpl: async () => ({ ok: true }) }));
  assert.deepEqual([good.failed, good.row.gate], [false, null]);
});

// protects: a grill's verification that read its brief and answer outside the worktree failed as reading nothing (PR #2174 R1S2, R1C1)
test('#2100 a read of the files the prompt names by absolute path counts, a brief folder outside the checkout among them', async () => {
  const r = repo();
  const run = tmp('codex-2100-run-');
  fs.mkdirSync(path.join(run, 'brief'));
  fs.writeFileSync(path.join(run, 'brief', 'subject.md'), '# the plan\n');
  fs.writeFileSync(path.join(run, 'answer.md'), 'None.\n');
  const prompt = `verify the grill\n${path.join(run, 'brief')}\n${path.join(run, 'answer.md')}\n`;
  assert.deepEqual(promptFiles(prompt, r.dir).sort(), [path.join(run, 'answer.md'), path.join(run, 'brief', 'subject.md')]);
  assert.deepEqual(promptFiles(`${path.join(r.dir, 'src')}\n`, r.dir), ['src/a.js'], 'one under the checkout by its workspace name');
  const stream = path.join(tmp('codex-2100-brief-'), 'read.jsonl');
  fs.writeFileSync(stream, `${command(`bash -lc 'cat ${path.join(run, 'answer.md')} ${path.join(run, 'brief', 'subject.md')}'`)}\n`);
  const verified = await withCodex(stream, () => codexRun({ source: 'grill', train: 2098, prompt, cwd: r.dir, out: tmp('codex-2100-verify-'), login: PLAN, rates: null, notice: async () => true, sandbox: { remember: () => assert.fail('nothing refused') }, recordImpl: async () => ({ ok: true }) }));
  assert.deepEqual([verified.failed, verified.row.gate], [false, null]);
});

// protects: a car that only deletes files failing Codex's review as reading nothing (PR #2174 R1S1)
test('#2100 a PR with no readable changed file: its commands count, and only a run with none reads nothing', async () => {
  const dir = tmp('codex-2100-delete-');
  git(dir, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'old.js'), 'export const oldFn = 1;\n');
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'export const a = 1;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'rm', '-q', 'src/old.js');
  git(dir, 'commit', '-qm', 'delete');
  const head = git(dir, 'rev-parse', 'HEAD');
  const review = (/** @type {string} */ stream) => {
    const ctx = carContext({ repo: dir, checkout: dir, to: head, out: tmp('codex-2100-del-out-'), model: 'gpt-6.1-sol', effort: 'high', timeoutMs: 30_000, rates: null, allFiles: ['src/a.js'], login: PLAN, proc: PROC });
    return withCodex(stream, () => reviewPr({ pr: 2174, merge: head, base, title: 'x', open: true }, ctx));
  };
  const searched = path.join(tmp('codex-2100-rg-'), 'rg.jsonl');
  fs.writeFileSync(searched, `${command('rg -n oldFn')}\n`);
  const done = await review(searched);
  assert.doesNotMatch(done.gate, /read no file|reviewed without reading/, done.gate);
  const empty = path.join(tmp('codex-2100-none-'), 'none.jsonl');
  fs.writeFileSync(empty, '\n');
  assert.equal((await review(empty)).gate, 'FAIL (reviewed without reading any file)');
  assert.equal((await review(FIXTURE)).gate, `FAIL (read no file: ${refusedLine(LINE, { read: PROC })})`);
});
