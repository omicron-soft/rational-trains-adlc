#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/one-test-run.mjs <test file>   runs it alone by RT_TEST_ONE and prints its verdict as JSON;
//   exit 0 when it failed in a test case that ran (a locked test's verdict), 1 passed or broken, 2 no RT_TEST_ONE.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseXml } from '../ci/junit.mjs';
import { ConfigError, isMainModule, loadSettings, NONE, REPO_ROOT } from '../lib/settings.mjs';

/** @typedef {{ name: string, outcome: 'passed' | 'failed' | 'skipped' }} Case */
/** @typedef {{ cases: Case[], broken: string[] }} Read */
/** @typedef {{ verdict: 'failed' | 'passed' | 'broken', failed: string[], why: string[] }} Verdict */

const TIMEOUT_MS = 10 * 60_000;
const TAIL_LINES = 40;
const firstLine = (/** @type {unknown} */ text) => String(text ?? '').trim().split('\n')[0].slice(0, 300);

/**
 * Node's TAP: a case whose body threw is testCodeFailure; exitCode marks a file that ended before its tests reported
 * (a syntax or import error), and a suite's or a hook's own failure is its collection's, never a case's. A file that
 * reported no test is an entry named by its path: never a case.
 * @param {string} text @param {string} [file] @returns {Read}
 */
function readNodeTap(text, file = '') {
  /** @type {Read} */
  const read = { cases: [], broken: [] };
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^( *)(ok|not ok) \d+ - (.*?)(?: # (SKIP|TODO)\b.*)?$/.exec(lines[i]);
    if (!m) continue;
    const { yaml, end } = blockAt(lines, i, `${m[1]}  `);
    i = end;
    const name = m[3].replace(/\\(.)/g, '$1');
    if (m[4] || m[2] === 'ok') {
      if ((yaml.type ?? 'test') === 'test' && !(m[1] === '' && name === file)) read.cases.push({ name, outcome: m[4] ? 'skipped' : 'passed' });
    } else noteFailure(read, name, yaml);
  }
  return read;
}

/** A result's YAML block: its keys at the result's own indent, and the line the block ends on. @param {string[]} lines @param {number} at @param {string} pad */
function blockAt(lines, at, pad) {
  /** @type {Record<string, string>} */
  const yaml = {};
  if (lines[at + 1] !== `${pad}---`) return { yaml, end: at };
  let i = at + 2;
  for (; i < lines.length && lines[i] !== `${pad}...`; i++) {
    const kv = lines[i].startsWith(pad) ? /^(\w+): (.*)$/.exec(lines[i].slice(pad.length)) : null;
    if (kv) yaml[kv[1]] = kv[2].replace(/^'(.*)'$/, '$1');
  }
  return { yaml, end: i };
}

/** @param {Read} read @param {string} name @param {Record<string, string>} yaml */
function noteFailure(read, name, yaml) {
  const type = yaml.type ?? 'test';
  if ('exitCode' in yaml) read.broken.push(`${name}: the file ended before its tests reported (exit ${yaml.exitCode}, signal ${yaml.signal}): it did not load`);
  else if (type === 'test' && yaml.failureType === 'testCodeFailure') read.cases.push({ name, outcome: 'failed' });
  else if (yaml.failureType !== 'subtestsFailed') read.broken.push(`${type} ${name} failed outside a test's body (${yaml.failureType ?? 'no failure type'}): ${firstLine(yaml.error)}`);
}

/** Vitest's JSON: a file's own message, or a failed file with no failed case, is a file that did not load or collect. @param {string} text @returns {Read} */
export function readVitestJson(text) {
  /** @type {Read} */
  const read = { cases: [], broken: [] };
  for (const f of JSON.parse(text).testResults ?? []) {
    const results = f.assertionResults ?? [];
    for (const t of results) read.cases.push({ name: String(t.fullName ?? t.title), outcome: t.status === 'failed' ? 'failed' : t.status === 'passed' ? 'passed' : 'skipped' });
    if (f.message || (f.status === 'failed' && !results.some((/** @type {any} */ t) => t.status === 'failed'))) read.broken.push(`${path.basename(String(f.name))} did not load or failed outside a test: ${firstLine(f.message) || 'no message'}`);
  }
  return read;
}

