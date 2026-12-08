// @ts-check
// A process's settings as an envelope carries them (lib/result-file.mjs's Setting), their digest and their
// settings_snapshots rows (#938). A secret is set or unset, never its value; computing them runs no probe.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ownSettings, REGISTRY, stateFolder } from './settings.mjs';

/** @import { Settings } from './settings.mjs' */
/** @typedef {{ key: string, level: string, source: string, value: string | number | boolean | null } | { key: string, level: string, source: string, set: boolean }} Setting */
/** @typedef {{ digest: string, key: string, variable: string | null, level: string, source: string, value: string | null, secret_set: boolean | null, recorded_at: string }} SnapshotRow */

export const SNAPSHOT_TABLE = 'settings_snapshots';
const DIGEST_FILE = 'settings-digest.json';
export const NO_LEVEL = 'none';
export const UNSET = 'unset';
export const UNKNOWN = 'unknown: probe not attempted';

const SECRET_KEYS = new Set(REGISTRY.filter((e) => e.secret).map((e) => e.key));

/** @param {Setting} a @param {Setting} b */
const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** @param {Setting} e */
const isSecret = (e) => Object.hasOwn(e, 'set') || SECRET_KEYS.has(e.key);

/** @param {string} file @param {string | null} home */
const fromHome = (file, home) => (home && (file === home || file.startsWith(`${home}${path.sep}`)) ? `~${file.slice(home.length)}` : file);

const homeOf = () => process.env.HOME?.trim() || os.homedir();

/** Up to the last `@` before the first `/`: a password may hold an unencoded `#` or `?` (#1013). */
const USERINFO = /^(https?:\/\/)[^/\s]*@/i;

/** An http(s) value without its user and password: a URL's credential never reaches the digest or a snapshot. @param {string | number | boolean | null} value */
const withoutUserinfo = (value) => (typeof value === 'string' ? value.replace(USERINFO, '$1') : value);

/** @param {import('./settings.mjs').Found | null | undefined} found @param {string | null} home */
const sourceOf = (found, home) => {
  if (found === undefined) return UNKNOWN;
  if (!found) return UNSET;
  if (found.level === 'env') return 'environment';
  return found.file ? fromHome(found.file, home) : found.text;
};

/**
 * Every key that has a value, every secret and every key a probe can fill, sorted by key.
 * @param {Settings} [settings] the loader the process resolved through, whose probes are read and never run
 * @param {{ home?: string | null }} [o]
 * @returns {Setting[]}
 */
export function settingsContext(settings = ownSettings(), { home = homeOf() } = {}) {
  const root = home ? path.resolve(home) : null;
  /** @type {Setting[]} */
  const context = [];
  for (const entry of settings.registry) {
    const found = settings.known(entry.key);
    if (found === null && !entry.secret && !entry.probe) continue;
    const [level, source] = [found?.level ?? NO_LEVEL, sourceOf(found, root)];
    context.push(entry.secret ? { key: entry.key, level, source, set: Boolean(found) } : { key: entry.key, level, source, value: withoutUserinfo(found?.value ?? null) });
  }
  return context.sort(byKey);
}

/** sha256 of the sorted context, 16 hex characters; a secret's entry gives only whether it is set. @param {readonly Setting[]} context @returns {string} */
export function settingsDigest(context) {
  const lines = [...context].sort(byKey).map((e) => {
    const set = 'set' in e ? e.set : 'value' in e && e.value != null;
    return [e.key, e.level, e.source, isSecret(e) ? { set: Boolean(set) } : { value: 'value' in e ? e.value : null }];
  });
  return createHash('sha256').update(JSON.stringify(lines)).digest('hex').slice(0, 16);
}

/** @param {readonly Setting[]} context @param {string} digest @param {{ recordedAt?: string, registry?: Settings['registry'] }} [o] @returns {SnapshotRow[]} */
export function snapshotRows(context, digest, { recordedAt = new Date().toISOString(), registry = REGISTRY } = {}) {
  const variables = new Map(registry.map((e) => [e.key, e.variable]));
  return context.map((e) => {
    const secret = isSecret(e);
    const value = !secret && 'value' in e && e.value != null ? String(e.value) : null;
    return { digest, key: e.key, variable: variables.get(e.key) ?? null, level: e.level, source: e.source, value, secret_set: secret ? Boolean('set' in e && e.set) : null, recorded_at: recordedAt };
  });
}

const KEEP = 1000;

/** @param {Settings} settings @param {string | null} home */
const digestFile = (settings, home) => path.join(stateFolder(home ?? homeOf(), settings.get('deployment')), DIGEST_FILE);

/**
 * The digests whose whole snapshot landed, each under its destination (a journal and the repo its rows carry), kept
 * across processes: settings that alternate never write a digest twice (#1333). `add` only once the rows are in.
 * @param {{ file?: string }} [o]
 */
export function landedDigests({ file = digestFile(ownSettings(), homeOf()) } = {}) {
  /** @returns {Record<string, string>} */
  const read = () => {
    try {
      const landed = JSON.parse(fs.readFileSync(file, 'utf8'))?.landed;
      return landed && typeof landed === 'object' ? landed : {};
    } catch {
      return {};
    }
  };
  const key = (/** @type {string} */ where, /** @type {string} */ digest) => `${where} ${digest}`;
  return {
    /** @param {string} where @param {string} digest */
    has: (where, digest) => Object.hasOwn(read(), key(where, digest)),
    /** @param {string} where @param {readonly string[]} digests */
    add: (where, digests, at = new Date().toISOString()) => {
      const all = { ...read(), ...Object.fromEntries(digests.map((d) => [key(where, d), at])) };
      const newest = Object.entries(all).sort(([, a], [, b]) => (a < b ? 1 : a > b ? -1 : 0)).slice(0, KEEP);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const part = `${file}.${process.pid}`;
      fs.writeFileSync(part, `${JSON.stringify({ landed: Object.fromEntries(newest) })}\n`);
      fs.renameSync(part, file);
    },
  };
}

/**
 * The snapshot to write when the settings' digest has not landed at `where`, else null; `landed()` records it,
 * called only once the rows are in. `context` is the one the process's rows were stamped from (#1020), else read now.
 * @param {{ settings?: Settings, home?: string | null, file?: string, now?: () => Date, context?: readonly Setting[] | null, where?: string }} [o]
 */
export function dueSnapshot({ settings = ownSettings(), home = homeOf(), file, now = () => new Date(), context: given = null, where = '' } = {}) {
  const context = given ?? settingsContext(settings, { home });
  const digest = settingsDigest(context);
  const kept = landedDigests({ file: file ?? digestFile(settings, home) });
  if (kept.has(where, digest)) return null;
  const at = now().toISOString();
  return {
    digest,
    rows: snapshotRows(context, digest, { recordedAt: at, registry: settings.registry }),
    landed: () => kept.add(where, [digest], at),
  };
}
