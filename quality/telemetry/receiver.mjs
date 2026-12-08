#!/usr/bin/env node
// @ts-check
// node quality/telemetry/receiver.mjs [--port 8080] [--front mapping|worker]      serves
// node quality/telemetry/receiver.mjs --revoke <hash prefix> --project <project>  stops one token
import crypto from 'node:crypto';
import http from 'node:http';
import { parseArgs } from 'node:util';

import { config } from '../../lib/config.mjs';
import { isMainModule } from '../../lib/settings.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { appendRows, gcloudToken, metadataToken, query, writeStore } from '../journal.mjs';
import { FIELDS, normalizeTelemetry, profileOf, validateTelemetry } from '../telemetry.mjs';

/** @typedef {Record<string, any>} Row */
/** @typedef {() => string | Promise<string>} Token */

const DATASET = 'rt_telemetry';
export const INSTALLS = 'telemetry_installs';
export const CARS = 'telemetry_cars';
const LIMITS = Object.freeze({ bodyBytes: 16 * 1024, registrationsPerHour: 10, lookupsPerHour: 60, carsPerDay: 200, cacheMs: 10 * 60_000, keys: 100_000 });
const FRONTS = Object.freeze(['mapping', 'worker']);
const HOUR_MS = 3_600_000;
const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const SEMVER = new RegExp(FIELDS.fields.rt_version.pattern);
const OTHER = 'other';

class Answer extends Error {
  /** @param {number} status @param {Row} body */
  constructor(status, body) {
    super(body.error);
    this.status = status;
    this.body = body;
  }
}
/** @param {number} status @param {Row} body @returns {never} */
const refuse = (status, body) => {
  throw new Answer(status, body);
};
const UNKNOWN = { error: 'no registered token, or a revoked one' };
/** @param {string[]} fields @returns {never} */
const invalid = (fields) => refuse(400, { error: 'invalid', fields, ...(fields.includes('v') ? { supported: FIELDS.supported } : {}) });

export const sha256 = (/** @type {string} */ text) => crypto.createHash('sha256').update(text).digest('hex');

/** A full map starts again: the limits are a brake on a flood, never an account. @template V @param {Map<string, V>} map @param {string} key @param {V} value */
function put(map, key, value) {
  if (!map.has(key) && map.size >= LIMITS.keys) map.clear();
  map.set(key, value);
}

/** At most `max` takes in any `ms` per key. @param {number} max @param {number} ms @param {() => number} now */
function windowLimit(max, ms, now) {
  /** @type {Map<string, number[]>} */
  const seen = new Map();
  return (/** @type {string} */ key) => {
    const recent = (seen.get(key) ?? []).filter((t) => t > now() - ms);
    if (recent.length >= max) return false;
    put(seen, key, [...recent, now()]);
    return true;
  };
}

/** The address the front saw, never one the client chose: the hop Google's front appends to X-Forwarded-For, or the Worker's CF-Connecting-IP. @param {http.IncomingMessage} req @param {string} front */
function clientAddress(req, front) {
  if (front === 'worker') return String(req.headers['cf-connecting-ip'] ?? '');
  const hops = String(req.headers['x-forwarded-for'] ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  return hops.at(-1) ?? req.socket.remoteAddress ?? '';
}

/** A counts field as the object of its keys, as validateTelemetry reads it. @param {Row} spec @returns {Record<string, Row>} */
const fieldsOf = (spec) => (spec.type === 'counts' ? Object.fromEntries([...FIELDS.lists[spec.list], OTHER].map((k) => [k, { type: 'integer' }])) : spec.fields);

/** A valid envelope as one row: its objects' fields joined by `_`, a list kept as a list of its items. @param {Row} value @returns {Row} */
export function flatten(value, fields = FIELDS.fields, prefix = '', out = /** @type {Row} */ ({})) {
  for (const [key, spec] of Object.entries(fields)) {
    if (spec.type === 'object' || spec.type === 'counts') flatten(value[key], fieldsOf(spec), `${prefix}${key}_`, out);
    else out[`${prefix}${key}`] = spec.type === 'array' ? value[key].map((/** @type {Row} */ item) => flatten(item, spec.items.fields)) : value[key];
  }
  return out;
}

/** @param {any} body @returns {string[]} the fields that fail, never a value */
function registrationProblems(body) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) return ['body'];
  const extra = Object.keys(body).filter((k) => !['v', 'rt_version', 'os'].includes(k)).map((k) => JSON.stringify(k.slice(0, 40)));
  const supported = FIELDS.supported.includes(body.v);
  const version = body.rt_version === null || (typeof body.rt_version === 'string' && SEMVER.test(body.rt_version));
  const os = typeof body.os === 'string' && [...profileOf(supported ? body.v : FIELDS.v).lists.os, OTHER].includes(body.os);
  return [...extra, ...(supported ? [] : ['v']), ...(version ? [] : ['rt_version']), ...(os ? [] : ['os'])];
}

