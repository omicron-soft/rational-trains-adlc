import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { codeLines, compareFile, findEspree } from '../static/comment-only.mjs';
import { product, REPO_ROOT } from '../../lib/product.mjs';

const SCRIPT = fileURLToPath(new URL('../static/comment-only.mjs', import.meta.url));
/** @type {ReturnType<typeof findEspree> | null} */
let found = null;
let noEspree = false;
try {
  found = findEspree(REPO_ROOT, product().appDir);
} catch (error) {
  noEspree = String(error.message);
}
const espree = found?.espree;
const same = (file, before, after) => compareFile(file, before, after, espree);

const JS_BASE = [
  '/**',
  ' * Adds one.',
  ' * @param {number} a the number, long described',
  ' * @returns {number}',
  ' */',
  'export function inc(a) {',
  '  // one more',
  '  if (a > 0) {',
  '    return a + 1; // positive',
  '  }',
  "  const re = /a+b/g, s = 'text', t = `x${a}y`;",
  '  return re.test(s) ? t : a;',
  '}',
  '',
].join('\n');
const edit = (from, to) => JS_BASE.replace(from, to);

test('#2161 espree comes from the app of this repository, and says so', { skip: noEspree }, () => {
  assert.match(found.from, new RegExp(`^espree \\d+\\.\\d+\\.\\d+ from ${product().appDir === '.' ? 'the repository root' : product().appDir}( via eslint)?$`));
});

test('#2161 JS: comments and formatting pass; every code change fails with its line', { skip: noEspree }, () => {
  assert.equal(same('a.mjs', JS_BASE, edit('  // one more\n', '')), null, 'a comment removed');
  assert.equal(same('a.mjs', JS_BASE, edit(' * @param {number} a the number, long described', ' * @param {number} a')), null, 'a JSDoc shortened');
  assert.equal(same('a.mjs', JS_BASE, edit('  if (a > 0) {\n    return a + 1; // positive\n  }', '  if (a > 0) {\n        return a + 1;\n    }')), null, 'a block re-indented');
  const fails = {
    'a changed string': ["'text'", "'test'"],
    'an operator': ['a + 1', 'a - 1'],
    'a removed statement': ['  if (a > 0) {\n    return a + 1; // positive\n  }\n', ''],
    'a regex literal': ['/a+b/g', '/a+b/i'],
    'a template literal': ['`x${a}y`', '`x${a}z`'],
  };
  for (const [what, [from, to]] of Object.entries(fails)) assert.match(same('a.mjs', JS_BASE, edit(from, to)) ?? '', /^line \d+: .+ became /, what);
  assert.match(same('a.mjs', JS_BASE, edit("'text'", "'test'")), /String "'text'" became String "'test'"/);
});

test('#2161 JS: a parse error in either version fails, never "comments only"', { skip: noEspree }, () => {
  assert.match(same('a.mjs', JS_BASE, `${JS_BASE}}`), /the new version does not parse/);
  assert.match(same('a.mjs', `${JS_BASE}}`, JS_BASE), /the base version does not parse/);
  assert.equal(same('a.ts', 'const a: number = 1;\n', 'const a: number = 1;\n'), null, 'identical typed source');
  assert.match(same('a.ts', 'enum E { A }\n', 'enum E { A }\n'), /^the base version: a\.ts: Node cannot strip its types: .*enum/, 'an enum the helper refuses');
  assert.match(same('a.ts', 'const a: number = 1;\n', "const a = 'x;\n"), /^the new version: a\.ts: Node cannot strip its types: /, 'a text that does not tokenize');
});

const TS_BASE = ['import { Shape } from "./shape.ts";', 'interface Box {', '  width: number;', '  height: number;', '}', 'type Pair = {', '  left: Box;', '};', '// the area', 'export const area = (b: Box): number => b.width * b.height;', ''].join('\n');
const tsEdit = (from, to) => TS_BASE.replace(from, to);

