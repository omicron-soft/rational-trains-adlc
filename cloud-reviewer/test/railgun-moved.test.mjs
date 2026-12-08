import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { diffRows, MOVED_MIN_LINES, movedBlocks, NO_MOVES } from '../../quality/railgun.mjs';
import * as railgun from '../../quality/railgun.mjs';
import { humanHours, kindOf, movedLines } from '../../quality/human.mjs';
import { prSize } from '../../quality/pr-size.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();

/** A `pulls/N/files` item whose one hunk is `lines`, each with its sign. @param {string} filename @param {string[]} lines */
const item = (filename, lines) => {
  const add = lines.filter((l) => l.startsWith('+')).length;
  const del = lines.filter((l) => l.startsWith('-')).length;
  const ctx = lines.length - add - del;
  return { filename, status: 'modified', additions: add, deletions: del, patch: [`@@ -1,${del + ctx} +1,${add + ctx} @@`, ...lines].join('\n') };
};
const sign = (/** @type {string} */ s, /** @type {string[]} */ lines) => lines.map((l) => s + l);
const counts = (/** @type {Map<string, any>} */ moves) => Object.fromEntries([...moves].map(([name, m]) => [name, [m.moved_additions, m.moved_deletions]]));

const FN = ['/**', ' * Adds one.', ' * @param {number} x', ' */', 'export function inc(x) {', '', '  const y = x + 1;', '  return y;', '}'];

test('#1730 movedBlocks: a function moved to a new file, and within its own file, counts its code lines', () => {
  const moved = movedBlocks([item('src/big.js', [' keep();', ...sign('-', FN), ' more();']), item('src/inc.js', sign('+', FN))]);
  assert.deepEqual(counts(moved), { 'src/big.js': [0, 4], 'src/inc.js': [4, 0] });

  const twice = movedBlocks([item('src/a.js', [...sign('-', FN), ' x();', ...sign('-', FN)]), item('src/b.js', sign('+', FN))]);
  assert.deepEqual(counts(twice), { 'src/a.js': [0, 4], 'src/b.js': [4, 0] });

  const within = { filename: 'src/one.js', status: 'modified', additions: 9, deletions: 9, patch: ['@@ -1,10 +1,1 @@', ...sign('-', FN), ' keep();', '@@ -40,1 +31,10 @@', ' other();', ...sign('+', FN)].join('\n') };
  assert.deepEqual(counts(movedBlocks([within])), { 'src/one.js': [4, 4] });
});

test('#1730 movedBlocks: the same block re-indented counts', () => {
  const deeper = FN.map((l) => (l ? `    ${l.replace(' + ', '  +  ')}` : l));
  assert.deepEqual(counts(movedBlocks([item('src/a.js', sign('-', FN)), item('src/b.js', sign('+', deeper))])), { 'src/a.js': [0, 4], 'src/b.js': [4, 0] });
});

test('#1730 movedBlocks: a 2-line coincidence and a run of blank and comment lines are not moves', () => {
  assert.equal(MOVED_MIN_LINES, 3);
  const two = ['  }', '  return null;'];
  assert.deepEqual(counts(movedBlocks([item('src/a.js', sign('-', [...two, 'a();'])), item('src/b.js', sign('+', [...two, 'b();']))])), { 'src/a.js': [0, 0], 'src/b.js': [0, 0] });
  const notes = ['// one', '', '// two', '/*', ' * three', ' */', '', '// four'];
  assert.deepEqual(counts(movedBlocks([item('src/a.js', sign('-', notes)), item('src/b.js', sign('+', notes))])), { 'src/a.js': [0, 0], 'src/b.js': [0, 0] });
  const sql = ['-- one', '-- two', 'SELECT 1;'];
  assert.deepEqual(counts(movedBlocks([item('v/a.sql', sign('-', sql)), item('v/b.sql', sign('+', sql))])), { 'v/a.sql': [0, 0], 'v/b.sql': [0, 0] });
});

