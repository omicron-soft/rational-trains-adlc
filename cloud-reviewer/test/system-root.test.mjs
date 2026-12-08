import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { COPY_FILE as FROM_CI } from '../../ci/copy-integrity.mjs';
import { COPY_FILE, copyPrefix, inCopy, productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

// protects: a root named through a symlink read as the real path the system's own is, not ../../private/var/… nor a throw
test('#380 RT_PRODUCT_ROOT through a symlink is the real root; a path that is not there stays as named', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'system-root-'));
  try {
    const link = path.join(dir, 'link');
    fs.symlinkSync(systemRoot(), link);
    assert.equal(productRoot({ RT_PRODUCT_ROOT: link }), systemRoot());
    assert.equal(systemPrefix({ RT_PRODUCT_ROOT: link }), '');
    assert.equal(productRoot({ RT_PRODUCT_ROOT: path.join(dir, 'gone', '..', 'none') }), path.join(dir, 'none'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: one answer to "is this the system's copy", which every analyser of a product leaves out
test('#404 copyPrefix: the record at the product root makes rational-trains/ the copy; the system at the root has none', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'system-root-copy-'));
  try {
    assert.equal(FROM_CI, COPY_FILE, 'ci/copy-integrity.mjs re-exports the one name');
    assert.equal(copyPrefix(), null, 'the system tested here is its own repository');
    assert.equal(copyPrefix({ root: dir, prefix: 'rational-trains/' }), null, 'no record: not a copy');
    fs.writeFileSync(path.join(dir, COPY_FILE), 'source o/r\ncommit abc1234\n');
    assert.equal(copyPrefix({ root: dir, prefix: 'rational-trains/' }), 'rational-trains/');
    assert.equal(copyPrefix({ root: dir, prefix: '' }), null, 'the system at the root is never a copy');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const copy = 'rational-trains/';
  for (const rel of ['rational-trains', 'rational-trains/lib/a.mjs', './rational-trains/x', 'apps/web/../../rational-trains/ci/flag-context.mjs']) assert.equal(inCopy(rel, copy), true, rel);
  for (const rel of ['rational-trains-site/a.js', 'apps/web/src/rational-trains/a.js', '../rational-trains/a.mjs', 'CHANGELOG.md']) assert.equal(inCopy(rel, copy), false, rel);
  assert.equal(inCopy('rational-trains/lib/a.mjs', null), false);
  assert.equal(inCopy('lib/a.mjs'), false, 'here nothing is in a copy');
});
