// @ts-check
// The status source's contract (#833): train/status/snapshot.schema.json, and the one validator its writer and readers share.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCHEMA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'train', 'status', 'snapshot.schema.json');

/** @type {Record<string, any> | undefined} */
let schema;
export const snapshotSchema = () => (schema ??= JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf8')));

/** @param {unknown} v */
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);

/**
 * The part of JSON Schema the contract uses: type, enum, minimum, properties, required, additionalProperties, items, $ref into $defs.
 * @param {unknown} value @param {Record<string, any>} [s] @param {Record<string, any>} [root] @param {string} [at]
 * @returns {string[]} one line per breach, none when it holds
 */
export function validate(value, s = snapshotSchema(), root = s, at = '$') {
  const got = typeOf(value);
  const types = [s.type ?? []].flat();
  if (types.length && !types.some((t) => t === got || (t === 'number' && got === 'integer'))) return [`${at}: ${got}, not ${types.join(' or ')}`];
  // A type beside a $ref only lets null through: `"type": ["object", "null"], "$ref": …` is a nullable object.
  if (got === 'null' && types.includes('null')) return [];
  if (s.$ref) return validate(value, root.$defs[String(s.$ref).replace('#/$defs/', '')], root, at);
  if (s.enum && !s.enum.includes(value)) return [`${at}: ${JSON.stringify(value)}, not one of ${s.enum.map((/** @type {unknown} */ e) => JSON.stringify(e)).join(', ')}`];
  if (typeof value === 'number' && s.minimum != null && value < s.minimum) return [`${at}: ${value} is below ${s.minimum}`];
  /** @type {string[]} */
  const out = [];
  if (value && got === 'object') {
    const o = /** @type {Record<string, unknown>} */ (value);
    for (const k of s.required ?? []) if (!Object.hasOwn(o, k)) out.push(`${at}.${k}: missing`);
    for (const [k, v] of Object.entries(o)) {
      const sub = s.properties?.[k] ?? s.additionalProperties;
      if (sub === false) out.push(`${at}.${k}: not in the contract`);
      else if (sub && sub !== true) out.push(...validate(v, sub, root, `${at}.${k}`));
    }
  }
  if (Array.isArray(value) && s.items) value.forEach((v, i) => out.push(...validate(v, s.items, root, `${at}[${i}]`)));
  return out;
}

/** @param {unknown} snapshot */
export const validateSnapshot = (snapshot) => validate(snapshot);
