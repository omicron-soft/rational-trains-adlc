import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { treeFiles } from '../../lib/boundary.mjs';
import { EXCLUDE_FILE, OVERLAY, parseExclude, planExport } from '../../move/publish.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
// CHANGELOG.md: released notes describe the code as it was, and only train-release.mjs writes the file (#605).
const LEFT_OUT = new Set(['node_modules', '.git', 'worktrees', 'fixtures', 'CHANGELOG.md']);

/** GitHub's heading anchor: the rendered text lower-cased, punctuation but `-` and `_` dropped, spaces to hyphens. @param {string} heading */
const slugOf = (heading) =>
  heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[*`]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-');

/** @param {string} text */
function* proseLines(text) {
  let fence = '';
  for (const [index, line] of text.split('\n').entries()) {
    const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark?.[0] === fence[0] && mark.length >= fence.length) fence = '';
    } else if (mark) fence = mark;
    else yield { line, number: index + 1 };
  }
}

/** @param {string} text */
function anchorsOf(text) {
  const anchors = new Set();
  const seen = new Map();
  for (const { line } of proseLines(text)) {
    for (const m of line.matchAll(/<a\s+(?:name|id)="([^"]+)"/g)) anchors.add(m[1]);
    const heading = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line)?.[1];
    if (heading === undefined) continue;
    const base = slugOf(heading);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count ? `${base}-${count}` : base);
  }
  return anchors;
}

/** @param {string} line */
const targetsOf = (line) => {
  const bare = line.replace(/<!--.*?-->/g, '').replace(/(`+)[^`].*?\1/g, '');
  const inline = /\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
  const reference = /^\s{0,3}\[[^\]]+\]:\s*(?:<([^>\n]+)>|(\S+))/g;
  return [...bare.matchAll(inline), ...bare.matchAll(reference)]
    .map((m) => m[1] ?? m[2])
    .filter((target) => !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target));
};

/** @typedef {(to: string) => string | undefined} SourceOf the file or folder laid at a tree's path, undefined where the tree has none */

/** @param {string} root @returns {SourceOf} */
const sourceTree = (root) => (to) => {
  const file = path.join(root, to);
  return fs.existsSync(file) ? file : undefined;
};

/** The release's exported tree (move/publish.mjs), each `public/` page laid in place of the page it names (#1987). @param {string} root */
function exportedTree(root) {
  const exclude = parseExclude(fs.readFileSync(path.join(root, EXCLUDE_FILE), 'utf8'), EXCLUDE_FILE);
  const { published } = planExport(treeFiles(root).map((file) => ({ mode: '100644', type: 'blob', id: file, file })), exclude);
  const from = new Map(published.map((p) => [p.path, p.from]));
  /** @type {SourceOf} */
  const sourceOf = (to) => {
    const file = from.get(to);
    if (file) return path.join(root, file);
    return to === '.' || published.some((p) => p.path.startsWith(`${to}/`)) ? path.join(root, to) : undefined;
  };
  return { overlays: published.filter((p) => p.overlay && p.path.endsWith('.md')).map((p) => p.path), sourceOf };
}

/** @param {string} from the linking page's path in its tree @param {string} target @param {SourceOf} sourceOf @param {(file: string) => Set<string>} anchorsAt */
function whyBroken(from, target, sourceOf, anchorsAt) {
  const [address, anchor] = target.split(/#(.*)/s);
  const plain = decodeURIComponent(address.split('?')[0]);
  const joined = plain.startsWith('/') ? plain.slice(1) : path.posix.join(path.posix.dirname(from), plain);
  const to = plain ? path.posix.normalize(joined).replace(/(.)\/$/, '$1') : from;
  const file = to === '..' || to.startsWith('../') ? undefined : sourceOf(to);
  if (file === undefined) return 'no such file';
  if (anchor && file.endsWith('.md') && !anchorsAt(file).has(decodeURIComponent(anchor))) return 'no such heading';
  return '';
}

/** @param {string} root @param {string[]} pages their paths in the tree @param {SourceOf} [sourceOf] the tree, the repository's own by default */
function brokenLinks(root, pages, sourceOf = sourceTree(root)) {
  const cache = new Map();
  const anchorsAt = (/** @type {string} */ file) => cache.get(file) ?? cache.set(file, anchorsOf(fs.readFileSync(file, 'utf8'))).get(file);
  const broken = [];
  for (const page of pages) {
    const file = String(sourceOf(page));
    for (const { line, number } of proseLines(fs.readFileSync(file, 'utf8'))) {
      for (const target of targetsOf(line)) {
        const why = whyBroken(page, target, sourceOf, anchorsAt);
        if (why) broken.push(`${path.relative(root, file)}:${number}: ${target} (${why})`);
      }
    }
  }
  return broken;
}

test('[1976-643f2e] a broken relative link or a missing anchor in a page names its file, line and target', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-links-'));
  fs.mkdirSync(path.join(root, 'docs'));
  fs.writeFileSync(path.join(root, 'docs/other.md'), '# Other page\n\n## The `RT_X` setting, (again)\n\n## Twice\n\n## Twice\n');
  const page = [
    '# Page',
    '[ok](other.md#the-rt_x-setting-again) [ok](/docs/other.md#twice-1) [ok](#page) [web](https://example.com/x.md)',
    '[gone](missing.md)',
    '[anchor](other.md#nowhere)',
    '```',
    '[fenced](missing.md)',
    '```',
    '`[code](missing.md)` [out](../../outside.md)',
    '[ref]: ./other.md#twice-2',
    "[titled](gone.md 'title') [spaced](<gone page.md>) [case](other.md#Twice)",
  ].join('\n');
  fs.writeFileSync(path.join(root, 'docs/page.md'), page);
  assert.deepEqual(brokenLinks(root, ['docs/page.md']), [
    'docs/page.md:3: missing.md (no such file)',
    'docs/page.md:4: other.md#nowhere (no such heading)',
    'docs/page.md:8: ../../outside.md (no such file)',
    'docs/page.md:9: ./other.md#twice-2 (no such heading)',
    'docs/page.md:10: gone.md (no such file)',
    'docs/page.md:10: gone page.md (no such file)',
    'docs/page.md:10: other.md#Twice (no such heading)',
  ]);
});

