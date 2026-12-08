#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/gcloud.mjs --account   the account the system's gcloud runs as (RT_GCP_ACCOUNT), or an empty line
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { ConfigError, googleCloudOff, isMainModule, loadSettings } from './settings.mjs';
import { systemPrefix } from './system-root.mjs';

/** @typedef {{ env?: Record<string, string | undefined>, settings?: import('./settings.mjs').Settings }} Target */

export const SERVICE_ACCOUNT = /\.gserviceaccount\.com$/;

/** Where the wizard's cloud step writes the agent's key. @param {string} project @param {string} home */
export const agentKeyFile = (project, home) => path.join(home, '.config', 'gcloud', `claude-agent-${project}.json`);

/** The agent's project roles for the runtime calls the cloud step's other grants leave out, whatever RT_CAR_REVIEWERS says: a car's own line may name Gemini, and the market panel calls Vertex (#540). */
export const RUNTIME_ROLES = Object.freeze([
  { id: 'agent-run', role: 'roles/run.jobsExecutorWithOverrides', needs: ['run.jobs.runWithOverrides'], why: 'starts the Gemini review job with its brief, for any car that names Gemini' },
  { id: 'agent-run-reads', role: 'roles/run.viewer', needs: ['run.executions.get'], why: "reads the review job's execution, which its verdict waits on" },
  { id: 'agent-vertex', role: 'roles/aiplatform.user', needs: ['aiplatform.endpoints.predict'], why: 'calls Vertex for the one-request Gemini review and the market panel' },
  { id: 'agent-secrets', role: 'roles/secretmanager.viewer', needs: ['secretmanager.secrets.get'], why: "sees whether the Dependabot token's secret is there before a test build, never a value" },
]);

/** The project permissions the system's runtime calls need. */
export const RUNTIME_PERMISSIONS = Object.freeze(['bigquery.jobs.create', 'cloudbuild.builds.create', 'cloudbuild.builds.get', 'logging.logEntries.list', ...RUNTIME_ROLES.flatMap((r) => r.needs)]);

/** RT_GCP_ACCOUNT, or null: gcloud's active account. Unread with Google Cloud off. @param {Target} [t] */
export function gcloudAccount({ env = process.env, settings = loadSettings({ env }) } = {}) {
  return googleCloudOff(settings) ? null : settings.get('gcpAccount');
}

/** A gcloud child's environment: the account per process, never the operator's configuration (#523). @param {Target} [t] */
export function gcloudEnv({ env = process.env, settings = loadSettings({ env }) } = {}) {
  const account = gcloudAccount({ env, settings });
  return account ? { ...env, CLOUDSDK_CORE_ACCOUNT: account } : { ...env };
}

/** The command that signs `account` in and leaves the active account as it is. @param {string | null} account */
export function signInFix(account) {
  if (!account) return '`gcloud auth login <the account> --no-activate`, then RT_GCP_ACCOUNT=<that account> in rational-trains.env';
  if (!SERVICE_ACCOUNT.test(account)) return `\`gcloud auth login ${account} --no-activate\``;
  const project = /^claude-agent@([a-z][a-z0-9-]*)\.iam\.gserviceaccount\.com$/.exec(account)?.[1];
  return `\`gcloud auth login ${account} --cred-file=${project ? agentKeyFile(project, '~') : '<its key file>'} --no-activate\``;
}

/** The system account's access token. Never printed. @param {Target & { exec?: typeof execFileSync, timeoutMs?: number }} [o] */
export function gcloudToken({ env = process.env, settings = loadSettings({ env }), exec = execFileSync, timeoutMs = 20_000 } = {}) {
  if (googleCloudOff(settings)) throw new ConfigError('Google Cloud is off (RT_GCP_PROJECT=none): no gcloud token is asked for', 'RT_GCP_PROJECT');
  const account = settings.get('gcpAccount');
  let token = '';
  try {
    token = String(exec('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'], env: gcloudEnv({ env, settings }) })).trim();
  } catch {
  }
  if (!token) throw new Error(`gcloud gave no access token for ${account ?? "the active account (RT_GCP_ACCOUNT unset)"}: ${signInFix(account)}`);
  return token;
}

/** An access token lives an hour: a run holds one for 45 minutes at most (#1943). */
export const TOKEN_MAX_AGE_MS = 45 * 60_000;

/** @typedef {{ get: () => string, renew: () => string }} TokenHolder */

/** One run's token, asked again once it is `maxAgeMs` old, or on renew() after a 401. @param {{ token?: () => string, now?: () => number, maxAgeMs?: number }} [o] @returns {TokenHolder} */
export function tokenHolder({ token = gcloudToken, now = Date.now, maxAgeMs = TOKEN_MAX_AGE_MS } = {}) {
  /** @type {string | null} */
  let got = null;
  let at = 0;
  const renew = () => {
    got = token();
    at = now();
    return got;
  };
  return { get: () => (got == null || now() - at >= maxAgeMs ? renew() : got), renew };
}

/** A 401 as BigQuery's answer (`query: 401 …`) and storageCalls' fail (`HTTP 401`) word it. @param {unknown} reason */
export const unauthorized = (reason) => /(?::|HTTP) 401\b/.test(String(/** @type {any} */ (reason)?.message ?? reason ?? ''));

/**
 * `call` with the held token; a 401, thrown or as its answer's `error`, gets one new token and one retry, whose answer stands.
 * @template T @param {TokenHolder | (() => string)} holder @param {(token: string) => Promise<T>} call @returns {Promise<T>}
 */
export async function withToken(holder, call) {
  const h = typeof holder === 'function' ? { get: holder, renew: holder } : holder;
  try {
    const first = await call(h.get());
    if (!unauthorized(/** @type {any} */ (first)?.error)) return first;
  } catch (error) {
    if (!unauthorized(error)) throw error;
  }
  return call(h.renew());
}

/** Cloud Storage JSON calls on one held token, asked again as tokenHolder() says and once on a 401. @param {{ token?: () => string, fetchImpl?: typeof fetch, timeoutMs?: number, now?: () => number }} [o] */
export function storageCalls({ token = gcloudToken, fetchImpl = fetch, timeoutMs = 15_000, now = Date.now } = {}) {
  const held = tokenHolder({ token, now });
  /** @param {string} url @param {RequestInit} init @param {string} auth */
  const send = (url, init, auth) => fetchImpl(url, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${auth}` }, signal: AbortSignal.timeout(timeoutMs) });
  /** @param {string} url @param {RequestInit} [init] */
  const call = async (url, init = {}) => {
    const res = await send(url, init, held.get());
    return res.status === 401 ? send(url, init, held.renew()) : res;
  };
  /** @param {Response} res @param {string} what @returns {Promise<never>} */
  const fail = async (res, what) => {
    const text = await res.text().catch(() => '');
    throw new Error(`${what}: HTTP ${res.status}${text ? ` ${text.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`);
  };
  return { call, fail };
}

if (isMainModule(import.meta.url)) {
  if (process.argv[2] !== '--account') {
    console.error(`usage: node ${systemPrefix()}lib/gcloud.mjs --account`);
    process.exitCode = 64;
  } else {
    try {
      process.stdout.write(`${gcloudAccount() ?? ''}\n`);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      console.error(`gcloud: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
