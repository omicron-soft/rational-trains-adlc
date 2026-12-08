// @ts-check
// The backlog's density on the Ambulance's decision list (#1483): open items per code lines, the audits' brake.
import fs from 'node:fs';
import path from 'node:path';

import { sizeClass, sizeClasses } from '../quality/pr-size.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { REPO_ROOT } from '../lib/product.mjs';
import { treeFiles } from '../lib/boundary.mjs';

/** @typedef {{ items: number, lines: number, per: number, over: boolean }} Density */

const LINES_PER_ITEM = 500;

/** @param {(key: string) => string | null | undefined} [get] @returns {number} */
export const linesPerItem = (get = (key) => loadSettings().get(key)) => Number(get('ambulanceLinesPerItem') ?? LINES_PER_ITEM);

/** @param {string} text */
const nonBlank = (text) => (text.includes('\0') ? 0 : text.split('\n').filter((l) => l.trim()).length);

/** The files git tracks or would (treeFiles) that sizeClass calls code; a binary file counts none, as it has no patch in a car's size. */
export function codeLines(root = REPO_ROOT, classes = sizeClasses()) {
  let lines = 0;
  for (const f of treeFiles(root)) {
    if (sizeClass(f, classes) !== 'code') continue;
    const at = path.join(root, f);
    if (fs.existsSync(at) && fs.statSync(at).isFile()) lines += nonBlank(fs.readFileSync(at, 'utf8'));
  }
  return lines;
}

/** @type {number | undefined} */
let product;
/** Counted once a run: apply writes the list again after every step. */
const productLines = () => (product ??= codeLines());

/** @param {{ items: number, lines: number, per: number }} d @returns {Density} */
export const density = ({ items, lines, per }) => ({ items, lines, per, over: items > lines / per });

/** @param {Array<{ items: unknown[] }>} sections @param {{ lines?: number, per?: number }} [given] */
export const densityOf = (sections, { lines = productLines(), per = linesPerItem() } = {}) => density({ items: sections.reduce((n, s) => n + s.items.length, 0), lines, per });

const n = (/** @type {number} */ x) => x.toLocaleString('en-US');

/** @param {Density} d */
export function densityLine({ items, lines, per, over }) {
  const each = items ? `, 1 per ${n(Math.round(lines / items))}` : '';
  const verdict = over ? 'over, so the audits that find new work do not run' : 'at or under, so the audits run';
  return `**Backlog density:** ${n(items)} ${items === 1 ? 'item' : 'items'} over ${n(lines)} code lines${each} (the audits' threshold: 1 per ${n(per)}, RT_AMBULANCE_LINES_PER_ITEM): ${verdict}`;
}

/** None without a density, as renderList's callers before #1483. @param {Density | undefined} d */
export const densityLines = (d) => (d ? [densityLine(d)] : []);
