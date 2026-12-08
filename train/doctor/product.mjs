// @ts-check
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { doctorDeclarations, invokeDoctor } from '../../ci/static/registry.mjs';
import { grantedEnv } from '../../lib/seams/validate.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

/** @typedef {import('./core.mjs').Io} Io @typedef {import('./core.mjs').Check} Check @typedef {import('./core.mjs').Result} Result */
/** @typedef {ReturnType<typeof doctorDeclarations>[number]} Declared */

const LIMIT_MS = 30_000;
/** Its result's states that print nothing: not this machine's, or switched off by the product. */
const SILENT = Object.freeze(['not-applicable', 'absent', 'disabled']);

const why = (/** @type {unknown} */ error) => (error instanceof Error ? error.message : String(error));

/** @param {Io} io @returns {{ commit: string, tree: string } | null} the checkout's commit, the invocation's source */
function sourceOf(io) {
  const r = io.run('git', ['-C', io.checkout, 'rev-parse', 'HEAD', 'HEAD^{tree}']);
  const [commit, tree] = r.stdout.trim().split('\n');
  return r.status === 0 && commit && tree ? { commit, tree } : null;
}

/**
 * Runs in a process of its own, in the checkout, with only what its declaration grants (#462), its output to files in `work`,
 * so a child it leaves behind holds no pipe of ours. @param {Io} io @param {Record<string, string>} granted @param {string} work @param {number} limitMs
 */
const runner = (io, granted, work, limitMs) => (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {{ env: Record<string, string> }} */ { env }) => {
  const err = path.join(work, 'stderr');
  const fd = fs.openSync(err, 'w');
  let r;
  try {
    r = spawnSync(cmd, args, { cwd: io.checkout, env: { ...granted, ...env }, timeout: limitMs, killSignal: 'SIGKILL', stdio: ['ignore', 'ignore', fd] });
  } finally {
    fs.closeSync(fd);
  }
  const code = /** @type {NodeJS.ErrnoException | undefined} */ (r.error)?.code;
  if (code === 'ETIMEDOUT') throw new Error(`it ran past its limit of ${Math.round(limitMs / 1000)} s`);
  if (r.error) throw new Error(`${cmd} could not start (${code ?? r.error.message})`);
  return { code: r.status, signal: r.signal, stderr: fs.readFileSync(err, 'utf8').slice(-2000) };
};

/** @param {Io} io @param {Declared} d @param {number} limitMs @returns {Result | null} */
function ran(io, d, limitMs) {
  const didNot = (/** @type {string} */ reason) => ({ level: /** @type {const} */ ('fail'), found: `the product's check ${d.id} did not run: ${reason}`, fix: d.file, required: true });
  if (!d.declaration) return didNot(String(d.refused));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-doctor-'));
  try {
    const granted = grantedEnv(d.declaration.invoke, { dir: path.join(work, 'secrets'), from: io.env });
    const result = invokeDoctor(d.at, { run: runner(io, granted, work, limitMs), tmp: work, source: sourceOf(io) });
    if (SILENT.includes(result.state)) return null;
    if (result.state === 'passed') return { level: 'ok', found: result.payload.found };
    if (result.state === 'failed') return { level: 'fail', found: result.payload.found, fix: d.declaration.spec.fix };
    return didNot(`it says ${result.state}: ${result.reason ?? 'no reason given'}`);
  } catch (error) {
    return didNot(why(error));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The product's declared checks (`RT_STATIC_ADAPTERS`/doctor/), each run by the command profile, never imported (#1506).
 * A failed one is a FAIL only when required and enforced; one that did not run is always a FAIL.
 * @param {Io} io @param {{ limitMs?: number }} [o] @returns {Check[]}
 */
export function productChecks(io, { limitMs = LIMIT_MS } = {}) {
  let declared;
  try {
    declared = doctorDeclarations({ root: io.checkout, settings: io.settings() });
  } catch (error) {
    const found = `they could not be read: ${why(error)}`;
    return [{ id: 'product', label: "the product's checks", required: true, platforms: ['any'], source: 'product', run: () => ({ level: 'fail', found, fix: `node ${systemPrefix()}lib/config.mjs --check` }) }];
  }
  return declared.map((d) => {
    const spec = d.declaration?.spec;
    const required = spec ? spec.required && d.declaration?.enforcement === 'enforce' : true;
    return { id: `product.${d.id}`, label: spec?.label ?? `the product's check ${d.id}`, required, platforms: spec?.platforms ?? ['any'], source: 'product', run: (/** @type {Io} */ at) => ran(at, d, limitMs) };
  });
}