/** JUnit: a case's <failure> ran and failed; its <error> is a collection or a fixture's, never the body's assertion. @param {string} text @returns {Read} */
export function readJunitXml(text) {
  /** @type {Read} */
  const read = { cases: [], broken: [] };
  /** @param {import('../ci/junit.mjs').Element} el */
  const walk = (el) => {
    for (const c of el.children) {
      if (c.name !== 'testcase') {
        walk(c);
        continue;
      }
      const child = (/** @type {string} */ n) => c.children.find((x) => x.name === n);
      if (child('error')) read.broken.push(`${c.attrs.name ?? '(no name)'} errored outside its assertions: ${firstLine(child('error')?.attrs.message)}`);
      else read.cases.push({ name: c.attrs.name ?? '(no name)', outcome: child('failure') ? 'failed' : child('skipped') ? 'skipped' : 'passed' });
    }
  };
  walk({ name: '', attrs: {}, children: [parseXml(text)] });
  return read;
}

/** @type {ReadonlyMap<string, (text: string, file: string) => Read>} */
const READERS = new Map([['node-tap', readNodeTap], ['vitest-json', readVitestJson], ['junit-xml', readJunitXml]]);

/** `failed` only when a case ran and failed and nothing broke: an exit alone never says it. @param {{ read: Read, exit: number | null, signal?: string | null }} run @returns {Verdict} */
export function verdictOf({ read, exit, signal = null }) {
  const failed = read.cases.filter((c) => c.outcome === 'failed').map((c) => c.name);
  const why = [...read.broken];
  if (signal) why.push(`the run was stopped by ${signal}`);
  if (!why.length && !read.cases.some((c) => c.outcome !== 'skipped')) why.push('no test case ran');
  if (!why.length && failed.length && exit === 0) why.push('the runner exited 0 with a failed case: its report and its exit disagree');
  if (!why.length && !failed.length && exit !== 0) why.push(`the runner exited ${exit} with no case failing: something outside the cases failed`);
  return { verdict: why.length ? 'broken' : failed.length ? 'failed' : 'passed', failed, why };
}

/**
 * Runs one test file alone by RT_TEST_ONE, in RT_APP_DIR, and reads the report it wrote (#1740).
 * @param {string} file @param {{ env?: NodeJS.ProcessEnv, root?: string, settings?: import('../lib/settings.mjs').Settings, timeoutMs?: number }} [o]
 * @returns {Verdict & { file: string, exit: number | null, tail: string }}
 */
export function testOne(file, { env = process.env, root = REPO_ROOT, settings = loadSettings({ env, repoRoot: root }), timeoutMs = TIMEOUT_MS } = {}) {
  const value = settings.get('testOne');
  if (value == null || value === NONE) throw new ConfigError(`RT_TEST_ONE is ${value ?? 'unset'}: the product names no command for one test file, so no locked test can be run (#1740)`, 'RT_TEST_ONE');
  const [format, ...words] = value.split(' ');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-one-test-run-'));
  const report = path.join(dir, 'report');
  const abs = path.resolve(root, file);
  const argv = words.map((w) => w.replace('{file}', () => abs).replace('{report}', () => report));
  // A run nested in node --test would report to that runner, never to {report}.
  const { NODE_TEST_CONTEXT: _nested, ...own } = env;
  try {
    const run = spawnSync(argv[0], argv.slice(1), { cwd: path.resolve(root, settings.get('appDir') ?? '.'), env: own, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    const text = fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : null;
    const reader = /** @type {(text: string, file: string) => Read} */ (READERS.get(format));
    let read;
    try {
      read = text == null ? { cases: [], broken: [`the run wrote no ${format} report${run.error ? ` (${run.error.message})` : ''}`] } : reader(text, abs);
    } catch (error) {
      read = { cases: [], broken: [`its ${format} report could not be read: ${firstLine(/** @type {Error} */ (error).message)}`] };
    }
    const tail = [run.stdout, run.stderr, text].filter(Boolean).join('\n').trimEnd().split('\n').slice(-TAIL_LINES).join('\n');
    return { file, ...verdictOf({ read, exit: run.status, signal: run.signal }), exit: run.status, tail };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (isMainModule(import.meta.url)) {
  const [file] = process.argv.slice(2);
  try {
    if (!file) throw new ConfigError('usage: one-test-run.mjs <test file>');
    const result = testOne(file);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.verdict === 'failed' ? 0 : 1;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`one-test-run: ${error.message}\n`);
    process.exitCode = 2;
  }
}
