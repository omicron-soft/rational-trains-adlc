#!/usr/bin/env node
// @ts-check
//   node rational-trains/lib/bundle.mjs [--log FILE] [--run "COMMAND"] [--rows N]
// A diagnostic bundle the person attaches to their issue themselves: one JSON file in the deployment's state folder, mode
// 600, its path printed; never sent. Exit 0 written, 1 nothing written (a taboo hit, settings not read), 2 usage.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import * as journal from '../quality/journal.mjs';
import { stateDir } from './files.mjs';
import { kernelOf } from './platform.mjs';
import { givenRoot, readVersions } from './plugin-version.mjs';
import { settingsContext, settingsDigest } from './settings-digest.mjs';
import { isMainModule, ownSettings } from './settings.mjs';
import { productRoot, systemPrefix } from './system-root.mjs';
import { productTaboo, scanText } from './taboo.mjs';
import { bqIso } from './time.mjs';
import { rtVersion } from './version.mjs';

/** @import { Settings } from './settings.mjs' */
/** @import { Pattern } from './taboo.mjs' */
/** @typedef {{ variable: string, value: string }} Secret */
/** @typedef {{ store: string, rows: Record<string, unknown>[], errors: string[] }} JournalPart */

export const JOURNAL_TABLES = Object.freeze(['trains', 'train_events', 'car_events', 'gate_runs', 'test_runs', 'probe_runs']);
const MAX_ROWS = 2000;
const TAIL = 512 * 1024;
const RUN_TIMEOUT_MS = 15 * 60_000;
// Shorter values (a notification topic) are redacted only where no token character touches them.
const WHOLE = 8;
const TOKEN = /[A-Za-z0-9_-]/;
const SECRET_NAME = /(?:^|_)(?:TOKEN|SECRET|PASSWORD|PASSWD|KEY|APIKEY|CREDENTIALS?)(?:_|$)/i;
// A switch, not a secret: redacting it would hit the bundle's own JSON (`"set": true`) and stop every bundle.
const FLAG = /^(?:true|false|null|yes|no|on|off|\d{1,2})$/i;
// The names a deployment goes by, masked so its own taboo patterns do not stop every bundle (#1048).
const IDENTITY = Object.freeze(['repoOwner', 'repoName', 'deployment', 'systemName', 'project', 'previewProject', 'productionUrl', 'supabaseDev', 'supabaseProd']);

export class Stop extends Error {
  /** @param {string} message @param {number} [code] */
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

/** @param {unknown} error */
const said = (error) => String(error instanceof Error ? error.message : error).replace(/\s+/g, ' ').slice(0, 300);

/**
 * Every secret the loader resolves, and the environment's secret-named values; a loader that cannot read is a stop, since
 * what it holds could not be redacted. @param {Settings} settings @param {Record<string, string | undefined>} env @returns {Secret[]}
 */
function secretValues(settings, env = process.env) {
  /** @type {Secret[]} */
  const out = [];
  try {
    settings.check();
    for (const entry of settings.registry.filter((e) => e.secret)) {
      const value = settings.known(entry.key)?.value;
      if (value) out.push({ variable: entry.variable, value: String(value) });
    }
  } catch (error) {
    throw new Stop(`the settings could not be read (${said(error)}), so the secrets they hold could not be redacted: nothing was written`);
  }
  for (const [variable, value] of Object.entries(env)) if (SECRET_NAME.test(variable) && value?.trim() && !FLAG.test(value.trim())) out.push({ variable, value: value.trim() });
  return out;
}

/** The deployment's own names, a URL's host for the URL. @param {Settings} settings @returns {Secret[]} */
function identityValues(settings) {
  const variables = new Map(settings.registry.map((e) => [e.key, e.variable]));
  return IDENTITY.flatMap((key) => {
    const raw = String(settings.known(key)?.value ?? '');
    const value = /^https?:\/\/([^/\s]+)/.exec(raw)?.[1] ?? raw;
    return value.length >= 3 && value !== 'none' ? [{ variable: String(variables.get(key)), value }] : [];
  });
}

/** @param {string} value the forms a command prints it in: as is, JSON-escaped, URL-encoded */
const formsOf = (value) => [...new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value), encodeURI(value), encodeURIComponent(value).replace(/%20/g, '+')])];

/** @param {string} text @param {string} form @param {string} to @param {boolean} whole */
function replaced(text, form, to, whole) {
  if (whole) return text.split(form).join(to);
  let [out, from, i] = ['', 0, text.indexOf(form)];
  while (i >= 0) {
    if (TOKEN.test(text[i - 1] ?? '') || TOKEN.test(text[i + form.length] ?? '')) {
      i = text.indexOf(form, i + 1);
      continue;
    }
    out += `${text.slice(from, i)}${to}`;
    from = i + form.length;
    i = text.indexOf(form, from);
  }
  return out + text.slice(from);
}

