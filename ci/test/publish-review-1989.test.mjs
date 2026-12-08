import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { promptText } from '../../lib/prompts.mjs';
import { parseTaboo } from '../../lib/taboo.mjs';
import { INSTALL_FILES } from '../../move/paths.mjs';
import { brief, BRIEF_BYTES, fenceOf, main, pack, plan } from '../../move/publish-review.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const scratch = (prefix) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
};

const PRODUCT_ID = 'acme-prod-482913';
const COST = ['$', '412.37 after credits'].join('');
const HOST = 'build-07.corp.internal';
const INSTALL = Object.fromEntries(Object.keys(INSTALL_FILES).map((f) => [f, `${f}\n`]));
const FILES = {
  ...INSTALL,
  'README.md': '# the front page\n',
  'public/ROADMAP.md': '# the roadmap\n',
  'docs/guide.md': `# a guide\n\nThe project is ${PRODUCT_ID}; the bill came to ${COST}; the runner is ${HOST}.\n`,
  'docs/logo.png': 'not text\n',
  '.github/SECURITY.md': '# security\n',
  'skills/x/SKILL.md': '# a skill\n',
  'skills/x/notes.md': 'not a skill page\n',
  'lib/boundary.mjs': 'export {};\n',
  'lib/code.mjs': 'export const a = 1;\n',
  'EVALUATION.md': 'the private terms\n',
};
const FACING = ['.claude-plugin/marketplace.json', '.claude-plugin/plugin.json', '.github/SECURITY.md', 'docs/guide.md', 'LICENSE', 'README.md', 'ROADMAP.md', 'skills/rt-setup/SKILL.md', 'skills/x/SKILL.md'];

function release(files, tag = 'v1.2.3') {
  const dir = scratch('rt-1989-repo-');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  git('init', '-q', '-b', 'main');
  git('add', '-A', '-f');
  git('commit', '-q', '--no-verify', '-m', 'release');
  if (tag) git('tag', tag);
  return { dir, git };
}

const EXCLUDE = [{ path: 'EVALUATION.md', why: 'its own terms' }];
const excludeFile = () => {
  const file = path.join(scratch('rt-1989-list-'), 'exclude.json');
  fs.writeFileSync(file, JSON.stringify({ exclude: EXCLUDE }));
  return file;
};
const TABOO = parseTaboo(JSON.stringify({ patterns: [{ id: 'made-up', regex: '\\bZORBLAX\\b' }] }), 'made-up patterns');
const never = () => assert.fail('the dry run sent something');

test('[1989-939aee] the dry run on a fixture tag lists every user-facing file it would send and the brief size, and sends nothing', async () => {
  const { dir } = release(FILES);
  const lines = [];
  const code = await main(['--tag', 'v1.2.3', '--dry-run', '--repo', dir, '--exclude', excludeFile()], { log: (l) => lines.push(l), error: (l) => lines.push(l), run: never, login: never });
  assert.equal(code, 0, lines.join('\n'));
  const sends = lines.filter((l) => l.startsWith('sends\t')).map((l) => l.split('\t')[1]);
  assert.deepEqual([...sends].sort(), [...FACING].sort());
  assert.ok(lines.some((l) => /^sends\tROADMAP\.md\t\d+ bytes\tbrief 1\tpublic\/ROADMAP\.md$/.test(l)), 'an overlay names its source');
  const r = plan({ repo: dir, tag: 'v1.2.3', exclude: EXCLUDE, taboo: TABOO });
  r.done();
  assert.equal(r.briefs.length, 1);
  assert.match(lines.join('\n'), new RegExp(`^== brief 1: ${FACING.length} file\\(s\\), [\\d,]+ bytes$`, 'm'));
  assert.equal(lines.at(-1), '== the dry run sends nothing');
});

test('[1989-939aee] --at reads a commit as the tag, tagged in a scratch repository, never in the checkout', async () => {
  const { dir, git } = release(FILES, null);
  const lines = [];
  const io = { log: (l) => lines.push(l), error: (l) => lines.push(l), run: never, login: never };
  assert.equal(await main(['--tag', 'v9.9.9', '--at', 'HEAD', '--dry-run', '--repo', dir, '--exclude', excludeFile()], io), 0, lines.join('\n'));
  assert.match(lines[0], new RegExp(`^== v9\\.9\\.9 at ${git('rev-parse', 'HEAD').slice(0, 12)}: ${FACING.length} user-facing`));
  assert.equal(git('tag', '-l'), '');
  assert.equal(await main(['--tag', 'v1.2.3', '--dry-run', '--repo', dir, '--exclude', excludeFile()], io), 2, 'no such tag is usage');
});

