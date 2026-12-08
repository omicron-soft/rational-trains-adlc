import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readSwitch } from '../lib/env-names.mjs';
import { reason } from './signal-post.mjs';

const GATE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'gate.sh');
const LEDGER = path.join(path.dirname(fileURLToPath(import.meta.url)), '../quality/migration-ledger.mjs');
const LEDGER_ENVS = ['prod', 'dev'];

/** An environment that answered with an error, or is missing, throws: an unreadable ledger is never a clean one. */
export function pendingMigrations(answer) {
  if (answer?.off) return { off: true };
  const missing = {};
  const errors = [];
  for (const env of LEDGER_ENVS) {
    const e = answer?.envs?.[env];
    if (!e) errors.push(`${env}: no answer`);
    else if (e.error) errors.push(`${env}: ${e.error}`);
    else if (!Array.isArray(e.missing)) errors.push(`${env}: no list of files`);
    else missing[env] = e.missing.map(String);
  }
  if (errors.length) throw new Error(errors.join('; '));
  return { missing };
}

export const pendingText = ({ missing }) =>
  LEDGER_ENVS.filter((env) => missing[env]?.length)
    .map((env) => `${env === 'prod' ? 'production' : env}: ${missing[env].join(', ')}`)
    .join('; ');

/** Throws on anything it cannot read: the condition is then red, never clean. RT_LEDGER_OFF=1 reads nothing. */
export function readLedger({ spawn = spawnSync, script = LEDGER, env = process.env } = {}) {
  if (readSwitch('LEDGER_OFF', env) === '1') return { off: true };
  // Two reads of up to 30 s each, with room.
  const r = spawn(process.execPath, [script, '--json'], { encoding: 'utf8', timeout: 90_000, env });
  const line = String(r.stdout ?? '').trim().split('\n').at(-1) ?? '';
  try {
    return JSON.parse(line);
  } catch {
    const err = String(r.stderr ?? '').trim().split('\n')[0];
    throw new Error(`migration-ledger.mjs gave no answer (exit ${r.status ?? r.signal}${err ? `: ${err.slice(0, 120)}` : ''})`);
  }
}

/**
 * `weeklyIgnored` sets GATE_WEEKLY_RESERVE_PCT=0 for this call only.
 * @param {{ spawn?: Function, script?: string, weeklyIgnored?: boolean, account?: string | null, env?: NodeJS.ProcessEnv }} [o]
 */
export function runGate({ spawn = spawnSync, script = GATE, weeklyIgnored = false, account = null, env = process.env } = {}) {
  // The verdict is the GATE: line, never the exit status: a GO cut off by the timeout is a GO.
  const r = spawn('bash', [script, '--check', ...(account ? ['--account', account] : [])], { encoding: 'utf8', timeout: 150_000, env: { ...env, GATE_SOURCE: 'signal', ...(weeklyIgnored ? { GATE_WEEKLY_RESERVE_PCT: '0' } : {}) } });
  const out = String(r.stdout ?? '');
  const verdict = out.match(/^GATE: (GO|WAIT|STOP)(?: \((.*)\))?$/m);
  if (verdict?.[1] === 'GO') return { go: true, text: 'GO', out };
  return { go: false, text: verdict ? `${verdict[1]} (${verdict[2] ?? 'no reason given'})` : `nothing readable (exit ${r.status ?? r.signal})`, out };
}

/**
 * Kept per reading, so a train never gets an answer given to one that reads the other way; a throw is never GO.
 * @param {(o: { weeklyIgnored: boolean, account?: string }) => { go: boolean, text: string }} gate
 * @returns {(weeklyIgnored: boolean, account: string | null) => { go: boolean, text: string }}
 */
export function gateOnce(gate) {
  const gated = new Map();
  return (weeklyIgnored, account) => {
    const key = `${weeklyIgnored}:${account ?? ''}`;
    if (!gated.has(key)) {
      try {
        gated.set(key, gate({ weeklyIgnored, ...(account ? { account } : {}) }));
      } catch (error) {
        gated.set(key, { go: false, text: `unreadable (${reason(error)})` });
      }
    }
    return gated.get(key);
  };
}
