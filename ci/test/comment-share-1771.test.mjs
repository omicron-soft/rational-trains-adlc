import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { COMMENTS_OVER_PCT, commentShare, kindsOf } from '../static/eslint.mjs';
import { COMMENT_RULES, fileKinds, TYPE_TAG } from '../../lib/line-kinds.mjs';
import * as railgun from '../../quality/railgun.mjs';

const FIXTURE = [
  '/**',
  ' * A JSDoc block.',
  ' * @param {number} a',
  ' * @returns {number}',
  ' */',
  'export function inc(a) {',
  '  // one more',
  '',
  '  return a + 1; // trailing: code',
  '}',
  '   ',
  "const s = '// not a comment line';",
  '',
].join('\n');

const asPatch = (text) => {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n');
};

test("#1771 fileKinds agrees with #1726's lineKinds on a fixture file, in each language the rule names", () => {
  const cases = [
    ['src/inc.mjs', FIXTURE],
    ['views/v.sql', '-- head\nSELECT 1; -- code\n\n/* block\n * @type {x}\n */\n'],
    ['ci/run.sh', '#!/bin/sh\n# say\necho hi\n\n'],
    ['docs/a.md', '# a heading is no comment here\n\ntext\n'],
  ];
  for (const [file, text] of cases) {
    const k = fileKinds(file, text);
    const r = railgun.lineKinds(file, asPatch(text));
    assert.deepEqual(
      { comment: k.comment, blank: k.blank, type_comment: k.type_comment },
      { comment: r.comment_additions, blank: r.blank_additions, type_comment: r.type_comment_additions },
      file,
    );
    assert.equal(k.code + k.comment + k.blank, text.split('\n').length - 1, `${file}: every line counted once`);
  }
  assert.deepEqual(fileKinds('src/inc.mjs', FIXTURE), { code: 4, comment: 6, blank: 2, type_comment: 2 });
});

test('#1771 the rule lives once: railgun re-exports the shared module, it defines none of its own', () => {
  assert.equal(railgun.COMMENT_RULES, COMMENT_RULES);
  assert.equal(railgun.TYPE_TAG, TYPE_TAG);
  const src = fs.readFileSync(new URL('../../quality/railgun.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /COMMENT_RULES\s*=|TYPE_TAG\s*=/);
  assert.match(fs.readFileSync(new URL('../static/eslint.mjs', import.meta.url), 'utf8'), /from '\.\.\/\.\.\/lib\/line-kinds\.mjs'/);
});

test('#1771 commentShare: the four metrics, numbers only, no path', () => {
  const files = [
    { code: 90, comment: 10, blank: 0, type_comment: 5 },
    { code: 50, comment: 30, blank: 20, type_comment: 0 },
    { code: 10, comment: 41, blank: 49, type_comment: 41 },
    { code: 0, comment: 0, blank: 0, type_comment: 0 },
  ];
  const m = commentShare(files);
  assert.deepEqual(Object.keys(m), ['comment_share_pct', 'comment_share_p90_file', 'type_comment_share_pct', 'files_over_40pct_comments']);
  assert.equal(m.comment_share_pct, 27);
  assert.equal(m.type_comment_share_pct, 56.8);
  assert.equal(m.comment_share_p90_file, 38.8, 'interpolated over the three files with lines: 10, 30, 41');
  assert.equal(m.files_over_40pct_comments, 1);
  assert.equal(COMMENTS_OVER_PCT, 40);
  assert.deepEqual(commentShare([]), { comment_share_pct: 0, comment_share_p90_file: 0, type_comment_share_pct: 0, files_over_40pct_comments: 0 });
});

// protects: [1833-2f0eed] a product's root-anchored comment rule never matching the absolute paths ESLint reads
test('#1833 kindsOf reads each file by its path from the root, so a root-anchored rule matches', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1833-kinds-'));
  try {
    fs.mkdirSync(path.join(root, 'app'));
    const file = path.join(root, 'app', 'a.weird');
    fs.writeFileSync(file, '; a note\ncode\n');
    const own = [[/^app\/.*\.weird$/, /^;/]];
    assert.deepEqual(kindsOf([file], (f) => path.relative(root, f), own), [{ code: 1, comment: 1, blank: 0, type_comment: 0 }]);
    assert.deepEqual(kindsOf([file], (f) => f, own), [{ code: 2, comment: 0, blank: 0, type_comment: 0 }]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
