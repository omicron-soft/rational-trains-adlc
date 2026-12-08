import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { putReview, reviewResult } from '../claude-pr.mjs';
import { FIELDS, validate } from '../../lib/result-file.mjs';
import { CAR_ISSUE, writesCarIssue } from '../../lib/car-issue.mjs';
import { rtVersion } from '../../lib/version.mjs';

const RUNNER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'claude-pr.mjs');
const MARK = 'stand-in-text-1853';
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const ROW = ['billing', 'changed_files', 'changed_read', 'cost_usd', 'design', 'dropped', 'effort', 'gate', 'harness', 'head', 'kept', 'late', 'model', 'pending', 'pr', 'real_critical', 'recorded_at', 'reviewer', 'same_place', 'seconds', 'source', 'tokens_cached', 'tokens_input', 'tokens_output', 'uncheckable', 'unchecked', 'verified_false', 'verified_real'];

function standIn({ branch = 'feat/x', headRefName = branch } = {}) {
  const dir = tmp('claude-pr-inbox-1853-');
  const repo = path.join(dir, 'repo');
  const bin = path.join(dir, 'bin');
  for (const d of [repo, bin]) fs.mkdirSync(d);
  git(repo, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src/app.js'), 'export const a = 1;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'remote', 'add', 'origin', repo);
  git(repo, 'checkout', '-q', '-b', branch);
  fs.writeFileSync(path.join(repo, 'src/app.js'), `export const a = 2; // ${MARK}\n`);
  git(repo, 'commit', '-q', '-am', 'change');
  const head = git(repo, 'rev-parse', 'HEAD');
  const view = { number: 7, title: `A change ${MARK}`, headRefOid: head, headRefName, baseRefName: 'main', state: 'OPEN' };
  fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(view))});\n`, { mode: 0o755 });
  const claude = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
if (process.argv[2] === '--version') { console.log('0.0.0 (stand-in)'); process.exit(0); }
process.stdin.resume();
process.stdin.on('end', () => {
  const file = path.join(process.cwd(), 'src/app.js');
  const out = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: file } }] } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: fs.readFileSync(file, 'utf8') }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'NO FINDINGS\\n\\n${MARK}', num_turns: 2, total_cost_usd: 0.25, usage: { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 0, output_tokens: 50 } });
});
`;
  fs.writeFileSync(path.join(bin, 'claude'), claude, { mode: 0o755 });
  const out = path.join(dir, 'out');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_CACHE_HOME: path.join(dir, 'cache'), RT_REPO_OWNER: 'acme', RT_REPO_NAME: 'widgets', RT_QUALITY_OFF: '1' };
  const run = (inbox, ...extra) => spawnSync(process.execPath, [RUNNER, '--pr', '7', '--out', out, ...extra], { cwd: repo, env: { ...env, RT_INBOX: `folder:${inbox}` }, encoding: 'utf8', timeout: 60_000 });
  const result = () => JSON.parse(fs.readFileSync(path.join(out, 'sonnet-7', 'pr-7', 'result.json'), 'utf8'));
  return { dir, head, run, result };
}

const steady = ({ seconds, hostSleptSeconds, settings_digest, settings, ...rest }) => rest;

