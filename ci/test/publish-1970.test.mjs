// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseTaboo } from '../../lib/taboo.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { INSTALL_FILES } from '../../move/paths.mjs';
import { dryRun, EXCLUDE_FILE, main, OVERLAY, parseExclude, report } from '../../move/publish.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
function scratch(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

function write(root, files) {
  for (const [file, text] of Object.entries(files)) {
    const at = path.join(root, file);
    if (text === null) fs.rmSync(at, { force: true });
    else {
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, text);
    }
  }
}

const walk = (dir) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));

const INSTALL = Object.fromEntries(Object.keys(INSTALL_FILES).map((f) => [f, `${f}\n`]));
const ROOT = { ...INSTALL, 'lib/boundary.mjs': 'export {};\n', 'README.md': 'the private front page\n', 'EVALUATION.md': 'the evaluation terms\n' };

/** @param {Record<string, string | null>} files @param {{ tag?: string, dirty?: Record<string, string | null> }} [o] */
function release(files, { tag = 'v1.2.3', dirty = {} } = {}) {
  const dir = scratch('rt-1970-repo-');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  write(dir, files);
  git('add', '-A', '-f');
  git('commit', '-q', '--no-verify', '-m', 'release');
  git('tag', tag);
  write(dir, dirty);
  return dir;
}

const TABOO = parseTaboo(JSON.stringify({ patterns: [{ id: 'made-up', regex: '\\bZORBLAX\\b' }] }), 'made-up patterns');
const EXCLUDE = [{ path: 'EVALUATION.md', why: 'its own terms' }];
const none = () => [];

function writeList(exclude) {
  const file = path.join(scratch('rt-1970-list-'), 'exclude.json');
  fs.writeFileSync(file, JSON.stringify({ exclude }));
  return file;
}
const quiet = { log: () => {}, error: () => {}, gitleaks: none, taboo: TABOO };

function madeUpToken() {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return ['gh', 'p_', ...Array.from(crypto.randomBytes(36), (b) => letters[b % letters.length])].join('');
}

test('[1970-f009d5] the dry run lists every path published and every path left out with its reason, read from the tag, never the working tree', () => {
  const repo = release({ ...ROOT, 'lib/kept.mjs': 'export const a = 1;\n', 'apps/web/index.js': 'x\n' }, { dirty: { 'lib/kept.mjs': 'ZORBLAX\n', 'lib/dirty.mjs': 'ZORBLAX\n', 'README.md': null } });
  const r = dryRun({ repo, tag: 'v1.2.3', exclude: EXCLUDE, taboo: TABOO, gitleaks: none });
  assert.equal(r.layout, 'root');
  const published = [...Object.keys(INSTALL), 'lib/boundary.mjs', 'lib/kept.mjs', 'README.md'].sort((a, b) => a.localeCompare(b));
  assert.deepEqual(r.published.map((p) => p.path), published);
  assert.deepEqual(r.leftOut.map((l) => [l.path, l.why]), [
    ['apps/web/index.js', "not a system path: the root layout's inventory (move/paths.mjs) does not place it"],
    ['EVALUATION.md', 'its own terms'],
  ]);
  assert.deepEqual([r.missing, r.findings], [[], []]);
  const lines = report(r);
  for (const line of ['published\tlib/kept.mjs', 'published\tREADME.md', 'left out\tEVALUATION.md\tits own terms']) assert.ok(lines.includes(line), line);
  assert.match(String(lines.at(-1)), /^== green/);
});

