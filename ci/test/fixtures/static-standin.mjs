// A stand-in tool for the static-analysis stage's tests (#670,
// rational-trains/ci/test/static.test.mjs). A test copies this file into a scratch folder as
// <tool>.mjs and writes what the tool should do beside it, as
// <tool>.behaviour.json:
//
//   { "version": "9.9.9", "findings": [...], "metrics": {...} }   what it returns
//   { "returns": <anything> }      returned as it is (a result nobody can count)
//   { "throws": "the reason" }     it throws
//   { "exit": 3 }                  its process ends, with nothing returned
//   { "hang": "<pid file>" }       it starts a process of its own, writes that
//                                  process's pid to the file, and never returns
//   { "exec": ["<cmd>", [args]] }  it runs a command through ctx.exec and
//                                  reports the exit code as a finding's count
//   { "linger": true, ... }        it returns its findings and leaves a timer
//                                  running, as a tool's client library might
//
// Loading it leaves <tool>.loaded beside it: the mark a test reads to know
// that an off tool's adapter was never loaded. (A real adapter does nothing
// when it is imported.)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
fs.writeFileSync(self.replace(/\.mjs$/, '.loaded'), '');

export async function run(ctx) {
  const todo = JSON.parse(fs.readFileSync(self.replace(/\.mjs$/, '.behaviour.json'), 'utf8'));
  if ('returns' in todo) return todo.returns;
  if (todo.throws) throw new Error(todo.throws);
  if (todo.exit !== undefined) process.exit(todo.exit);
  if (todo.hang) {
    // Not detached: it stays in this adapter's process group, as a tool's own child does.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    fs.writeFileSync(todo.hang, String(child.pid));
    await new Promise(() => {});
  }
  if (todo.exec) {
    const done = await ctx.exec(todo.exec[0], todo.exec[1] ?? [], { cwd: '.' });
    // The scratch folder is the tool's own, and exists.
    fs.writeFileSync(path.join(ctx.tmp, 'scratch.txt'), done.stdout);
    return { version: done.stdout.trim(), findings: [{ rule: 'exit-code', count: done.code, file: ctx.rel(path.join(ctx.root, 'a', 'b.js')) }] };
  }
  if (todo.linger) setInterval(() => {}, 1000);
  return { version: todo.version, findings: todo.findings, metrics: todo.metrics };
}