/** @param {Secret[]} secrets @param {string} [as] @returns {(text: string) => string} */
export function redactor(secrets, as = 'redacted') {
  const rules = secrets.flatMap((s) => formsOf(s.value).map((form) => ({ form, to: `[${as} ${s.variable}]`, whole: s.value.length >= WHOLE }))).sort((a, b) => b.form.length - a.form.length);
  return (text) => rules.reduce((t, r) => replaced(t, r.form, r.to, r.whole), String(text));
}

/** @param {unknown} v @param {(text: string) => string} clean @returns {any} */
const cleaned = (v, clean) => (typeof v === 'string' ? clean(v) : Array.isArray(v) ? v.map((x) => cleaned(x, clean)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleaned(x, clean)])) : v);

/** @param {unknown} v @returns {string[]} */
const leaves = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(leaves) : []);

/** @param {string} file @param {string} home */
const fromHome = (file, home) => (file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file);

/** The last TAIL characters from a line's start, and the lines before them. @param {string} text */
function tail(text) {
  if (text.length <= TAIL) return { text, skipped: 0 };
  const at = text.indexOf('\n', text.length - TAIL);
  const cut = at >= 0 && text.slice(at + 1).trim() ? at + 1 : text.length - TAIL;
  return { text: text.slice(cut), skipped: text.slice(0, cut).split('\n').length - 1 };
}

/**
 * The deployment's last `limit` rows of the tables a failure shows in, newest first, through the journal's read seam.
 * @param {number} limit @param {{ token?: string, fetchImpl?: typeof fetch }} [o] @returns {Promise<JournalPart>}
 */
export function journalRows(limit, { token, fetchImpl } = {}) {
  return journal.onOneStore((store) => journalRowsOn(store, limit, { token, fetchImpl }));
}

/** @param {'sqlite' | 'bigquery'} store @param {number} limit @param {{ token?: string, fetchImpl?: typeof fetch }} o @returns {Promise<JournalPart>} */
async function journalRowsOn(store, limit, { token, fetchImpl }) {
  /** @type {Record<string, unknown>[]} */
  const rows = [];
  const errors = [];
  let auth;
  try {
    auth = token ?? journal.readToken();
  } catch (error) {
    return { store, rows: [], errors: [said(error)] };
  }
  for (const table of JOURNAL_TABLES) {
    const sql = `SELECT * FROM \`{{project}}.{{dataset}}.${table}\` WHERE ${journal.ofRepo(null, { raw: true })} ORDER BY recorded_at DESC LIMIT ${limit}`;
    try {
      for (const row of await journal.readOnlyQuery(sql, { token: auth, fetchImpl })) rows.push({ table, ...row, recorded_at: bqIso(row.recorded_at) ?? row.recorded_at });
    } catch (error) {
      if (error instanceof journal.JournalMissing) return { store, rows: [], errors: [said(error)] };
      errors.push(`${table}: ${said(error)}`);
    }
  }
  return { store, rows: rows.sort((a, b) => String(b.recorded_at).localeCompare(String(a.recorded_at))).slice(0, limit), errors };
}