test('#1730 movedBlocks: a block moved from code into a test is no move', () => {
  assert.deepEqual(counts(movedBlocks([item('src/a.js', sign('-', FN)), item('src/a.test.js', sign('+', FN))])), { 'src/a.js': [0, 0], 'src/a.test.js': [0, 0] });
  assert.deepEqual(counts(movedBlocks([item('test/a.mjs', sign('-', FN)), item('test/b.mjs', sign('+', FN))])), { 'test/a.mjs': [0, 4], 'test/b.mjs': [4, 0] });
});

test('#1936 movedBlocks: a block moved into a generated file (dist/) is no move, and stays in the bare figure', () => {
  const mjml = ['<mj-section>', '<mj-column>', '<mj-text>Your code is {{ .Token }}</mj-text>', '</mj-column>', '</mj-section>'];
  const files = [item('packages/mail-templates/src/invite.mjml', sign('-', mjml)), item('packages/mail-templates/dist/invite.html', sign('+', mjml))];
  assert.deepEqual(counts(movedBlocks(files)), { 'packages/mail-templates/src/invite.mjml': [0, 0], 'packages/mail-templates/dist/invite.html': [0, 0] });
  const { bare, moved, code, generated } = prSize(files);
  assert.deepEqual({ bare, moved, code, generated }, { bare: 5, moved: 0, code: 5, generated: 5 });
  assert.deepEqual(counts(movedBlocks([files[0], item('packages/mail-templates/src/invite.html', sign('+', mjml))])), { 'packages/mail-templates/src/invite.mjml': [0, 5], 'packages/mail-templates/src/invite.html': [5, 0] });
});

test('#1936 kindOf skips the size classes\' generated files: no hours for dist/', () => {
  assert.deepEqual(['packages/mail-templates/dist/invite.html', 'yarn.lock', 'a/b.generated.json', 'VERSION', 'package.json'].map(kindOf), ['skip', 'skip', 'skip', 'skip', 'skip']);
  assert.equal(kindOf('packages/mail-templates/src/invite.mjml'), 'code');
  const dist = [{ path: 'packages/mail-templates/dist/invite.html', additions: 400, deletions: 0 }];
  assert.equal(humanHours({ files: dist }), 1);
  assert.deepEqual([...movedLines([{ path: 'src/a.mjml', added: [], deleted: ['<mj-text>x</mj-text>'] }, { path: 'dist/a.html', added: ['<mj-text>x</mj-text>'], deleted: [] }])], [['src/a.mjml', { added: 0, deleted: 0 }]]);
});

test('#1730 movedBlocks: no patch is NULL, a lock file moves nothing, and diffRows writes both columns', () => {
  const files = [
    item('src/a.js', sign('-', FN)),
    item('package-lock.json', sign('+', FN)),
    { filename: 'big.js', status: 'modified', additions: 3000, deletions: 0 },
    { filename: 'cut.js', status: 'modified', additions: 9, deletions: 0, patch: '@@ -0,0 +1,9 @@\n+x();' },
  ];
  assert.deepEqual(counts(movedBlocks(files)), { 'src/a.js': [0, 0], 'package-lock.json': [0, 0], 'big.js': [null, null], 'cut.js': [null, null] });
  assert.deepEqual(NO_MOVES, { moved_additions: null, moved_deletions: null });
  const rows = diffRows({ pr: 1730, head: 'a'.repeat(40), files: [...files, item('src/b.js', sign('+', FN))], warn: () => {} });
  assert.deepEqual(
    rows.map((r) => [r.path, r.moved_additions, r.moved_deletions]),
    [
      ['src/a.js', 0, 4],
      ['package-lock.json', 0, 0],
      ['big.js', null, null],
      ['cut.js', null, null],
      ['src/b.js', 4, 0],
    ],
  );
});

test('#1730 the schema: moved_additions and moved_deletions NULLABLE INTEGER; one movedLines, in human.mjs', () => {
  const columns = JSON.parse(fs.readFileSync(path.join(systemRoot(), 'quality/schema/car_diffs.json'), 'utf8'));
  for (const name of Object.keys(NO_MOVES)) {
    const c = columns.find((col) => col.name === name);
    assert.deepEqual([c?.type, c?.mode], ['INTEGER', 'NULLABLE'], name);
    assert.match(c.description, /NULL when GitHub sent no patch/, name);
  }
  assert.equal(typeof movedLines, 'function');
  assert.ok(!('movedLines' in railgun));
});