/** The two tables, through the journal's seam into a dataset of their own. @param {{ project: string, fetchImpl: typeof fetch, token: Token, now: () => number }} o */
function storeOf({ project, fetchImpl, token, now }) {
  const table = (/** @type {string} */ name) => `\`${project}.${DATASET}.${name}\``;
  const opts = async () => ({ token: await token(), fetchImpl, project });
  const day = () => new Date(now()).toISOString().slice(0, 10);
  /** @param {string} name @param {Row[]} rows @param {(row: Row) => string} idOf */
  const write = async (name, rows, idOf) => appendRows(name, rows, { ...(await opts()), dataset: DATASET, idOf, repo: null, version: null });
  return {
    day,
    register: (/** @type {string} */ hash, /** @type {Row} */ body) => write(INSTALLS, [{ token_hash: hash, day: day(), revoked: false, rt_version: body.rt_version, os: body.os }], (r) => `${r.token_hash}:registered`),
    revoke: (/** @type {string} */ hash) => write(INSTALLS, [{ token_hash: hash, day: day(), revoked: true, rt_version: null, os: null }], (r) => `${r.token_hash}:revoked`),
    car: (/** @type {Row} */ row, /** @type {string} */ digest) => write(CARS, [{ received_day: day(), received_at: new Date(now()).toISOString(), ...row }], () => digest),
    /** @param {string} hash */
    valid: async (hash) => {
      const [row] = await query(`SELECT COUNT(*) AS n, LOGICAL_OR(revoked) AS revoked FROM ${table(INSTALLS)} WHERE token_hash = @hash`, { ...(await opts()), params: { hash }, from: 'write' });
      return Number(row?.n) > 0 && row?.revoked !== 'true';
    },
    /** @param {string} prefix */
    matching: async (prefix) => query(`SELECT token_hash, LOGICAL_OR(revoked) AS revoked FROM ${table(INSTALLS)} WHERE STARTS_WITH(token_hash, @prefix) GROUP BY token_hash`, { ...(await opts()), params: { prefix }, from: 'write' }),
  };
}

const defaultToken = () => (process.env.K_SERVICE ? metadataToken() : gcloudToken());

/**
 * The request listener: every limit, cache and car_key lives in this instance's memory, from zero at each start.
 * @param {{ project: string, front?: string, fetchImpl?: typeof fetch, token?: Token, now?: () => number, log?: (line: string) => void }} o
 */
