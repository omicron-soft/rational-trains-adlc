// A stand-in for the account's usage endpoint, in a child process of its own so that gate.sh can run synchronously.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVER = `
const http = require('http');
const fs = require('fs');
const plan = JSON.parse(process.argv[1]);
const log = process.argv[2];
let n = 0;
http.createServer((req, res) => {
  const step = plan[Math.min(n, plan.length - 1)];
  n += 1;
  fs.appendFileSync(log, req.method + ' ' + req.url + ' ' + (req.headers.authorization || '-') + '\\n');
  if (step.status === 200) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(step.body));
  } else {
    res.writeHead(step.status, step.retryAfter == null ? {} : { 'retry-after': String(step.retryAfter) });
    res.end('{"error":{"type":"rate_limit_error"}}');
  }
}).listen(0, '127.0.0.1', function () { process.stdout.write(this.address().port + '\\n'); });
`;

/** What the endpoint answers with room: utilization is the part used, the gate prints 100 minus it. */
const usageBody = (fiveLeft, weekLeft) => ({
  five_hour: { utilization: 100 - fiveLeft, resets_at: '2026-10-12T20:00:00+00:00' },
  seven_day: { utilization: 100 - weekLeft, resets_at: '2026-10-16T07:00:00+00:00' },
});
export const OK = (fiveLeft = 45, weekLeft = 48) => ({ status: 200, body: usageBody(fiveLeft, weekLeft) });
/** A plan with no 5-hour window, as the endpoint answered on 2026-11-01. */
export const NO_FIVE = (weekLeft = 48) => ({ status: 200, body: { five_hour: null, seven_day: usageBody(0, weekLeft).seven_day } });
/** A 429 as the service answered it on 2026-10-12: `Retry-After: 0`. */
export const LIMITED = { status: 429, retryAfter: 0 };

// `plan` is one answer per request, the last one repeated; `requests()` counts what reached it.
export async function fakeUsage(plan) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-839-'));
  const log = path.join(dir, 'requests.log');
  fs.writeFileSync(log, '');
  const child = spawn(process.execPath, ['-e', SERVER, JSON.stringify(plan), log], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (b) => {
      out += b;
      if (out.includes('\n')) resolve(Number(out.trim()));
    });
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`the stand-in exited (${code})`)));
  });
  const lines = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return {
    url: `http://127.0.0.1:${port}/api/oauth/usage`,
    requests: () => lines().length,
    lines,
    close: () => {
      child.kill();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// A stand-in token; pgrep finds nothing, sleep returns at once, and gh fails.
export function gateHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-839-'));
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'stand-in-token-839' } }));
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  for (const [name, script] of [['pgrep', 'exit 1'], ['sleep', 'exit 0'], ['gh', 'echo "gh: stood in (#839)" >&2; exit 1']]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const cache = path.join(home, '.rational-trains', 'usage-cache.json');
  return { home, bin, cache, done: () => fs.rmSync(home, { recursive: true, force: true }) };
}

/** `five: null` is a plan with no 5-hour window. */
export function writeReading(file, { ageS, five = 45, week = 48 }) {
  const at = Date.now() / 1000 - ageS;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fiveHour = five === null ? { left: null, none: true } : { left: five, resets_at: '2026-10-12T20:00:00+00:00' };
  fs.writeFileSync(file, JSON.stringify({ read_at: at, read_at_iso: new Date(at * 1000).toISOString(), five_hour: fiveHour, seven_day: { left: week, resets_at: '2026-10-16T07:00:00+00:00' } }));
}

/**
 * A second account's folder in the test's home (#1777), with its own stand-in token: `stand-in-token-<name>`.
 * @param {{ home: string }} h @param {string} name @returns {string} the folder
 */
export function accountDir(h, name) {
  const dir = path.join(h.home, `.claude-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: `stand-in-token-${name}` } }));
  return dir;
}

export function gateEnv(h, usage, extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_') && k !== 'RT_CLAUDE_ACCOUNTS' && k !== 'CLAUDE_CONFIG_DIR'));
  return { ...env, HOME: h.home, PATH: `${h.bin}:${process.env.PATH}`, GATE_USAGE_URL: usage.url, GATE_USAGE_CACHE: h.cache, GATE_NO_BOARD: '1', GATE_LOADAVG: '0.10 0.10 0.10', ...extra };
}