test('[1970-d0da57] an exclude entry with no reason is refused, naming the entry, and the dry run exits 1', () => {
  const list = (exclude) => JSON.stringify({ exclude });
  assert.throws(() => parseExclude(list([{ path: 'a', why: 'x' }, { path: 'quality/backfill/' }]), 'list.json'), /^Error: list\.json: entry 2, quality\/backfill\/, has no reason/);
  assert.throws(() => parseExclude(list([{ path: 'b', why: '  ' }]), 'list.json'), /entry 1, b, has no reason/);
  assert.throws(() => parseExclude(list([{ why: 'a reason' }]), 'list.json'), /entry 1 names no path/);
  const errors = [];
  assert.equal(main(['--dry-run', '--tag', 'v1.2.3', '--repo', release(ROOT), '--exclude', writeList([{ path: 'EVALUATION.md' }])], { ...quiet, error: (l) => errors.push(l) }), 1);
  assert.match(errors.join('\n'), /entry 1, EVALUATION\.md, has no reason/);
  assert.ok(parseExclude(fs.readFileSync(path.join(systemRoot(), EXCLUDE_FILE), 'utf8'), EXCLUDE_FILE).length > 0);
});

test('[1970-f76d0b] a taboo word planted in a published path stops the dry run with its file and line; excluded, the same file passes', () => {
  const repo = release({ ...ROOT, 'lib/planted.mjs': 'export const a = 1;\n// ZORBLAX\n', '.claude/skills/x/SKILL.md': '# x\n\nZORBLAX\n' });
  const red = dryRun({ repo, tag: 'v1.2.3', exclude: EXCLUDE, taboo: TABOO, gitleaks: none });
  assert.deepEqual(red.findings, [
    { scan: 'taboo', rule: 'made-up', file: '.claude/skills/x/SKILL.md', line: 3 },
    { scan: 'taboo', rule: 'made-up', file: 'lib/planted.mjs', line: 2 },
  ]);
  assert.ok(report(red).includes('!! lib/planted.mjs:2: taboo made-up'));
  const exclude = [...EXCLUDE, { path: 'lib/planted.mjs', why: 'left out' }, { path: '**/x/*.md', why: 'a glob through a dot folder' }];
  assert.deepEqual(dryRun({ repo, tag: 'v1.2.3', exclude, taboo: TABOO, gitleaks: none }).findings, []);
});

test('[1970-f76d0b] gitleaks finds a made-up token planted in a published path, by its file and line, and keeps no value; excluded, the same file passes', (t) => {
  if (spawnSync(process.env.GITLEAKS_BIN || 'gitleaks', ['version']).status !== 0) return t.skip('gitleaks is not installed here: the runner image has it, so the cloud run runs this');
  const token = madeUpToken();
  const repo = release({ ...ROOT, 'lib/leak.mjs': `// made up\n\nexport const token = "${token}";\n` });
  const red = dryRun({ repo, tag: 'v1.2.3', exclude: EXCLUDE, taboo: TABOO });
  assert.deepEqual(red.findings, [{ scan: 'gitleaks', rule: 'github-pat', file: 'lib/leak.mjs', line: 3 }]);
  assert.ok(!report(red).join('\n').includes(token), 'a value reached the report');
  const green = dryRun({ repo, tag: 'v1.2.3', exclude: [...EXCLUDE, { path: 'lib/leak.*', why: 'left out by a glob' }], taboo: TABOO });
  assert.deepEqual(green.findings, []);
});

test('[1970-f9defd] a file under public/ replaces its path in the exported tree and is listed as published (overlay); public/ never appears in the tree', () => {
  const repo = release({ ...ROOT, 'public/README.md': 'the public front page\n', 'public/docs/roadmap.md': 'the road\n', 'public/public/x.md': 'x\n' });
  let seen;
  const look = ({ dir }) => {
    seen = { files: walk(dir), readme: fs.readFileSync(path.join(dir, 'README.md'), 'utf8') };
    return [];
  };
  const r = dryRun({ repo, tag: 'v1.2.3', exclude: EXCLUDE, taboo: TABOO, gitleaks: look });
  assert.deepEqual(r.published.filter((p) => p.overlay).map((p) => [p.path, p.from]), [['docs/roadmap.md', 'public/docs/roadmap.md'], ['README.md', 'public/README.md']]);
  assert.deepEqual(r.leftOut.filter((l) => l.path !== 'EVALUATION.md').map((l) => [l.path, l.why]), [
    ['public/public/x.md', `an overlay of ${OVERLAY} itself, which is never published`],
    ['README.md', 'replaced by its overlay, public/README.md'],
  ]);
  assert.equal(seen.readme, 'the public front page\n');
  assert.ok(![...seen.files, ...r.published.map((p) => p.path)].some((f) => f.startsWith(OVERLAY)), 'public/ is in the exported tree');
  assert.ok(report(r).includes('published (overlay)\tREADME.md\tpublic/README.md'));
});