function receiver({ project, front = 'mapping', fetchImpl = fetch, token = defaultToken, now = Date.now, log = (line) => process.stdout.write(`${line}\n`) }) {
  if (!PROJECT.test(String(project))) throw new Error(`not a Google Cloud project: ${JSON.stringify(String(project).slice(0, 40))}`);
  if (!FRONTS.includes(front)) throw new Error(`the front is ${FRONTS.join(' or ')}, not ${JSON.stringify(String(front).slice(0, 40))}`);
  if (writeStore() !== 'bigquery') throw new Error("the receiver's tables are BigQuery's: RT_GCP_PROJECT names a project here, never none");
  const store = storeOf({ project, fetchImpl, token, now });
  const version = rtVersion();
  const registrations = windowLimit(LIMITS.registrationsPerHour, HOUR_MS, now);
  const lookups = windowLimit(LIMITS.lookupsPerHour, HOUR_MS, now);
  /** @type {Map<string, { ok: boolean, at: number }>} */
  const cache = new Map();
  /** @type {Map<string, { prs: number, digest: string }>} the most prs taken per car_key, and the digest of that export */
  const taken = new Map();
  /** @type {Map<string, number>} cars taken today per token hash */
  const today = new Map();
  let day = '';

  const bearer = (/** @type {http.IncomingMessage} */ req) => {
    const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(String(req.headers.authorization ?? ''));
    return m ? sha256(m[1]) : refuse(401, UNKNOWN);
  };
  /** @param {string} hash @param {string} address */
  const authorize = async (hash, address) => {
    const hit = cache.get(hash);
    let ok = hit && now() - hit.at < LIMITS.cacheMs ? hit.ok : null;
    if (ok == null) {
      if (!lookups(address)) refuse(429, { error: `at most ${LIMITS.lookupsPerHour} token lookups an hour from one address` });
      ok = await store.valid(hash);
      put(cache, hash, { ok, at: now() });
    }
    if (!ok) refuse(401, UNKNOWN);
  };

  /** @param {http.IncomingMessage} req @param {string} address */
  const register = async (req, address) => {
    if (!registrations(address)) refuse(429, { error: `at most ${LIMITS.registrationsPerHour} registrations an hour from one address` });
    const body = parsed(await bodyOf(req), 'body');
    const problems = registrationProblems(body);
    if (problems.length) invalid(problems);
    const token = crypto.randomBytes(32).toString('base64url');
    const hash = sha256(token);
    await store.register(hash, body);
    put(cache, hash, { ok: true, at: now() });
    return { token };
  };

  /** @param {http.IncomingMessage} req @param {string} address */
  const car = async (req, address) => {
    const hash = bearer(req);
    const text = await bodyOf(req);
    await authorize(hash, address);
    const envelope = parsed(text, 'envelope');
    const problems = validateTelemetry(envelope);
    if (problems.length) invalid([...new Set(problems.map((p) => p.slice(0, p.lastIndexOf(': '))))].slice(0, 20));
    const key = envelope.car_key;
    const prs = envelope.car.prs;
    const row = flatten(normalizeTelemetry(envelope));
    const digest = sha256(JSON.stringify(row));
    const kept = taken.get(key);
    // the daily re-export of a merged car keeps its prs and changes its bytes: rt#399
    if (kept && (prs < kept.prs || (prs === kept.prs && digest === kept.digest))) refuse(409, { error: 'this car_key is taken with more prs, or with this export' });
    if (store.day() !== day) {
      day = store.day();
      today.clear();
    }
    const count = today.get(hash) ?? 0;
    if (count >= LIMITS.carsPerDay) {
      if (count === LIMITS.carsPerDay) log(`telemetry receiver: token ${hash.slice(0, 12)} reached its ${LIMITS.carsPerDay} cars of ${day}`);
      put(today, hash, LIMITS.carsPerDay + 1);
      refuse(429, { error: `at most ${LIMITS.carsPerDay} cars a day per token` });
    }
    put(today, hash, count + 1);
    try {
      await store.car(row, digest);
    } catch (error) {
      today.set(hash, Math.max(0, (today.get(hash) ?? 1) - 1));
      throw error;
    }
    // set once stored, so a twin in flight is taken too, under the same insertId: rt#399
    if ((taken.get(key)?.prs ?? 0) <= prs) put(taken, key, { prs, digest });
    return { taken: true };
  };

  /** @param {http.IncomingMessage} req @param {string} address */
  const revoke = async (req, address) => {
    const hash = bearer(req);
    await authorize(hash, address);
    await store.revoke(hash);
    put(cache, hash, { ok: false, at: now() });
    return { revoked: true };
  };

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  const handle = async (req, res) => {
    const route = `${req.method} ${String(req.url).split('?')[0]}`;
    const address = clientAddress(req, front);
    try {
      if (route === 'GET /v1/health') return send(res, 200, { ok: true, version, supported: FIELDS.supported });
      if (route === 'POST /v1/register') return send(res, 201, await register(req, address));
      if (route === 'POST /v1/cars') return send(res, 202, await car(req, address));
      if (route === 'POST /v1/revoke') return send(res, 200, await revoke(req, address));
      return send(res, 404, { error: 'no such route' });
    } catch (error) {
      if (error instanceof Answer) return send(res, error.status, error.body);
      log(`telemetry receiver: ${route}: ${error instanceof Error ? error.message.split('\n')[0] : error}`);
      return send(res, 503, { error: 'the store did not answer: try again later' });
    }
  };
  return (/** @type {http.IncomingMessage} */ req, /** @type {http.ServerResponse} */ res) => void handle(req, res).catch((error) => log(`telemetry receiver: ${error?.message ?? error}`));
}

