import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildDiff, renamesOf } from './diff.mjs';
import { buildPrompt, reviewedSystemFolder, reviewFacts } from './prompt.mjs';
import { knownIssuesOf } from './ladder.mjs';
import { git, trainFocus } from './train-run.mjs';
import { accessOf, claudeArgs, eventsOf, gateRun, HARNESS, runClaude } from '../claude-pr.mjs';
import { BILLING as PLATFORM_KEY } from './deepseek.mjs';
import { readClock, sleptDuring } from '../../train/host-clock.mjs';
import { API_KEY } from '../../lib/settings.mjs';
import { methodologyVersion } from '../../lib/methodology.mjs';

export async function reviewTrainPr(t, ctx, { reviewer, runAs, homePrefix = null, envOf, priceOf, clean = ctx.clean, run = runClaude, access = runAs === 'sonnet' ? accessOf() : null }) {
  const dir = path.join(ctx.out, `pr-${t.pr}`);
  fs.mkdirSync(dir, { recursive: true });
  const base = git(ctx.repo, 'rev-parse', `${t.merge}^1`);
  const { diff, included, omitted, skipped, binary } = buildDiff(ctx.checkout, base, t.merge, null);
  const method = methodologyVersion();
  const prompt = clean(buildPrompt({ prLine: `PR #${t.pr}, merged as ${t.merge.slice(0, 7)}: ${t.title}`, focus: trainFocus(ctx.to), diff, omitted, skipped, binary, readOnlyTools: true, facts: reviewFacts(ctx.repo, base), rt: reviewedSystemFolder(ctx.checkout) }));
  fs.writeFileSync(path.join(dir, 'prompt.txt'), prompt);
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const clock = readClock();
  const home = homePrefix ? fs.mkdtempSync(path.join(os.tmpdir(), homePrefix)) : null;
  let result;
  try {
    result = await run(prompt, { reviewer: runAs, cwd: ctx.checkout, args: claudeArgs({ model: ctx.alias, effort: ctx.effort }), env: envOf(home), timeoutMs: ctx.timeoutMs });
  } finally {
    if (home) fs.rmSync(home, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(dir, 'events.jsonl'), clean(result.stdout));
  const ev = eventsOf(result, ctx.checkout);
  const answer = clean(ev.answer).trim();
  fs.writeFileSync(path.join(dir, 'answer.md'), answer);
  const atEnd = new Set(ctx.allFiles);
  const readable = included.filter((f) => atEnd.has(f));
  const read = readable.filter((f) => ev.read.includes(f));
  const baseFiles = git(ctx.repo, 'ls-tree', '-r', '-z', '--name-only', '--end-of-options', base).split('\0').filter(Boolean);
  const readBase = (file) => {
    try {
      return execFileSync('git', ['show', `${base}:${file}`], { cwd: ctx.repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return null;
    }
  };
  const gate = gateRun({ run: result, ev, answer, readable, read, checkout: ctx.checkout, allFiles: ctx.allFiles, baseFiles, readBase, renames: renamesOf(ctx.repo, base, t.merge) });
  const summary = {
    pr: t.pr,
    merge: t.merge,
    title: clean(t.title),
    reviewer,
    harness: HARNESS,
    model: ctx.served,
    alias: ctx.alias,
    effort: ctx.effort,
    methodologyVersion: method,
    gate: gate.gate,
    kept: gate.kept,
    dropped: gate.dropped,
    stray: gate.stray ?? [],
    knownIssues: knownIssuesOf(answer, gate.gate, { changedRead: read.length, readable: readable.length }),
    readable: readable.length,
    changedRead: read.length,
    otherFilesRead: ev.read.filter((f) => !included.includes(f)).length,
    calls: ev.calls,
    turns: ev.turns,
    usage: ev.usage,
    ...priceOf(ev, startedAt),
    ...(access === API_KEY ? { billing: PLATFORM_KEY } : {}),
    startedAt,
    seconds: Math.round((Date.now() - started) / 1000),
    ...sleptDuring(clock),
    stderrTail: result.code !== 0 ? clean(String(result.stderr ?? '').split('\n').slice(-15).join('\n')).slice(-2000) : undefined,
  };
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(summary, null, 2));
  process.stderr.write(`PR #${t.pr}: ${summary.gate}, ${summary.kept.length} kept, ${summary.seconds}s${summary.costUsd != null ? `, $${summary.costUsd}${summary.pricedAt ? ` (${summary.pricedAt})` : ''}` : ''}\n`);
  return summary;
}
