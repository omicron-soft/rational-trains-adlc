// @ts-check
// The product's .rational/paths.json (lib/seams/paths.schema.json): its path classes and comment syntaxes, beside the
// factory's own.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { productRoot, systemRoot } from './system-root.mjs';

const PATHS_FILE ='.rational/paths.json';
const TABLE = JSON.parse(fs.readFileSync(path.join(systemRoot(), 'lib', 'seams', 'paths.schema.json'), 'utf8')).$defs.paths.properties;
/** @type {readonly string[]} */
export const CLASSES = Object.freeze(Object.keys(TABLE).filter((k) => k !== 'comments'));

/** @typedef {{ classes: Record<string, RegExp[]>, comments: Array<readonly [RegExp, RegExp]> }} ProductPaths */

/** @type {ProductPaths} */
export const NO_PATHS = Object.freeze({ classes: Object.fromEntries(CLASSES.map((c) => [c, []])), comments: [] });

/** @param {unknown} v @returns {unknown[]} */
const listOf = (v) => (Array.isArray(v) ? v : []);

/** @param {unknown} text @param {string} at @param {string[]} problems @returns {RegExp} */
function pattern(text, at, problems) {
  if (typeof text !== 'string' || !text) problems.push(`${at}: not a non-empty string`);
  else
    try {
      return new RegExp(text, 'u'); // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- the product's own table, read at the base commit where a review reads it
    } catch (error) {
      problems.push(`${at}: ${error instanceof Error ? error.message : error}`);
    }
  return /(?!)/;
}

/**
 * A wrong entry throws, every problem named: a class mistyped never reads as an empty one.
 * @param {string} text @param {string} from where it was read @returns {ProductPaths}
 */
export function parsePaths(text, from) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    throw new Error(`${from} is not JSON: ${error instanceof Error ? error.message : error}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${from}: not an object (lib/seams/paths.schema.json)`);
  /** @type {string[]} */
  const problems = [];
  for (const [key, value] of Object.entries(doc)) {
    if (!Object.hasOwn(TABLE, key)) problems.push(`$.${key}: not in the contract`);
    else if (!Array.isArray(value)) problems.push(`$.${key}: not an array`);
  }
  const classes = Object.fromEntries(CLASSES.map((c) => [c, listOf(doc[c]).map((p, i) => pattern(p, `$.${c}[${i}]`, problems))]));
  const comments = listOf(doc.comments).map((entry, i) => {
    const e = /** @type {Record<string, unknown>} */ (entry && typeof entry === 'object' ? entry : {});
    for (const key of Object.keys(e)) if (key !== 'files' && key !== 'start') problems.push(`$.comments[${i}].${key}: not in the contract`);
    return /** @type {const} */ ([pattern(e.files, `$.comments[${i}].files`, problems), pattern(e.start, `$.comments[${i}].start`, problems)]);
  });
  if (problems.length) throw new Error(`${from} does not hold lib/seams/paths.schema.json: ${problems.join('; ')}`);
  return { classes, comments };
}

/** @param {(spec: string) => string | null} show `<ref>:<path>`'s text, null where the commit has none @param {string} ref @returns {ProductPaths} */
export function pathsOf(show, ref) {
  const text = show(`${ref}:${PATHS_FILE}`);
  return text == null ? NO_PATHS : parsePaths(text, `${PATHS_FILE} at ${ref}`);
}

/** The file as the commit `ref` of `repo` has it; none there is no extension. @param {string} repo @param {string} ref @returns {ProductPaths} */
export function pathsAt(repo, ref) {
  return pathsOf((spec) => {
    const shown = spawnSync('git', ['-C', repo, 'show', spec], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (shown.status === 0) return shown.stdout;
    if (spawnSync('git', ['-C', repo, 'cat-file', '-e', spec]).status !== 0) return null;
    throw new Error(`${PATHS_FILE} at ${ref} cannot be read: ${shown.stderr.trim().slice(0, 200)}`);
  }, ref);
}

/** @param {string} [root] @returns {ProductPaths} the working tree's file */
export function pathsIn(root = productRoot()) {
  const file = path.join(root, PATHS_FILE);
  return fs.existsSync(file) ? parsePaths(fs.readFileSync(file, 'utf8'), PATHS_FILE) : NO_PATHS;
}