test('typed source: a comment edit passes; an annotation, a member, an import type and every directive move fail', { skip: noEspree }, () => {
  assert.equal(same('a.ts', TS_BASE, tsEdit('// the area', '// width times height\n// of a box')), null);
  assert.equal(same('a.mts', TS_BASE, tsEdit('  width: number;', '  width: number; // in pixels')), null);
  const fails = {
    'an annotation': ['(b: Box): number', '(b: Box): string'],
    'an interface member': ['  height: number;', '  height?: number;'],
    'an import made type-only': ['import { Shape }', 'import type { Shape }'],
    '@ts-expect-error added inside an interface': ['  height: number;', '  // @ts-expect-error\n  height: number;'],
    'eslint-disable-next-line added inside a type alias': ['  left: Box;', '  // eslint-disable-next-line no-x\n  left: Box;'],
  };
  for (const [what, [from, to]] of Object.entries(fails)) assert.match(same('a.ts', TS_BASE, tsEdit(from, to)) ?? '', /^line \d+: .+ became /, what);
  const marked = tsEdit('  width: number;', '  // @ts-expect-error\n  width: number;');
  assert.match(same('a.ts', marked, TS_BASE), /^line 3: "@ts-expect-error" .* became nothing$/, 'removed');
  const halves = 'const r = a! / 2;\n// halves\nconst s = b! / 3;\n';
  assert.equal(same('a.ts', halves, halves.replace('// halves', '// thirds too')), null, 'a non-null assertion before a division');
  assert.match(same('a.ts', halves, halves.replace('/ 3', '/ 4')), /^line 3: Numeric "3" became Numeric "4"$/);
  assert.match(same('a.ts', halves, halves.replace('b! /', 'b /')), /^line 3: Punctuator "!" became Punctuator "\/"$/, 'the assertion itself is a token');
  assert.match(same('a.ts', marked, tsEdit('  height: number;', '  // @ts-expect-error\n  height: number;')), /^line \d+: "@ts-expect-error" 1 lines above token \d+ became "@ts-expect-error" 1 lines above token \d+$/, 'moved to the next member');
});

// protects: the proof from a reflow that makes TypeScript read `readonly` as a member of its own
test('typed source: a line break added or removed beside an erased token fails with its line; inside code or with none added it passes', { skip: noEspree }, () => {
  const base = fs.readFileSync(new URL('fixtures/ts-ready/erased-newline.ts', import.meta.url), 'utf8');
  const reflowed = base.replace('/* note */', '/* note\n   */');
  assert.match(same('a.ts', base, reflowed) ?? '', /^line 3: no line break before Identifier "value", token \d+ became a line break before Identifier "value", token \d+$/);
  assert.match(same('a.mts', reflowed, base) ?? '', /^line 3: a line break before .* became no line break before /, 'removed');
  assert.equal(same('a.ts', base, base.replace('/* note */', '/* a longer note */')), null, 'a comment edited inside the interface');
  assert.equal(same('a.ts', base, base.replace('/** across */', '/**\n   * across\n   */')), null, 'a JSDoc grown where a line break stands');
  assert.equal(same('a.ts', base, base.replace('/* read */', '/* read\n */')), null, 'a line break between two tokens of code');
  assert.equal(same('a.mjs', 'const p = { /* note */ value: 1 };\n', 'const p = { /* note\n */ value: 1 };\n'), null, 'the same reflow in an .mjs');
});

