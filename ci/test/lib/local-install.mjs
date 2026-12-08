import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TEST_REAL_HOME } from '../../../lib/settings.mjs';
import { loadSqlite } from '../../../lib/sqlite.mjs';
import { copySystem } from '../fixtures/product.mjs';

/** @typedef {{ code: number | null, out: string, err: string }} Ran */

/** A name `env` gives as null is left out. @param {string} prefix @param {{ deployment?: string, env?: Record<string, string | null> }} [o] */
export function localInstall(prefix, { deployment = 'smoke', env = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.homedir(), prefix));
  const home = path.join(root, 'home');
  const box = path.join(root, 'inbox');
  const stubLog = path.join(root, 'stub-calls');
  const journal = path.join(home, '.rational-trains', 'deployments', deployment, 'journal.db');
  // Named: this checkout's own rational-trains.env may name a deployment, which would move one process's journal.
  /** @type {Record<string, string>} */
  const ENV = { ...process.env, HOME: home, [TEST_REAL_HOME]: home, RT_DEPLOYMENT: deployment, RT_GCP_PROJECT: 'none', RT_BOARD_NUMBER: 'none', RT_INBOX: `folder:${box}`, RT_STUB_LOG: stubLog, RT_TEST_REAL_TOOLS: '' };
  for (const name of ['RT_QUALITY_OFF', 'GATE_RUNS_FILE', 'GATE_RUNS_SEND', 'XDG_CACHE_HOME']) delete ENV[name];
  for (const [name, value] of Object.entries(env)) {
    if (value == null) delete ENV[name];
    else ENV[name] = value;
  }

  /** @param {string} command @param {string} cwd @param {string[]} args @param {Record<string, string>} [extra] @returns {Promise<Ran>} */
  const run = (command, cwd, args, extra = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd, env: { ...ENV, ...extra } });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out, err }));
    });

  /** @param {string} cwd @param {string[]} args @param {Record<string, string>} [extra] */
  const node = (cwd, args, extra) => run(process.execPath, cwd, args, extra);

  /** @param {string} cwd @param {string} text @param {Record<string, string>} [extra] @returns {Promise<any>} its last stdout line */
  const script = async (cwd, text, extra) => {
    const r = await node(cwd, ['--input-type=module', '-e', text], extra);
    assert.equal(r.code, 0, r.err);
    return JSON.parse(r.out.trim().split('\n').at(-1) ?? 'null');
  };

  /** Read apart from the code under test. @param {string} sql */
  const rows = (sql) => {
    const db = new (loadSqlite().DatabaseSync)(journal, { readOnly: true });
    try {
      return db.prepare(sql).all().map((r) => ({ ...r }));
    } finally {
      db.close();
    }
  };

  return { root, home, box, stubLog, journal, env: ENV, run, node, script, rows };
}

/** @param {string} log */
export const stubCalls = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);

/** @param {string} dir @param {...string} a */
export const git = (dir, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' }).trim();

/** @param {string} primary @param {string} linked @param {string} branch */
export function linkedCheckout(primary, linked, branch) {
  fs.mkdirSync(primary, { recursive: true });
  copySystem(path.join(primary, 'rational-trains'), { tests: false });
  git(primary, 'init', '-q', '-b', 'main');
  git(primary, 'add', '-A');
  git(primary, 'commit', '-q', '-m', 'the system');
  git(primary, 'worktree', 'add', '-q', '-b', branch, linked);
}