test('a review run leaves its result.json and one car-review file in the inbox', () => {
  const s = standIn();
  try {
    const inbox = path.join(s.dir, 'inbox');
    const ok = s.run(inbox);
    assert.equal(ok.status, 0, ok.stderr);
    const result = s.result();
    assert.deepEqual(JSON.parse(ok.stdout.trim()), result);
    assert.equal(result.reviewer, 'sonnet');
    const names = fs.readdirSync(inbox).filter((n) => n.endsWith('.json'));
    assert.equal(names.length, 1, names.join(', '));
    assert.match(names[0], /^car-review\.[0-9a-f]{32}\.json$/);
    const file = JSON.parse(fs.readFileSync(path.join(inbox, names[0]), 'utf8'));
    assert.deepEqual(validate(file), []);
    assert.deepEqual([file.kind, file.repo, file.producer], ['car-review', 'acme/widgets', 'claude-pr.mjs']);
    assert.deepEqual(file.subject, { reviewer: 'sonnet', pr: 7, head: s.head });
    assert.ok(result.node_version && result.settings_digest && result.settings.length, "the review's own provenance in its result.json");
    assert.deepEqual([file.node_version, file.settings_digest, file.settings], [result.node_version, result.settings_digest, result.settings], "the envelope carries the review's process's own");
    assert.ok(!file.settings.some((e) => Object.hasOwn(e, 'value') && /^sk-/.test(String(e.value))), 'no secret value');
    const [row] = file.rows.review_runs;
    assert.deepEqual([row.reviewer, row.head, row.pr, row.gate, row.kept, row.changed_read, row.seconds, row.cost_usd, row.tokens_input, row.source], ['sonnet', s.head, 7, result.gate, 0, 1, result.seconds, '0.250', 1000, 'claude-pr']);
    s.run(inbox);
    assert.deepEqual(
      fs.readdirSync(inbox).filter((n) => n.endsWith('.json')),
      names,
    );
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('a failed put leaves the exit code and the printed result unchanged', () => {
  const s = standIn();
  try {
    const good = s.run(path.join(s.dir, 'inbox'));
    const before = s.result();
    const blocker = path.join(s.dir, 'a-file');
    fs.writeFileSync(blocker, '');
    const bad = s.run(path.join(blocker, 'inbox'));
    assert.equal(bad.status, good.status);
    assert.equal(bad.status, 0, bad.stderr);
    assert.deepEqual(steady(JSON.parse(bad.stdout.trim())), steady(JSON.parse(good.stdout.trim())));
    assert.deepEqual(steady(s.result()), steady(before));
    assert.equal(bad.stderr.split('\n').filter((l) => l.startsWith('== inbox: not put')).length, 1, bad.stderr);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('the envelope carries the review fields only, never the prompt, diff, answer, title or a key', () => {
  const key = ['sk', 'x'.repeat(30)].join('-');
  const summary = { kind: 'claude-review', reviewer: 'kimi_agentic', harness: 'agentic', model: 'kimi-k3.1-pro', endpoint: 'https://api.moonshot.ai/anthropic', effort: 'high', pr: 7, base: 'a'.repeat(40), head: 'b'.repeat(40), title: `A change ${key}`, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], knownIssues: [`${MARK} ${key}`], readable: 2, changedRead: 2, calls: 3, turns: 2, usage: { input: 10, cached: 5, cacheWrite: 0, output: 3 }, costUsd: 0.5, billing: 'platform key', seconds: 12, stderrTail: key, out: '/tmp/x' };
  const file = reviewResult(summary, { repo: 'acme/widgets', now: new Date('2026-10-30T10:00:00.000Z'), version: '0.4.0' });
  assert.deepEqual(Object.keys(file), [...FIELDS]);
  assert.deepEqual(Object.keys(file.rows), ['review_runs']);
  assert.deepEqual(Object.keys(file.rows.review_runs[0]).sort(), ROW);
  assert.deepEqual(file.subject, { reviewer: 'kimi_agentic', pr: 7, head: 'b'.repeat(40) });
  const text = JSON.stringify(file);
  for (const leak of [key, MARK, 'A change', '/tmp/x']) assert.ok(!text.includes(leak), leak);
});

// protects: a review whose car is known journalled under its PR alone, or one whose car is not under a guessed one
test("[1995-2aed89] car-review, the producer itself: --car, else the PR's own car branch on GitHub, never the checkout's, kept in result.json and carried into its review_runs row; on another branch none", () => {
  const cases = /** @type {[string, string, string[], number | null][]} */ ([['feat/x', 'feat/x', ['--car', '1995'], 1995], ['fix/1996-review-car', 'fix/1996-review-car', [], 1996], ['feat/1997-local', 'feat/1996-the-pr', [], 1996], ['fix/1998-local', 'feat/x', [], null]]);
  for (const [branch, headRefName, extra, car] of cases) {
    const s = standIn({ branch, headRefName });
    try {
      const inbox = path.join(s.dir, 'inbox');
      const ok = s.run(inbox, ...extra);
      assert.equal(ok.status, 0, ok.stderr);
      const result = s.result();
      assert.equal(result.carIssue, car, branch);
      const [name] = fs.readdirSync(inbox).filter((n) => n.endsWith('.json'));
      const put = JSON.parse(fs.readFileSync(path.join(inbox, name), 'utf8'));
      assert.deepEqual(validate(put), []);
      assert.equal(put.rows.review_runs[0][CAR_ISSUE] ?? null, writesCarIssue(rtVersion()) ? car : null, 'a release before 0.8.0 puts none: its station refuses the column (#928)');
      const file = reviewResult(result, { repo: 'acme/widgets', now: new Date(put.produced_at), version: '0.8.0' });
      assert.deepEqual(validate(file), []);
      assert.equal(file.rows.review_runs[0][CAR_ISSUE] ?? null, car);
      assert.equal(Object.hasOwn(file.rows.review_runs[0], CAR_ISSUE), car != null, 'NULL by leaving it out');
    } finally {
      fs.rmSync(s.dir, { recursive: true, force: true });
    }
  }
  const bad = standIn();
  try {
    const refused = bad.run(path.join(bad.dir, 'inbox'), '--car', 'PR-7');
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /--car is the car's issue number/);
  } finally {
    fs.rmSync(bad.dir, { recursive: true, force: true });
  }
});

test('under RT_QUALITY_OFF and no RT_INBOX of its own, nothing is put', async () => {
  const r = await putReview({ reviewer: 'sonnet', pr: 7, head: 'b'.repeat(40) }, { env: { RT_QUALITY_OFF: '1' }, repo: 'acme/widgets' });
  assert.deepEqual(r, { ok: false, skipped: true });
});