test('[1989-f14c8d] a planted product id, a cost figure and an internal host reach the brief, and the prompt names all four kinds of finding', () => {
  const { dir } = release(FILES);
  const r = plan({ repo: dir, tag: 'v1.2.3', exclude: [], taboo: TABOO });
  r.done();
  const text = r.briefs.map((b) => b.text).join('\n');
  for (const planted of [PRODUCT_ID, COST, HOST]) assert.ok(text.includes(planted), planted);
  assert.ok(text.includes('<file path="docs/guide.md">'));
  assert.ok(text.includes('- made-up: \\bZORBLAX\\b'), "the fence's list is in the brief");
  const words = promptText('publish-review');
  for (const kind of ['1. leak:', '2. claim:', '3. wording:', '4. promise:']) assert.ok(words.includes(kind), kind);
});

test('briefs keep their files in order under the budget, a larger file alone', () => {
  // protects: a page over the budget still goes, alone, and nothing is split or dropped
  const f = (p, size) => ({ path: p, from: p, text: 'x'.repeat(size) });
  const packed = pack([f('a', 40), f('b', 50), f('c', 200), f('d', 10)], 100);
  assert.deepEqual(packed.map((b) => [b.files.map((x) => x.path), b.bytes]), [[['a', 'b'], 90], [['c'], 200], [['d'], 10]]);
  assert.ok(BRIEF_BYTES > 100_000);
  const text = brief({ tag: 'v1.2.3', commit: 'abcdef1234567890', part: 2, parts: 3, tree: '/tmp/tree', taboo: TABOO, files: [{ path: 'README.md', from: 'public/README.md', text: 'hi' }] });
  assert.match(text, /This is brief 2 of 3 for the tag v1\.2\.3, at commit abcdef123456\. The checkout you are in, \/tmp\/tree, is/);
  assert.ok(text.endsWith('<file path="README.md" from="public/README.md">\nhi\n</file>\n'));
});

test("a checkout without the fence's list, as the export leaves it, reads with none listed", () => {
  // protects: the read runs from the public repository, whose tree has no ci/test/fixtures/taboo/patterns.json
  const none = fenceOf(path.join(scratch('rt-1989-none-'), 'patterns.json'));
  assert.deepEqual(none, { patterns: [], exceptions: [] });
  assert.match(brief({ tag: 'v1.2.3', commit: 'abcdef1234567890', part: 1, parts: 1, tree: '/tmp/tree', taboo: none, files: [] }), /^- \(none listed\)$/m);
});

test('the run writes the exported tree, sends each brief to Codex there at the tag commit, and fails on a failed brief', async () => {
  // protects: the read sees the tree as published and is journalled at the release's commit, never the checkout's
  const { dir, git } = release(FILES);
  const out = scratch('rt-1989-out-');
  const calls = [];
  const run = async (o) => {
    calls.push(o);
    assert.ok(fs.existsSync(path.join(o.cwd, '.git')) && fs.existsSync(path.join(o.cwd, 'lib/code.mjs')) && !fs.existsSync(path.join(o.cwd, 'EVALUATION.md')));
    return { answer: '## Findings\nNone.', failed: calls.length > 1, row: { gate: 'FAIL (exit 1)' } };
  };
  const io = { log: () => {}, error: () => {}, run, login: () => ({ kind: 'chatgpt' }) };
  fs.mkdirSync(path.join(out, 'tree', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(out, 'tree', 'lib', 'gone.mjs'), 'an earlier run left this\n');
  assert.equal(await main(['--tag', 'v1.2.3', '--part', '1', '--repo', dir, '--exclude', excludeFile(), '--out', out], io), 0);
  assert.ok(!fs.existsSync(path.join(out, 'tree', 'lib', 'gone.mjs')), "a reused --out holds this tag's tree alone");
  assert.equal(await main(['--tag', 'v1.2.3', '--timeout', 'abc', '--dry-run', '--repo', dir, '--exclude', excludeFile()], io), 2, 'a timeout that is no number is usage');
  assert.deepEqual([calls[0].source, calls[0].head, calls[0].cwd], ['review', git('rev-parse', 'v1.2.3^{commit}'), path.join(out, 'tree')]);
  assert.equal(fs.readFileSync(path.join(out, 'brief-1', 'brief.txt'), 'utf8'), calls[0].prompt);
  assert.equal(await main(['--tag', 'v1.2.3', '--repo', dir, '--exclude', excludeFile(), '--out', scratch('rt-1989-out-')], io), 1);
  assert.equal(await main(['--tag', 'v1.2.3', '--part', '2', '--dry-run', '--repo', dir, '--exclude', excludeFile()], io), 2, 'no brief 2');
});
