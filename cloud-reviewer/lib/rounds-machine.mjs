// @ts-check
// #1745: the review rounds' import and activation as the activation's machine step, `car-report.mjs --machine-rounds`.
import { fileURLToPath } from 'node:url';

import { qualityOff } from '../../quality/record.mjs';
import { activateCommand, reconcileRounds } from './round-loader.mjs';
import { importOnce } from './rounds-import.mjs';

const REPORT = fileURLToPath(new URL('../car-report.mjs', import.meta.url));

/** @typedef {{ done: boolean, error?: string, imported?: number[], kept?: number[], failed?: (number | string)[] }} Imported */

/**
 * This host's import while none is recorded, its rounds files reconciled with the journal (#1794), then the activation
 * while none is recorded; never throws.
 * @param {{ importImpl?: (o: { env: NodeJS.ProcessEnv, warn: (line: string) => void }) => Promise<Imported>, reconcileImpl?: () => Promise<{ written: number[], failed: string[] }>, activateImpl?: typeof activateCommand, env?: NodeJS.ProcessEnv }} [o]
 * @returns {Promise<{ did: string[], left: string[] }>}
 */
export async function machineRounds({ importImpl = importOnce, reconcileImpl = reconcileRounds, activateImpl = activateCommand, env = process.env } = {}) {
  if (qualityOff(env)) return { did: ["the review rounds' import and activation: not run, the journal is off here (RT_QUALITY_OFF=1)"], left: [] };
  const again = (/** @type {string} */ flag) => `the next machine step tries again, or node ${REPORT} ${flag} once it is fixed`;
  const got = await importImpl({ env, warn: () => {} });
  if (!got.done) {
    const failed = (got.failed ?? []).map((pr) => (typeof pr === 'number' ? `PR #${pr}'s rounds file` : pr));
    return { did: [], left: [`the review rounds' import: ${got.error ?? `none recorded, ${failed.join(', ')} not imported`}; ${again('--import-rounds')}`] };
  }
  const did = [`the review rounds' import: ${got.imported ? `${got.imported.length} PR(s) imported, ${got.kept?.length ?? 0} already in the journal or empty` : 'recorded for this host already'}`];
  let mended;
  try {
    mended = await reconcileImpl();
  } catch (error) {
    mended = { written: [], failed: [String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)] };
  }
  if (mended.failed.length) return { did, left: [`the review rounds' reconciliation: ${mended.failed.join('; ')}; ${again('--machine-rounds')}`] };
  if (mended.written.length) did.push(`the review rounds' reconciliation: ${mended.written.map((pr) => `PR #${pr}`).join(', ')}: a round of the rounds file the journal lacked, written to it`);
  /** @type {string[]} */
  const said = [];
  const code = await activateImpl({ env, once: true, say: (line) => said.push(line) });
  const line = String(said.at(-1) ?? `exit ${code}`).replace(/^(?:OK|FAIL)\s+review rounds: /, '');
  return code === 0 ? { did: [...did, `the review rounds' activation: ${line}`], left: [] } : { did, left: [`the review rounds' activation: ${line}; ${again('--activate-rounds')}`] };
}

/** machineRounds as one JSON line, update-migrate.mjs's to read; 0 with nothing left. @param {Parameters<typeof machineRounds>[0] & { write?: (line: string) => void }} [o] */
export async function machineRoundsCommand({ write = (line) => process.stdout.write(`${line}\n`), ...o } = {}) {
  const r = await machineRounds(o);
  write(JSON.stringify({ ok: !r.left.length, ...r }));
  return r.left.length ? 1 : 0;
}