// protects: a public page's link read from its source folder under public/, or to a file the export leaves out
test("[1976-643f2e] a public page's links resolve at its exported place, its targets and headings the exported tree's", () => {
  const { sourceOf } = exportedTree(ROOT);
  const why = (/** @type {string} */ from, /** @type {string} */ target) => whyBroken(from, target, sourceOf, (file) => anchorsOf(fs.readFileSync(file, 'utf8')));
  assert.equal(why('README.md', 'docs/getting-started.md#4-answer-the-wizard'), '');
  assert.equal(why('docs/README.md', 'getting-started.md#nowhere'), 'no such heading');
  assert.equal(why('README.md', 'EVALUATION.md'), 'no such file');
  assert.equal(why('README.md', '../README.md'), 'no such file');
  assert.equal(why('README.md', 'docs/designs/'), '');
});

test("[1976-1daa76] every Markdown page's relative links and anchors in the repository resolve", () => {
  /** @param {string} dir @returns {string[]} */
  const pagesIn = (dir) =>
    fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
      if (LEFT_OUT.has(entry.name)) return [];
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) return pagesIn(rel);
      return entry.name.endsWith('.md') ? [rel] : [];
    });
  const pages = pagesIn('').filter((page) => !page.startsWith(OVERLAY));
  assert.ok(pages.length > 50, `${pages.length} pages`);
  const exported = exportedTree(ROOT);
  const broken = [...brokenLinks(ROOT, pages), ...brokenLinks(ROOT, exported.overlays, exported.sourceOf)];
  assert.deepEqual(broken, [], broken.join('\n'));
});
