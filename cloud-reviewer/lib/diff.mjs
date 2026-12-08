import { execFileSync } from 'node:child_process';

import { NO_PATHS, pathsAt } from '../../lib/product-paths.mjs';

export const MAX_DIFF_CHARS = 140_000;

// Tests are code the car wrote and stay in (#1072); their fixtures and snapshots are data. A fixtures/ folder
// outside a test folder may be the product's own source, so it stays in. The product adds to each class (#475).
const FACTORY = {
  generated: [/(^|\/)(test|tests|__tests__)\/(.*\/)?fixtures\//, /(^|\/)__fixtures__\//, /(^|\/)__snapshots__\//, /\.snap$/, /\.generated\.json$/],
  test: [/(^|\/)(test|tests|__tests__)\//, /\.(test|spec)\.[cm]?[jt]sx?$/, /(Test|Tests|Spec)\.(kt|kts|java|scala|swift)$/, /_test\.(go|dart|py)$/, /(^|\/)test_[^/]*\.py$/],
  lockfile: [/(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$/, /^VERSION$/, /(^|\/)package\.json$/],
  // Copy only: src/content/ also holds code, which must reach the reviewer.
  docs: [/(^|\/)src\/content\/.*\.(md|mdx|txt|json)$/, /^docs\//, /\.md$/],
  binary: [/\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf)$/],
};
const NOISE = ['generated', 'lockfile', 'docs', 'binary'];
// #2117: a release brief's subject is its release text (versions, manifests, generated output, notes); only a binary stays out.
const RELEASE_NOISE = ['binary'];

/** @param {string} cls @param {string} file @param {import('../../lib/product-paths.mjs').ProductPaths} own */
const inClass = (cls, file, own) => [...FACTORY[cls], ...own.classes[cls]].some((re) => re.test(file));

export const isNoise = (file, own = NO_PATHS, classes = NOISE) => classes.some((cls) => inClass(cls, file, own));

const isTest = (file, own) => inClass('test', file, own);

const isPage = (file, own) => inClass('docs', file, own) && !NOISE.some((cls) => cls !== 'docs' && inClass(cls, file, own));

// #2108: a car that shows the reviewer no source but its tests has its pages as its result; a binary shows nothing.
const pagesOf = (changed, kept, shown, own) => (shown.some((f) => !isTest(f, own)) ? [] : changed.filter((f) => !kept.includes(f) && isPage(f, own)));

// NUL-separated names back as literal pathspecs: no quoted or glob-like name hides its change. renameLimit=0: above
// git's limit inexact renames are silently skipped. Every ref is passed after `--end-of-options`.
const git = (cwd, args) =>
  execFileSync('git', ['--literal-pathspecs', '-c', 'core.quotePath=false', '-c', 'diff.renameLimit=0', ...args], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const names = (out) => out.split('\0').filter(Boolean);

export const listFiles = (cwd) => names(git(cwd, ['ls-files', '-z']));

export function looksBinary(text) {
  if (text.length < 200) return false;
  let odd = 0;
  for (const ch of text) if ((ch < ' ' && ch !== '\n' && ch !== '\t' && ch !== '\r') || ch === '\uFFFD') odd++;
  return odd / text.length > 0.01;
}

export function renamesOf(cwd, base, head) {
  const parts = names(git(cwd, ['diff', '-z', '--name-status', '-M', '--end-of-options', base, head]));
  const renames = /** @type {Record<string, string>} */ ({});
  for (let i = 0; i < parts.length; i++) {
    if (/^[RC]\d*$/.test(parts[i])) {
      if (parts[i][0] === 'R') renames[parts[i + 2]] = parts[i + 1];
      i += 2;
    } else i += 1;
  }
  return renames;
}

/** @typedef {{ diff: string, included: string[], omitted: string[], binary: string[] }} Shown */

/** @param {Shown} acc @param {{ cwd: string, base: string, head: string, changed: string[], renames: Record<string, string>, brief: boolean }} at @param {string} file */
function addFile(acc, { cwd, base, head, changed, renames, brief }, file) {
  // Beside its base path, or git cannot pair a rename and shows the file whole. Always text, no textconv or colour.
  const from = Object.hasOwn(renames, file) ? renames[file] : null;
  const part = git(cwd, ['diff', '-M', '--text', '--no-ext-diff', '--no-textconv', '--no-color', '--end-of-options', base, head, '--', file, ...(from ? [from] : [])]);
  if (!part) {
    if (changed.includes(file) || brief) acc.omitted.push(file);
    return;
  }
  if (part.includes('\0') || looksBinary(part)) {
    acc.binary.push(file);
    return;
  }
  if (!brief && acc.diff.length + part.length > MAX_DIFF_CHARS && acc.included.length) {
    acc.omitted.push(file);
    return;
  }
  acc.diff += part;
  acc.included.push(file);
}

/**
 * @param {string} cwd repo checkout
 * @param {string} base diff from
 * @param {string} head diff to
 * @param {{ paths?: string[] | null, release?: boolean }} scope `paths`: exact files to include (a hand-made brief), skipping the filter; `release`: a release brief keeps every changed text file
 */
function shownDiff(cwd, base, head, { paths = null, release = false }) {
  const changed = names(git(cwd, ['diff', '-z', '--name-only', '-M', '--end-of-options', base, head]));
  const renames = renamesOf(cwd, base, head);
  const brief = Boolean(paths?.length);
  const own = brief ? NO_PATHS : pathsAt(cwd, base);
  // A source file moved to a name the filter drops is still shown: the move takes the source away.
  const noise = release ? RELEASE_NOISE : NOISE;
  const kept = changed.filter((f) => !isNoise(f, own, noise) || (renames[f] && !isNoise(renames[f], own, noise)));
  // Tests after source: over the budget a test is named, never the source it tests.
  const wanted = brief ? paths : [...kept.filter((f) => !isTest(f, own)), ...kept.filter((f) => isTest(f, own))];
  const acc = /** @type {Shown} */ ({ diff: '', included: [], omitted: [], binary: [] });
  const at = { cwd, base, head, changed, renames, brief };
  for (const file of wanted) addFile(acc, at, file);
  const pages = brief ? [] : pagesOf(changed, kept, [...acc.included, ...acc.omitted], own);
  for (const file of pages) addFile(acc, at, file);
  // What the filter left out is still named, never dropped: a fixture or a lock file can carry the change.
  const shown = new Set([...wanted, ...pages]);
  const skipped = brief ? [] : changed.filter((f) => !shown.has(f));
  return { ...acc, skipped };
}

/** @param {string} cwd @param {string} base @param {string} head @param {string[] | null} [paths] exact files to include (a hand-made brief); skips the filter */
export const buildDiff = (cwd, base, head, paths = null) => shownDiff(cwd, base, head, { paths });

/** #2117: a release brief's diff keeps its release text. @param {string} cwd @param {string} base @param {string} head */
export const buildReleaseDiff = (cwd, base, head) => shownDiff(cwd, base, head, { release: true });
