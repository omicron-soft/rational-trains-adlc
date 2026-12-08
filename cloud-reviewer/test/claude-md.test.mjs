import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CONCERNS, entryOf, importsOf, instructionFile, loadInstructions, loadInstructionSet } from '../../lib/instructions.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const skip = notHeld('CLAUDE.md', 'AGENTS.md');
const ENTRY = entryOf(root);
const noEntry = notHeld(ENTRY);
const loaded = noEntry ? { text: '', links: [], files: [] } : loadInstructions(root);
const claude = loaded.text;
const conductor = noEntry ? { text: '', links: [], files: [] } : loadInstructionSet(root, 'conductor');
const entry = skip ? '' : read('CLAUDE.md');

// GitHub's anchor for a heading: lower case, punctuation dropped, each space a hyphen.
const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const anchorsOf = (text) => new Set(text.split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, ''))));
const links = (text) => [...text.matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((t) => !/^[a-z]+:\/\//.test(t));
const h2 = (text) => text.split('\n').filter((l) => l.startsWith('## ')).map((l) => l.slice(3));

test("a heading's anchor is built the way GitHub builds it", () => {
  assert.equal(slug("3. The gate's weekly window"), '3-the-gates-weekly-window');
  assert.equal(slug('The ride: `car_events` stages'), 'the-ride-car_events-stages');
  assert.equal(slug("The train branch, and the train's one release (#605)"), 'the-train-branch-and-the-trains-one-release-605');
  assert.equal(slug('A token PostgREST refuses is sent once more (2026-10-10, issue #775)'), 'a-token-postgrest-refuses-is-sent-once-more-2026-10-10-issue-775');
  assert.deepEqual(links('see [a](docs/x.md#y), [b](https://example.org/z) and `rational-trains/ci/cloud-test.sh [label]`'), ['docs/x.md#y']);
});

// protects: [1978-c237bb] a dead link or anchor in a session's start, read from the product's CLAUDE.md or, in the system's own repository, AGENTS.md
test("every relative link in a session's start points at a file, and its anchor at a heading there", { skip: noEntry }, () => {
  const found = conductor.links;
  const start = ENTRY === 'CLAUDE.md' ? loaded : conductor;
  assert.ok(start.links.length >= 25, `${ENTRY} and what a start reads link their pages (${start.links.length} links found)`);
  assert.ok(loaded.links.every((l) => found.includes(l)), "a conductor's start holds every link a session's does");
  for (const target of found) {
    const [file, anchor] = target.split('#');
    const full = path.join(root, file);
    assert.ok(fs.existsSync(full), `${ENTRY}'s start links ${file}, which does not exist`);
    if (anchor) assert.ok(anchorsOf(fs.readFileSync(full, 'utf8')).has(anchor), `${ENTRY}'s start links ${file}#${anchor}, and that page has no such heading`);
  }
});

const STANDING = [
  ['worktrees', /\*\*Do every task in its own git worktree\*\*/, 'docs/designs/working-in-the-repo.md#every-task-gets-a-worktree', 'every'],
  ['worktrees: nobody else\'s changes', /\*\*Never stash or discard changes you did not make\*\*/, null, 'every'],
  ['migrations by hand', /^## Migrations are applied BY HAND, and never by an agent on autopilot$/m, 'docs/designs/release-process.md#merging-does-not-apply-a-migration-nothing-does', 'every'],
  ['migrations: never in auto mode', /\*\*Never apply a migration in auto mode\.\*\*/, null, 'every'],
  ['the text policy', /\*\*ACME shows a person their own records and gives no advice\*\*/, 'docs/designs/holdings-advice-boundary.md', 'every'],
  ['the text policy: the three checkboxes', /answering three\s+checkboxes\*\*: fixed list, neutrality, no prompt to act/, null, 'every'],
  ['iOS first', /\*\*Build every change for iOS first\*\*/, 'docs/designs/ios-standard.md', 'every'],
  ['the two release notes', /\*\*Every release needs TWO notes/, 'docs/designs/release-process.md', 'conductor'],
  ['the two release notes: the second file', /\[`release-notes\.md`\]\(/, 'apps/web/src/content/release-notes.md', 'conductor'],
  ['the gate', /^- \*\*the gate before every car\*\*, `rational-trains\/train\/gate\.sh /m, 'docs/designs/roadmap-process.md#autopilot-trains', 'conductor'],
  ['the mobile sweep', /^- \*\*the mobile sweep before close-out\*\*/m, 'docs/designs/mobile-sweep.md', 'conductor'],
];

test('the standing rules are each in CLAUDE.md, with their page', { skip }, () => {
  for (const [name, words, page, who] of STANDING) {
    const start = who === 'every' ? loaded : conductor;
    assert.match(start.text, words, `${who === 'every' ? 'CLAUDE.md' : "a conductor's start"} lost the rule: ${name}`);
    if (page) assert.ok(start.links.includes(page), `${who === 'every' ? 'CLAUDE.md' : "a conductor's start"} lost the link for ${name}: ${page}`);
  }
});

test('the sections other files name are still there, and the skill routing is whole', { skip }, () => {
  assert.equal(h2(entry)[0], 'Skill routing');
  for (const name of ['Testing', 'Linting', 'Documentation', 'Cloudflare']) assert.ok(h2(claude).includes(name), `CLAUDE.md lost the section "${name}"`);
  for (const [name, file] of [['Roadmap: milestones, labels, per-PR hygiene', 'roadmap'], ['Versioning and release notes', 'release']]) {
    assert.ok(h2(read(instructionFile(file))).includes(name), `${instructionFile(file)} lost the section "${name}"`);
  }
  for (const file of ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md', '.github/ISSUE_TEMPLATE/train-close-out.md']) {
    assert.match(read(file), /as for any issue\s+\(rational-trains\/instructions\/roadmap\.md\)|with a Status \(rational-trains\/instructions\/roadmap\.md\)/, `${file} points at the roadmap's file`);
  }
  assert.match(read(`${systemPrefix()}train/train-release.mjs`), /\(\$\{RT\}instructions\/release\.md, Versioning and release notes\)/);
  const routing = entry.slice(0, entry.indexOf('\n## ', 3));
  assert.equal([...routing.matchAll(/^- .+ → invoke \/[a-z-]+/gm)].length, 13);
  const doctrine = read('docs/designs/product-doctrine.md');
  assert.match(doctrine.slice(doctrine.indexOf('\n## Running and testing the app\n'), doctrine.indexOf('\n## Linting\n')), /^3\. \*\*Never assert on `Date\.now\(\)` deltas\.\*\*/m);
});

test('the page that holds the moved stories is in the docs index, in both lists', { skip }, () => {
  const index = read('docs/README.md');
  assert.match(index, /^- \[[^\]]+\]\(designs\/working-in-the-repo\.md\) \*\(en\)\*/m, 'the Russian list');
  assert.match(index, /^- \[[^\]]+\]\(designs\/working-in-the-repo\.md\)$/m, 'the English list');
  const anchors = anchorsOf(read('docs/designs/working-in-the-repo.md'));
  for (const a of ['every-task-gets-a-worktree', 'where-the-docs-live', 'local-test-runs', 'the-linter', 'cloudflare-from-the-terminal', 'agentsmd-claudemd-and-the-reviewers-948']) assert.ok(anchors.has(a), a);
  for (const page of ['product-doctrine', 'conductor-rules']) {
    assert.match(index, new RegExp(`^- \\[[^\\]]+\\]\\(designs/${page}\\.md\\) \\*\\(en\\)\\*`, 'm'), `${page}: the Russian list`);
    assert.match(index, new RegExp(`^- \\[[^\\]]+\\]\\(designs/${page}\\.md\\)$`, 'm'), `${page}: the English list`);
  }
});

const BEFORE_948 = [
  'Skill routing', 'How this file works', 'Working in this repo: every task gets a worktree', 'Documentation',
  'Roadmap: milestones, labels, per-PR hygiene', 'The text policy: three questions on every user-facing issue',
  'iOS compatibility is the default', 'A refused token is sent once more, in one place',
  'Feature flags: on by default, PostHog is the kill switch', 'An error or warning a reader sees carries a code',
  'A new event ships with its tile', 'Versioning and release notes', 'Testing', 'Linting',
  'Reviewing a diff: dispatch in parallel, analyse afterwards', 'Migrations are applied BY HAND, and never by an agent on autopilot',
  'Cloudflare',
];
const HOME = {
  'AGENTS.md': ['Working in this repo: every task gets a worktree', 'Documentation', 'Testing', 'Migrations are applied BY HAND, and never by an agent on autopilot'],
  'docs/designs/product-doctrine.md': ['The text policy: three questions on every user-facing issue', 'iOS compatibility is the default', 'A refused token is sent once more, in one place', 'Feature flags: on by default, PostHog is the kill switch', 'An error or warning a reader sees carries a code', 'A new event ships with its tile', 'Running and testing the app', 'Linting', 'Releasing ACME: its files, and its deploys by hand', 'Cloudflare'],
  'rational-trains/instructions/roadmap.md': ['Roadmap: milestones, labels, per-PR hygiene'],
  'rational-trains/instructions/release.md': ['Versioning and release notes'],
  'rational-trains/instructions/reviews.md': ['Reviewing a diff: dispatch in parallel, analyse afterwards'],
  'rational-trains/instructions/trains.md': [],
  'rational-trains/instructions/cloud-tests.md': [],
  'rational-trains/instructions/migrations.md': [],
};
const SYSTEM_SECTIONS = ['Roadmap: milestones, labels, per-PR hygiene', 'Versioning and release notes', 'Reviewing a diff: dispatch in parallel, analyse afterwards'];

test('#948 CLAUDE.md imports the rules, and a session loads every section it held, once', { skip }, () => {
  assert.deepEqual(importsOf(entry), ['AGENTS.md', 'docs/designs/product-doctrine.md']);
  assert.deepEqual(loaded.files.map((f) => f.file), ['CLAUDE.md', 'AGENTS.md', 'docs/designs/product-doctrine.md']);
  assert.deepEqual(conductor.files.map((f) => f.file), [...loaded.files.map((f) => f.file), ...CONCERNS.map(instructionFile)]);
  for (const f of conductor.files.slice(1)) assert.deepEqual(importsOf(f.text), [], `${f.file} imports nothing`);
  const all = h2(conductor.text);
  for (const name of BEFORE_948) assert.equal(all.filter((s) => s === name).length, 1, `a conductor's start loads "${name}" once`);
  for (const name of SYSTEM_SECTIONS) assert.equal(h2(claude).includes(name), false, `an app-only start loads "${name}"`);
  assert.deepEqual(h2(entry), ['Skill routing', 'How this file works'], 'CLAUDE.md itself keeps the routing and the map');
  for (const [file, names] of Object.entries(HOME)) assert.deepEqual(h2(read(file)), names, `${file} holds its sections, in order`);
  for (const file of CONCERNS.map(instructionFile)) assert.ok(loaded.links.includes(file), `CLAUDE.md links ${file}`);
});

test('#948 the import reader follows Claude Code: line or space before @, never in code', () => {
  assert.deepEqual(importsOf('@AGENTS.md\nsee @docs/a.md and `@not/this.md`\n```\n@nor/this.md\n```\nmail dev@example.org\n- @last.md'), ['AGENTS.md', 'docs/a.md', 'last.md']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instructions-948-'));
  try {
    fs.mkdirSync(path.join(dir, 'docs'));
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# x\n@docs/a.md\n');
    fs.writeFileSync(path.join(dir, 'docs/a.md'), '## A\n[b](b.md#c) [r](/docs/b.md) @b.md\n');
    fs.writeFileSync(path.join(dir, 'docs/b.md'), '## B\n');
    const got = loadInstructions(dir);
    assert.deepEqual(got.files.map((f) => f.file), ['CLAUDE.md', 'docs/a.md', 'docs/b.md'], 'relative to the importing file');
    assert.deepEqual(got.links, ['docs/b.md#c', 'docs/b.md'], 'links resolved from their own folder, a root link from the root');
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '@docs/missing.md\n');
    assert.throws(() => loadInstructions(dir), /does not exist/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#948 AGENTS.md is thin and cross-tool', { skip }, () => {
  const agents = read('AGENTS.md');
  assert.ok(agents.split('\n').length <= 240, `AGENTS.md is ${agents.split('\n').length} lines`);
  for (const words of ['## Reviewing a diff', '## Versioning and release notes', 'the ladder', 'gate.sh', 'PostHog is the kill switch', 'Build every change for iOS first']) assert.equal(agents.includes(words), false, `AGENTS.md carries "${words}"`);
  for (const words of ['ratchet.mjs', 'test:cloud:coverage', 'cloud-e2e.sh', 'supabase migration repair', 'functions deploy', 'gh pr merge', '--strictPort', 'maxWorkers', 'exhaustive-deps', 'wrangler']) assert.equal(agents.includes(words), false, `AGENTS.md carries "${words}"`);
  for (const page of ['docs/designs/product-doctrine.md', 'rational-trains/instructions/', 'rational-trains/instructions/cloud-tests.md', 'rational-trains/instructions/migrations.md']) assert.ok(linksOfFile('AGENTS.md').includes(page), `AGENTS.md points at ${page}`);
});
const linksOfFile = (file) => links(read(file));

// protects: the comment rule's five kept kinds, the anchor's form, the one-line test card and the drop list, in one paragraph
test('#1731 #2160 AGENTS.md carries the comment rule with its keep and drop lists', { skip }, () => {
  const agents = read('AGENTS.md').replace(/\s+/g, ' ');
  const rule = agents.slice(agents.indexOf('**Comments are for agents, and only where the code cannot say it**'), agents.indexOf('## Migrations'));
  assert.ok(rule.length > 0);
  const keep = ['Five kinds are kept, and nothing else', 'a JSDoc type tag', 'its description one line at most', 'the reason beside a suppression', 'a non-obvious invariant, in one or two lines', 'a usage synopsis of three lines at most', 'a decision anchor, `<code>#N`'];
  const anchor = ['one number, the current one, never a chain', 'never a bare `#N`', '`RT_REPO_CODE`', 'only a decision, never a trace'];
  const tests = ['**A test\'s value card is one line at most**', '`// protects: …`', "that wins over the four-line `// Value: protects=… fails_when=… why_new=… seam=…` card of gstack's `/test-audit` and `/spec`"];
  const drop = ['No paragraphs, no narration of what the code does, no history, no section banners'];
  for (const words of [...keep, ...anchor, ...tests, ...drop]) assert.ok(rule.includes(words), `AGENTS.md lacks "${words}"`);
  assert.equal(read('AGENTS.md').match(/\*\*Comments are for agents[\s\S]*?\n\n/)?.[0].includes('## '), false, 'one paragraph');
});

const WORKTREE_RECIPES = [
  'AGENTS.md',
  'docs/designs/working-in-the-repo.md',
  'docs/designs/train-lanes.md',
  '.github/ISSUE_TEMPLATE/autopilot-train.md',
  '.github/ISSUE_TEMPLATE/ambulance-train.md',
];
const SYSTEM_RECIPES = ['rational-trains/skills/train-polish/SKILL.md'];

test('#1067 every worktree recipe names both env files', { skip }, () => {
  for (const file of WORKTREE_RECIPES) {
    const text = read(file).replace(/\s+/g, ' ');
    assert.match(text, /apps\/web\/\.env/, `${file}: the product's env file`);
    assert.match(text, /rational-trains\.env/, `${file}: the system's env file`);
    assert.match(text, /no copy|needs none/, `${file}: that rational-trains.env needs no copy`);
  }
  for (const file of SYSTEM_RECIPES) {
    const text = read(file).replace(/\s+/g, ' ');
    assert.match(text, /the app's `\.env` \(the `\.env` in the folder `node rational-trains\/lib\/product\.mjs appDir` prints, as AGENTS\.md's recipe has it/, `${file}: the product's env file, by its fact`);
    assert.match(text, /`rational-trains\.env` needs none/, `${file}: that rational-trains.env needs no copy`);
  }
  const groom = read(`${systemPrefix()}skills/train-groom/SKILL.md`).replace(/\s+/g, ' ');
  assert.match(groom, /no env file is copied: they read the primary checkout's `rational-trains\.env`/, 'train-groom: which env file its tools read');
});
