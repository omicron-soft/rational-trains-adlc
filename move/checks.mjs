// @ts-check
// The rehearsal's readings of the extracted tree, pure: paths left behind that kept files name, and gitleaks' findings.
import path from 'node:path';

import { foldersOf } from './paths.mjs';

/** Worst first: an import fails when run, code fails or reads nothing, a link is dead, a fixture is a sample, text is stale. */
export const KINDS = Object.freeze(['import', 'code', 'link', 'fixture', 'text']);

/** A test's file: its samples are fixtures, its imports are real. */
const TEST = /(?:^|\/)test\/|\.test\.[cm]?js$/;

const CODE = /\.(?:[cm]?[jt]sx?|sh|ya?ml|toml|conf|sql|py)$|(?:^|\/)Dockerfile$/;
const MARKDOWN = /\.md$/;
const PATHLIKE = /(?:\.{1,2}\/)*[\w@.-]+(?:\/[\w@.-]+)+\/?/g;
const MD_LINK = /\]\(\s*<?([^)\s#>]+)/g;
const IMPORT_LINE = /\bimport\b[^'"`]*['"`]|\bfrom\s+['"`]|\brequire\(\s*['"`]|\bimport\(\s*['"`]/;
/** Up to the quote opening the path, line breaks included: `await import(` with the path on the next line. */
const IMPORT_OPENS = /\b(?:import|require)\s*\(\s*(['"`])|\bfrom\s+(['"`])|\bimport\s+(['"`])/g;

const importQuotes = (text) => new Set([...text.matchAll(IMPORT_OPENS)].map((m) => /** @type {number} */ (m.index) + m[0].length - 1));
const COMMENT_LINE = /^\s*(?:\/\/|#|\*|\/\*|--)/;

/** @typedef {{ file: string, line: number, kind: string, target: string, text: string, coveredBy?: string, followUp?: number }} Break */
/** @typedef {{ path: string, phrase?: string, kind: string, imports?: false, followUp?: number }} DryEntry */

/** null when it climbs out of the root. */
function normal(p) {
  const n = path.posix.normalize(p.replace(/^\.\//, ''));
  return n.startsWith('../') || n === '..' || n.startsWith('/') ? null : n;
}

/**
 * What the extracted tree names and no longer has; a folder that keeps some of its files still resolves.
 * @param {{ kept: string[], tree: string[], read: (file: string) => string | null }} input read: null for a binary
 * @returns {Break[]}
 */
export function breaks({ kept, tree, read }) {
  const keptSet = new Set(kept);
  const keptDirs = foldersOf(kept);
  const left = new Set(tree.filter((f) => !keptSet.has(f)));
  const leftDirs = new Set([...foldersOf([...left])].filter((d) => !keptDirs.has(d)));
  const leftBehind = (candidates) => {
    const names = candidates.filter(Boolean).map((c) => /** @type {string} */ (c).replace(/\/$/, ''));
    if (names.some((n) => keptSet.has(n) || keptDirs.has(`${n}/`))) return null;
    return names.find((n) => left.has(n) || leftDirs.has(`${n}/`)) ?? null;
  };
  const out = [];
  for (const file of kept) {
    const text = read(file);
    if (text == null) continue;
    const dir = path.posix.dirname(file);
    const code = CODE.test(file);
    const quotes = code ? importQuotes(text) : new Set();
    let lineStart = 0;
    text.split('\n').forEach((line, i) => {
      const start = lineStart;
      lineStart += line.length + 1;
      const seen = new Set();
      const add = (kind, target) => {
        if (seen.has(target)) return;
        seen.add(target);
        out.push({ file, line: i + 1, kind, target, text: line.trim().slice(0, 300) });
      };
      if (MARKDOWN.test(file)) {
        for (const m of line.matchAll(MD_LINK)) {
          if (/^[a-z][\w+.-]*:/i.test(m[1])) continue; // a URL, mailto:, …
          const target = leftBehind([normal(path.posix.join(dir, m[1]))]);
          if (target) add('link', target);
        }
      }
      // A trailing ` // …` is a comment, as the dry check reads it.
      const codeEnd = line.replace(/\s\/\/\s.*$/, '').length;
      for (const m of line.matchAll(PATHLIKE)) {
        const token = m[0].replace(/\.+$/, ''); // a sentence's full stop is not part of the path
        const relative = token.startsWith('./') || token.startsWith('../');
        const target = leftBehind(relative ? [normal(path.posix.join(dir, token))] : [normal(token), normal(path.posix.join(dir, token))]);
        if (!target) continue;
        const prose = !code || COMMENT_LINE.test(line) || /** @type {number} */ (m.index) >= codeEnd;
        const imported = IMPORT_LINE.test(line) || quotes.has(start + /** @type {number} */ (m.index) - 1);
        const kind = prose ? 'text' : relative && imported ? 'import' : TEST.test(file) ? 'fixture' : 'code';
        add(kind, target);
      }
    });
  }
  return out;
}

/** As the dry check reads its allowlist. */
const covers = (e, b) => (e.path.endsWith('/') ? b.file.startsWith(e.path) : b.file === e.path) && (!e.phrase || b.text.includes(e.phrase)) && !(b.kind === 'import' && e.imports === false);

/**
 * Each break with the dry-check entry covering it: one naming an issue first, then a file's before a folder's.
 * @param {Break[]} list
 * @param {DryEntry[]} allowed
 * @returns {Break[]}
 */
export function filed(list, allowed) {
  const order = [...allowed].sort((a, b) => Number(Boolean(b.followUp)) - Number(Boolean(a.followUp)) || Number(a.path.endsWith('/')) - Number(b.path.endsWith('/')));
  return list.map((b) => {
    const e = order.find((x) => covers(x, b));
    return e ? { ...b, coveredBy: e.kind, ...(e.followUp ? { followUp: e.followUp } : {}) } : b;
  });
}

export const filedAs = (b) => (b.followUp ? `#${b.followUp} (${b.coveredBy})` : b.coveredBy ? `${b.coveredBy} (dry check)` : 'not filed');

/** One row per target and account, worst kind first. @param {Break[]} list */
export function breaksByTarget(list) {
  /** @type {Map<string, { target: string, kind: string, filed: string, files: Set<string>, count: number }>} */
  const rows = new Map();
  for (const b of list) {
    const key = `${b.target}\t${filedAs(b)}`;
    const row = rows.get(key) ?? { target: b.target, kind: b.kind, filed: filedAs(b), files: new Set(), count: 0 };
    if (KINDS.indexOf(b.kind) < KINDS.indexOf(row.kind)) row.kind = b.kind;
    row.files.add(b.file);
    row.count += 1;
    rows.set(key, row);
  }
  return [...rows.values()]
    .map((r) => ({ target: r.target, kind: r.kind, filed: r.filed, files: [...r.files].sort(), count: r.count }))
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || Number(a.filed !== 'not filed') - Number(b.filed !== 'not filed') || b.count - a.count || a.target.localeCompare(b.target));
}

/**
 * gitleaks' JSON report as findings, no value; one unredacted finding refuses the report, so none is ever printed.
 * @param {string} json
 * @returns {{ rule: string, file: string, commit: string, line: number, fingerprint: string }[]}
 */
export function leaksOf(json) {
  const list = JSON.parse(String(json || '[]'));
  if (!Array.isArray(list)) throw new Error('gitleaks: the report is not a list');
  return list.map((f, i) => {
    if (f?.Secret !== 'REDACTED') throw new Error(`gitleaks: finding ${i} is not redacted, so the report is not read`);
    return { rule: String(f.RuleID), file: String(f.File), commit: String(f.Commit ?? ''), line: Number(f.StartLine), fingerprint: String(f.Fingerprint ?? '') };
  });
}

/** filter-repo's commit map; a pruned commit maps to zeros. @param {string} text */
export function commitMap(text) {
  const map = new Map();
  for (const line of String(text).split('\n')) {
    const m = /^([0-9a-f]{40}) ([0-9a-f]{40})$/.exec(line.trim());
    if (m && !/^0+$/.test(m[2])) map.set(m[1], m[2]);
  }
  return map;
}

/** .gitleaksignore on the rewritten commits; an entry whose commit did not travel goes. @param {string} text @param {Map<string, string>} map */
export function rewrittenIgnores(text, map) {
  const out = new Set();
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    const m = /^([0-9a-f]{40}):(.+)$/.exec(line);
    if (m && map.has(m[1])) out.add(`${map.get(m[1])}:${m[2]}`);
  }
  return out;
}

/**
 * `configured` findings as known (baselined) or new; `plain`-only ones were let go by the source's .gitleaks.toml.
 * @param {ReturnType<typeof leaksOf>} plain
 * @param {ReturnType<typeof leaksOf>} configured
 * @param {Set<string>} ignores rewrittenIgnores
 */
export function sortLeaks(plain, configured, ignores) {
  const kept = new Set(configured.map((f) => f.fingerprint));
  return {
    new: configured.filter((f) => !ignores.has(f.fingerprint)),
    known: configured.filter((f) => ignores.has(f.fingerprint)),
    letGo: plain.filter((f) => !kept.has(f.fingerprint)),
  };
}

/** One row per rule and file; never a value. */
export function leakRows(list) {
  const rows = new Map();
  for (const f of list) {
    const key = `${f.rule}\t${f.file}`;
    const row = rows.get(key) ?? { rule: f.rule, file: f.file, commits: new Set(), findings: 0 };
    row.commits.add(f.commit);
    row.findings += 1;
    rows.set(key, row);
  }
  return [...rows.values()].map((r) => ({ rule: r.rule, file: r.file, commits: r.commits.size, findings: r.findings })).sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule));
}
