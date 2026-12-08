#!/usr/bin/env node
// @ts-check
//   node rational-trains/report/collect.mjs [--out DIR] [--list]
// The weekly report's journal queries: report/queries.sql, then the product's own file (RT_REPORT_QUERIES), each rendered
// and run read-only, its rows in DIR/<system|product>-<n>[-<part>].json. --list prints them, nothing run. Exit 1 when one fails.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { renderTemplate } from '../lib/config.mjs';
import { isMainModule, loadSettings, NONE } from '../lib/settings.mjs';
import { productRoot, systemPrefix, systemRoot } from '../lib/system-root.mjs';

/** @typedef {'system' | 'product'} Source */
/** @typedef {{ source: Source, number: number, part: number | null, title: string, sql: string }} Query */
/** @typedef {Query & { rows?: Record<string, unknown>[], error?: string }} Result */

const HEADING = /^-- (\d+)\.\s+(.*)$/;
/** A quoted string or name, a line or block comment, a semicolon; anything else is one character at a time. */
const TOKEN = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`]*`|--[^\n]*|\/\*[\s\S]*?\*\/|;|[\s\S]/g;

/** @param {string} sql the statements, split at each semicolon outside a string or a comment */
const statementsOf = (sql) => {
  /** @type {{ text: string, code: boolean }[]} */
  const out = [{ text: '', code: false }];
  for (const [token] of sql.matchAll(TOKEN)) {
    if (token === ';') out.push({ text: '', code: false });
    else {
      const last = /** @type {{ text: string, code: boolean }} */ (out.at(-1));
      last.text += token;
      last.code ||= !(/^\s$/.test(token) || token.startsWith('--') || token.startsWith('/*'));
    }
  }
  return out.filter((s) => s.code).map((s) => s.text.trim());
};

/**
 * A queries file's numbered queries, each from its `-- N.` heading to the next, one per statement.
 * @param {string} text a rendered file @param {Source} source @returns {Query[]}
 */
export function queriesOf(text, source) {
  /** @type {{ number: number, title: string, lines: string[] }[]} */
  const blocks = [];
  for (const line of text.split('\n')) {
    const heading = HEADING.exec(line);
    if (heading) blocks.push({ number: Number(heading[1]), title: heading[2].trim(), lines: [] });
    else blocks.at(-1)?.lines.push(line);
  }
  return blocks.flatMap(({ number, title, lines }) => {
    const statements = statementsOf(lines.join('\n'));
    return statements.map((sql, i) => ({ source, number, part: statements.length > 1 ? i + 1 : null, title, sql }));
  });
}

/**
 * The files the collection reads, the system's first; a product file is a path from the product's root.
 * @param {{ settings?: { get: (key: string) => string | null | undefined }, root?: string }} [o] @returns {{ source: Source, file: string }[]}
 */
export function queryFiles({ settings = loadSettings(), root = productRoot() } = {}) {
  const own = settings.get('reportQueries');
  const files = [{ source: /** @type {Source} */ ('system'), file: path.join(systemRoot(), 'report/queries.sql') }];
  return own && own !== NONE ? [...files, { source: 'product', file: path.join(root, own) }] : files;
}

/** @param {Query} q */
export const resultName = (q) => `${q.source}-${q.number}${q.part ? `-${q.part}` : ''}.json`;

/**
 * Every query of every file, in order; one that fails is its error, and the rest still run.
 * @param {{ files: { source: Source, file: string }[], run: (sql: string) => Promise<Record<string, unknown>[]>, render?: (text: string) => string }} o
 * @returns {Promise<Result[]>}
 */
export async function collect({ files, run, render = renderTemplate }) {
  /** @type {Result[]} */
  const out = [];
  for (const { source, file } of files) {
    for (const q of queriesOf(render(fs.readFileSync(file, 'utf8')), source)) {
      try {
        out.push({ ...q, rows: await run(q.sql) });
      } catch (error) {
        out.push({ ...q, error: String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0] });
      }
    }
  }
  return out;
}

/** @param {string} sql */
async function journalRun(sql) {
  const journal = await import('../quality/journal.mjs');
  const token = journal.writeStore() === 'bigquery' ? journal.gcloudToken() : 'sqlite';
  return journal.readOnlyQuery(sql, { token, from: 'write' });
}

if (isMainModule(import.meta.url)) {
  /** @type {{ out?: string, list?: boolean }} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { out: { type: 'string' }, list: { type: 'boolean' } } }));
  } catch (error) {
    console.error(`collect: ${/** @type {Error} */ (error).message}\nnode ${systemPrefix()}report/collect.mjs [--out DIR] [--list]`);
    process.exit(2);
  }
  const files = queryFiles();
  if (a.list) {
    for (const { source, file } of files) for (const q of queriesOf(fs.readFileSync(file, 'utf8'), source)) console.log(`${resultName(q)}\t${q.title}`);
    process.exit(0);
  }
  const out = a.out ?? '.';
  fs.mkdirSync(out, { recursive: true });
  const results = await collect({ files, run: journalRun }).catch((/** @type {Error} */ error) => {
    console.error(`collect: ${error.message}`);
    process.exit(1);
  });
  for (const r of results) {
    if (r.rows) fs.writeFileSync(path.join(out, resultName(r)), `${JSON.stringify(r.rows, null, 1)}\n`);
    console.log(`${r.error ? 'FAIL' : 'OK  '}  ${resultName(r)}  ${r.error ?? `${r.rows?.length} rows`}`);
  }
  process.exitCode = results.some((r) => r.error) ? 1 : 0;
}