/** @param {string} command */
function ran(command) {
  const r = spawnSync('sh', ['-c', command], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout: RUN_TIMEOUT_MS });
  return { command, exit: r.status, signal: r.signal, error: r.error ? said(r.error) : null, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** @param {string} where @param {{ at: number, pattern: string }[]} hits */
const hitLines = (where, hits) => hits.map((h) => `${where}, line ${h.at}: matches the product's taboo pattern ${h.pattern}`);

/** Keeps a text's tail in its place, beside the count of the lines before it. @param {Record<string, any> | null} part @param {string} key */
function cut(part, key) {
  if (!part) return null;
  const kept = tail(part[key]);
  Object.assign(part, { [key]: kept.text, [`${key}_lines_skipped`]: kept.skipped });
  return kept;
}

/** @param {Pattern[] | null} taboo @param {Settings} settings @returns {Pattern[]} */
function patternsOf(taboo, settings) {
  try {
    return taboo ?? productTaboo({ settings }).flatMap((t) => t.patterns);
  } catch (error) {
    throw new Stop(`the product's taboo file could not be read (${said(error)}): nothing was written`);
  }
}

/** @param {string | null} log */
function readLog(log) {
  try {
    return log ? fs.readFileSync(log, 'utf8') : null;
  } catch (error) {
    throw new Stop(`--log ${log} cannot be read (${said(error)})`, 2);
  }
}

/**
 * Every place a pattern matches, by part and line; a list's line is its item's place in the bundle.
 * @param {Record<string, any>} bundle @param {Record<string, { text: string, skipped: number } | null>} kept @param {Pattern[]} patterns @returns {string[]}
 */
function tabooHits(bundle, kept, patterns) {
  /** @param {string} where @param {unknown[]} list */
  const items = (where, list) => hitLines(where, list.flatMap((item, i) => scanText(leaves(item).join('\n'), patterns).map((h) => ({ at: i + 1, pattern: h.pattern }))));
  /** @param {string} where @param {{ text: string, skipped: number } | null} part */
  const lines = (where, part) => (part ? hitLines(where, scanText(part.text, patterns).map((h) => ({ ...h, at: h.at + part.skipped }))) : []);
  const all = [
    ...items('the versions', [bundle.versions]),
    ...items('the settings', bundle.settings.entries),
    ...items('the journal rows', [...bundle.journal.rows, ...bundle.journal.errors, bundle.journal.store]),
    ...items("the log's path", bundle.log ? [bundle.log.file] : []),
    ...lines('the log', kept.log),
    ...items('the command', bundle.run ? [bundle.run.command, bundle.run.error ?? ''] : []),
    ...lines("the command's output", kept.stdout),
    ...lines("the command's error output", kept.stderr),
  ];
  return [...new Set(all)];
}

/**
 * Collects, redacts each secret's value, then scrubs and reads the product's taboo patterns; writes only when nothing hit.
 * @param {{ settings?: Settings, env?: Record<string, string | undefined>, home?: string, log?: string | null, run?: string | null, rows?: number, readJournal?: (limit: number) => Promise<JournalPart>, taboo?: Pattern[] | null, versions?: () => Record<string, unknown>, now?: Date }} [o]
 * @returns {Promise<string>} the file written
 */
export async function makeBundle({ settings = ownSettings(), env = process.env, home = env.HOME?.trim() || os.homedir(), log = null, run = null, rows = 200, readJournal = journalRows, taboo = null, versions = ownVersions, now = new Date() } = {}) {
  const redact = redactor(secretValues(settings, env));
  const mask = redactor(identityValues(settings), 'masked');
  const clean = (/** @type {string} */ text) => scrub(mask(redact(text)));
  const patterns = patternsOf(taboo, settings);
  const logText = readLog(log);
  const context = settingsContext(settings, { home });
  const told = rows ? await readJournal(rows).catch((error) => ({ store: 'unknown', rows: [], errors: [said(error)] })) : { store: 'left out (--rows 0)', rows: [], errors: [] };
  const bundle = cleaned(
    {
      about: 'a diagnostic bundle (lib/bundle.mjs, #955): made on this machine and never sent, each secret redacted',
      made_at: now.toISOString(),
      versions: versions(),
      settings: { digest: settingsDigest(context), entries: context },
      journal: told,
      log: logText == null ? null : { file: fromHome(path.resolve(String(log)), home), text: logText },
      run: run ? ran(run) : null,
    },
    clean,
  );
  const hits = tabooHits(bundle, { log: cut(bundle.log, 'text'), stdout: cut(bundle.run, 'stdout'), stderr: cut(bundle.run, 'stderr') }, patterns);
  if (hits.length) throw new Stop(`${hits.join('\n')}\nnothing was written: take that text out of what is collected, or run without it (--rows 0 leaves the journal out)`);
  const text = `${JSON.stringify(bundle, null, 1)}\n`;
  if (redact(text) !== text) throw new Stop('a secret value would have reached the bundle: nothing was written');
  const dir = stateDir(home, settings.get('deployment'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `diagnostic-bundle-${now.toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  return file;
}

/** The copy's, the plugin's (its manifest, or the enabled installation's), Node's and the platform's. */
function ownVersions() {
  const v = readVersions({ root: productRoot(), pluginRoot: givenRoot(process.env.CLAUDE_PLUGIN_ROOT) });
  return { copy: rtVersion(), plugin: v.plugin, plugin_reading: v.line, node: process.versions.node, platform: `${kernelOf()}-${process.arch} ${os.release()}` };
}

if (isMainModule(import.meta.url)) {
  const usage = `node ${systemPrefix()}lib/bundle.mjs [--log FILE] [--run "COMMAND"] [--rows N]`;
  /** @type {{ log?: string, run?: string, rows?: string }} */
  let a = {};
  try {
    ({ values: a } = parseArgs({ options: { log: { type: 'string' }, run: { type: 'string' }, rows: { type: 'string', default: '200' } } }));
  } catch (error) {
    console.error(`bundle: ${said(error)}\n${usage}`);
    process.exit(2);
  }
  const rows = Number(a.rows);
  if (!Number.isInteger(rows) || rows < 0 || rows > MAX_ROWS) {
    console.error(`bundle: --rows is a whole number from 0 (no journal) to ${MAX_ROWS}\n${usage}`);
    process.exit(2);
  }
  try {
    const file = await makeBundle({ log: a.log ?? null, run: a.run ?? null, rows });
    console.log(`bundle: ${file}\nattach it to your issue: it was made on this machine, and nothing sends it`);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    console.error(`bundle: ${error.message}`);
    process.exitCode = error.code;
  }
}
