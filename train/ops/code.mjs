// @ts-check
// Only node: builtins: the server reads it before the product's settings are settled.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** @typedef {{ version: string | null, code: string | null }} Code */

/**
 * What a copy's Factory Center runs: its VERSION and a hash of every file under its train/ops/ (#1862). Null where unread.
 * @param {string} system @returns {Code}
 */
export function codeOf(system) {
  let version = null;
  try {
    version = fs.readFileSync(path.join(system, 'VERSION'), 'utf8').trim() || null;
  } catch {
    version = null;
  }
  const ops = path.join(system, 'train', 'ops');
  try {
    const files = fs.readdirSync(ops, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort();
    const hash = crypto.createHash('sha256');
    for (const file of files) hash.update(`${path.relative(ops, file)}\0`).update(fs.readFileSync(file)).update('\0');
    return { version, code: hash.digest('hex').slice(0, 16) };
  } catch {
    return { version, code: null };
  }
}

/** @param {Code} c */
export const codeLabel = (c) => `${c.version ?? 'no version'} (${c.code ?? 'no code read'})`;