test('#2161 JS: what tokens alone miss (a line break, a hashbang, a directive) fails', { skip: noEspree }, () => {
  assert.match(same('a.mjs', 'function f() {\n  return /*\n  */ x;\n}\n', 'function f() {\n  return x;\n}\n'), /another program/);
  assert.match(same('a.mjs', '#!/usr/bin/env node\nrun();\n', 'run();\n'), /#!\/usr\/bin\/env node/);
  assert.match(same('a.mjs', '// @ts-check\nrun();\n', 'run();\n'), /@ts-check/);
  assert.match(same('a.mjs', 'a(); // eslint-disable-line no-x\nb();\n', 'a();\n// eslint-disable-line no-x\nb();\n'), /on the line of the one before/);
  assert.match(same('a.mjs', 'a();\n// eslint-disable-next-line no-x\nb();\n', '// eslint-disable-next-line no-x\na();\nb();\n'), /above token 4 became .* above token 0/, 'a directive moved up past a statement');
  assert.match(same('a.mjs', '// eslint-disable-next-line no-x\nb();\n', '// eslint-disable-next-line no-x\n\nb();\n'), /1 lines above token 0 became .*2 lines above token 0/, 'a blank line between a next-line directive and its line');
  assert.match(same('a.mjs', '// @ts-ignore\nb();\n', '// @ts-ignore\n\nb();\n'), /@ts-ignore/);
  assert.equal(same('a.mjs', 'a(); // nosemgrep: r\n// a note\nb();\n', 'a(); // nosemgrep: r\nb();\n'), null, 'a trailing directive acts on its own line');
  assert.match(same('a.mjs', 'a(); // eslint-disable-next-line no-x\nb();\n', 'a(); // eslint-disable-next-line no-x\n// a note\nb();\n'), /1 lines above token 4, .* became .*2 lines above token 4/, 'a trailing next-line directive still acts on the next line');
  assert.match(same('a.mjs', 'a(); // @ts-expect-error\nb();\n', 'a(); // @ts-expect-error\n\nb();\n'), /@ts-expect-error/);
  assert.equal(same('a.mjs', '// @ts-check\n/**\n * A header.\n */\nb();\n', '// @ts-check\nb();\n'), null, 'a file-wide directive keeps its place, not its distance');
  assert.equal(same('a.mjs', '// eslint-disable-next-line no-x -- a long reason\nb();\n', '// eslint-disable-next-line no-x -- short\nb();\n'), null, 'only the reason changed');
  assert.equal(same('a.jsx', 'const a = <b>{/* c */}</b>;\n', 'const a = <b>{}</b>;\n'), null);
  assert.equal(same('a.js', 'const a = <b />; // c\n', 'const a = <b />;\n'), null, 'a .js file with JSX');
});

const SH = ['#!/usr/bin/env bash', '# say hello', 'set -e', '', 'echo "a # b" # trailing', "echo '#' ${x#y} $#", 'cat <<EOF', '# kept', 'EOF', 'ls \\', '  -l', ''].join('\n');

test('#2161 sh: comment lines, trailing comments and blanks pass; a # that is not a comment is code', () => {
  assert.equal(same('a.sh', SH, SH.replace('# say hello\n', '').replace(' # trailing', '').replace('\n\n', '\n')), null);
  assert.match(same('a.sh', SH, SH.replace('set -e', 'set -eu')), /^line 3: "set -e" became "set -eu"$/, 'a command change');
  assert.ok(same('a.sh', SH, SH.replace('#!/usr/bin/env bash\n', '')), 'the shebang is code');
  assert.ok(same('a.sh', SH, SH.replace('"a # b"', '"a"')), 'a # inside quotes');
  assert.ok(same('a.sh', SH, SH.replace('${x#y}', '${x}')), 'a # inside ${…}');
  assert.ok(same('a.sh', SH, SH.replace('# kept\n', '')), "a heredoc's line");
  assert.ok(same('a.sh', 'a \\\n# c\nb\n', 'a \\\nb\n'), 'a comment line that ends a continuation');
  assert.ok(same('a.sh', 'a \\ \nb\n', 'a \\\nb\n'), 'an escaped trailing space');
  assert.ok(same('a.sh', 'cat <<$(x)\n# y\n', 'cat <<$(x)\n'), 'a heredoc it cannot read: the rest is code');
  const nested = "msg=$(cat <<'EOF'\n1) first\n# heading\nEOF\n)\n";
  assert.ok(same('a.sh', nested, nested.replace('# heading\n', '')), 'a heredoc inside $(…), its body holding a ) of its own');
  assert.deepEqual(codeLines('sh', 'x="a\n# in\n" # out\n'), [
    { line: 1, text: 'x="a' },
    { line: 2, text: '# in' },
    { line: 3, text: '" # out' },
  ]);
});

test('#2161 sql: -- comments pass; a -- in a string, an identifier or a function body is code', () => {
  const sql = "-- head\nselect 'a -- b', \"c--d\", E'\\'--' -- tail\nfrom t;\ncreate function f() returns int as $$\n  -- body\n  select 1;\n$$ language sql;\n";
  assert.equal(same('a.sql', sql, sql.replace('-- head\n', '').replace(' -- tail', '')), null);
  assert.ok(same('a.sql', sql, sql.replace("'a -- b'", "'a '")), 'in a string');
  assert.ok(same('a.sql', sql, sql.replace('"c--d"', '"c"')), 'in an identifier');
  assert.ok(same('a.sql', sql, sql.replace("E'\\'--'", "E'\\'")), 'in an E string');
  assert.ok(same('a.sql', "select E'a''b\\'--c';\n", "select E'a''b\\'--d';\n"), "in an E string past a doubled ''");
  assert.ok(same('a.sql', sql, sql.replace('  -- body\n', '')), 'in a dollar-quoted body');
  assert.ok(same('a.sql', sql, sql.replace('from t', 'from u')), 'a code change');
});

test('#2161 any other file is not comments only', () => {
  assert.match(same('README.md', '# a\n', '# b\n'), /not a file whose comments/);
});

function postMoveRepo({ withEspree }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-only-'));
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
  const write = (files) => Object.entries(files).forEach(([f, text]) => fs.writeFileSync(path.join(dir, f), text));
  write({ 'package.json': '{ "private": true, "devDependencies": { "espree": "*" } }\n', 'rational-trains.product.conf': 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n', '.gitignore': 'node_modules/\n', 'a.mjs': JS_BASE, 'b.sh': SH });
  if (withEspree) {
    const at = found.file.lastIndexOf(`${path.sep}node_modules${path.sep}espree${path.sep}`);
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.symlinkSync(found.file.slice(0, at + `${path.sep}node_modules${path.sep}espree`.length), path.join(dir, 'node_modules', 'espree'), 'dir');
  }
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'cleanup');
  const commit = (files) => {
    write(files);
    git('add', '-A');
    git('commit', '-qm', 'change');
  };
  const run = () => spawnSync(process.execPath, [SCRIPT, '--base', 'main'], { cwd: dir, encoding: 'utf8' });
  return { dir, commit, run, git };
}

test('#2161 the command, from a copy with no app (the post-move layout): espree from the root, each verdict', { skip: noEspree }, () => {
  const repo = postMoveRepo({ withEspree: true });
  try {
    repo.commit({ 'a.mjs': edit('  // one more\n', ''), 'b.sh': SH.replace('# say hello\n', '') });
    let r = repo.run();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^comments only: 2 files \(espree \d+\.\d+\.\d+ from the repository root\)\n$/);
    const link = path.join(repo.dir, 'link.mjs');
    fs.symlinkSync(SCRIPT, link);
    const viaLink = spawnSync(process.execPath, [link, '--base', 'main'], { cwd: repo.dir, encoding: 'utf8' });
    fs.rmSync(link);
    assert.equal(viaLink.stdout, r.stdout, 'run through a symlink, it still runs');
    repo.commit({ 'b.sh': SH.replace('set -e', 'set -eu') });
    r = repo.run();
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^not comments only: b\.sh: line \d+: "set -e" became "set -eu"\n$/);
    repo.git('reset', '-q', '--hard', 'HEAD~1');
    repo.commit({ 'c.mjs': 'export {};\n' });
    r = repo.run();
    assert.equal(r.status, 1);
    assert.match(r.stdout, /c\.mjs: added/);
    repo.git('reset', '-q', '--hard', 'HEAD~1');
    repo.git('mv', 'a.mjs', 'd.mjs');
    repo.commit({});
    assert.match(repo.run().stdout, /d\.mjs: renamed/);
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});

test('#2161 the command with no espree anywhere stops, never "comments only"', () => {
  const repo = postMoveRepo({ withEspree: false });
  try {
    const r = repo.run();
    assert.equal(r.status, 2);
    assert.match(r.stderr, /espree is installed neither/);
    assert.doesNotMatch(r.stdout, /comments only/);
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});