test('a tree an install cannot use is refused: a file it reads missing, an import of a file left out, an allowlist with no reason', () => {
  const repo = release({
    ...ROOT,
    LICENSE: null,
    '.claude-plugin/marketplace.json': null,
    'lib/a.mjs': "import { b } from '../quality/gone.mjs';\nexport const a = b;\n",
    'lib/test/a.test.mjs': "import '../../quality/gone.mjs';\n",
    'quality/gone.mjs': 'export const b = 1;\n',
    '.gitleaks.toml': "[[allowlists]]\npaths = ['''x''']\n",
  });
  const lines = [];
  assert.equal(main(['--dry-run', '--tag', 'v1.2.3', '--repo', repo, '--exclude', writeList([{ path: 'quality/gone.mjs', why: 'left out' }])], { ...quiet, log: (l) => lines.push(l) }), 1);
  const red = lines.filter((l) => l.startsWith('!!'));
  assert.deepEqual(red.slice(0, -1), [
    `!! LICENSE is not in the exported tree, and an install reads it: ${INSTALL_FILES.LICENSE}`,
    `!! .claude-plugin/marketplace.json is not in the exported tree, and an install reads it: ${INSTALL_FILES['.claude-plugin/marketplace.json']}`,
    '!! .gitleaks.toml:1: gitleaks suppression-without-reason',
    '!! lib/a.mjs:1: imports ../quality/gone.mjs, which the exported tree does not hold',
  ]);
});

test('an rt-v tag of the system nested in rational-trains/ is exported at the root, the product beside it left out, and an import of it refused', () => {
  const system = { ...INSTALL, 'public/README.md': 'the public front page\n', 'lib/b.mjs': "import './settings.mjs';\n", 'lib/a.mjs': "export const a = 1;\nexport { c } from '../../apps/web/config.mjs';\n" };
  const nested = Object.fromEntries(Object.entries(system).map(([f, t]) => [`rational-trains/${f}`, t]));
  const repo = release({ ...nested, 'apps/web/index.js': 'x\n', 'apps/web/config.mjs': 'export const c = 1;\n' }, { tag: 'rt-v1.2.3' });
  const r = dryRun({ repo, tag: 'rt-v1.2.3', exclude: EXCLUDE, taboo: TABOO, gitleaks: none });
  assert.equal(r.layout, 'nested');
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.findings, [{ scan: 'imports', rule: '../../apps/web/config.mjs, which the exported tree does not hold', file: 'lib/a.mjs', line: 2 }]);
  assert.ok(r.published.some((p) => p.path === 'lib/settings.mjs' && p.from === 'rational-trains/lib/settings.mjs'));
  assert.ok(r.published.some((p) => p.path === 'README.md' && p.overlay && p.from === 'rational-trains/public/README.md'));
  assert.ok(r.leftOut.some((l) => l.path === 'apps/web/index.js' && /^not a system path: the nested layout's/.test(l.why)));
});

test('usage exits 2, a green dry run 0, and the system\'s own patterns and list are read', () => {
  const repo = release(ROOT);
  assert.equal(main(['--tag', 'v1.2.3', '--repo', repo], quiet), 2);
  assert.equal(main(['--dry-run', '--tag', 'main', '--repo', repo], quiet), 2);
  assert.equal(main(['--dry-run', '--tag', 'v9.9.9', '--repo', repo], quiet), 2);
  const lines = [];
  assert.equal(main(['--dry-run', '--tag', 'v1.2.3', '--repo', repo], { ...quiet, log: (l) => lines.push(l) }), 0);
  assert.ok(lines.some((l) => l.startsWith('left out\tEVALUATION.md\t')));
});