/** @param {http.ServerResponse} res @param {number} status @param {Row} body */
function send(res, status, body) {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...(status === 413 ? { connection: 'close' } : {}) });
  res.end(`${JSON.stringify(body)}\n`);
}

/** The body as text; past LIMITS.bodyBytes the rest is never kept. @param {http.IncomingMessage} req @returns {Promise<string>} */
function bodyOf(req) {
  const tooLarge = () => new Answer(413, { error: `a body is at most ${LIMITS.bodyBytes} bytes` });
  if (Number(req.headers['content-length']) > LIMITS.bodyBytes) return Promise.reject(tooLarge());
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    req.on('data', (/** @type {Buffer} */ chunk) => {
      size += chunk.length;
      if (size <= LIMITS.bodyBytes) return void chunks.push(chunk);
      req.removeAllListeners('data').resume();
      reject(tooLarge());
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** @param {string} text @param {string} name */
function parsed(text, name) {
  try {
    return JSON.parse(text);
  } catch {
    return refuse(400, { error: 'invalid', fields: [name] });
  }
}

/** @param {{ port?: number } & Parameters<typeof receiver>[0]} o @returns {Promise<http.Server>} */
export function serve({ port = 8080, ...o }) {
  const server = http.createServer(receiver(o));
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

const USAGE = 'usage: node quality/telemetry/receiver.mjs [--port 8080] [--front mapping|worker] | --revoke <hash prefix, 8 to 64 hex> --project <project>';

/** @param {string[]} argv @param {{ out?: (s: string) => void, err?: (s: string) => void, fetchImpl?: typeof fetch, token?: Token, now?: () => number }} [o] */
export async function main(argv, { out = (s) => process.stdout.write(s), err = (s) => process.stderr.write(s), fetchImpl = fetch, token = defaultToken, now = Date.now } = {}) {
  /** @type {{ revoke?: string, project?: string, port?: string, front?: string }} */
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { revoke: { type: 'string' }, project: { type: 'string' }, port: { type: 'string' }, front: { type: 'string' } } }));
  } catch {
    values = { project: '' };
  }
  const port = Number(values.port ?? 8080);
  if (values.revoke == null && values.project == null && Number.isInteger(port) && port >= 0 && port <= 65535) {
    const front = values.front ?? 'mapping';
    const server = await serve({ port, project: config().project, front });
    out(`telemetry receiver: listening on ${/** @type {import('node:net').AddressInfo} */ (server.address()).port} behind the ${front} front\n`);
    return null;
  }
  if (values.port != null || values.front != null || !/^[0-9a-f]{8,64}$/.test(values.revoke ?? '') || !PROJECT.test(values.project ?? '')) {
    err(`${USAGE}\n`);
    return 64;
  }
  if (writeStore() !== 'bigquery') throw new Error("the receiver's tables are BigQuery's: run --revoke where RT_GCP_PROJECT names a project, never none");
  const prefix = /** @type {string} */ (values.revoke);
  const store = storeOf({ project: /** @type {string} */ (values.project), fetchImpl, token, now });
  const rows = await store.matching(prefix);
  if (rows.length !== 1) {
    err(rows.length ? `telemetry receiver: ${prefix} begins ${rows.length} tokens' hashes: give more of it\n` : `telemetry receiver: no registered token's hash begins ${prefix}\n`);
    return 1;
  }
  if (rows[0].revoked === 'true') {
    out(`telemetry receiver: ${prefix} is revoked already\n`);
    return 0;
  }
  await store.revoke(rows[0].token_hash);
  out(`telemetry receiver: ${prefix} revoked; the running receiver refuses it once its cache drops it, within ${LIMITS.cacheMs / 60_000} minutes\n`);
  return 0;
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      if (code != null) process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`telemetry receiver: ${error instanceof Error ? error.message.split('\n')[0] : error}\n`);
      process.exitCode = 1;
    },
  );
}
