// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';

const SCRIPT = path.join(systemRoot(), 'quality/effort-check.mjs');

/** @param {string} dir @returns {string[]} */
const filesUnder = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath ?? d.path, d.name));

// protects: [2110-7724f5] a "READ ONLY" check that made a SQLite journal, its tables and views, where there was none
test('[2110-7724f5] effort-check on a SQLite deployment with no journal says it only reads, says there is none, exits 0 and creates nothing', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2110-effort-')));
  try {
    const env = { ...process.env, RT_GCP_PROJECT: 'none', HOME: home, RT_TEST_REAL_HOME: home, RT_DEPLOYMENT: '', RT_CLAUDE_ACCOUNTS: `main=${path.join(home, 'claude')}` };
    const r = spawnSync(process.execPath, [SCRIPT], { cwd: systemRoot(), env, encoding: 'utf8', timeout: 60_000 });
    assert.deepEqual(filesUnder(home), [], 'nothing created under HOME');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const lines = r.stdout.trim().split('\n');
    assert.equal(lines[0], "effort-check: reads only (the journal's cars rows and this machine's session logs); writes nothing");
    assert.ok(lines.slice(1).some((l) => /SQLite journal/i.test(l)), `a line says there is no SQLite journal yet: ${r.stdout}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// protects: [2110-7724f5] query() opening the writer's journal, which makes it ready (tables and views) on a read
test('[2110-7724f5] effort-check reads through readOnlyQuery(), never query()', () => {
  const source = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(source, /\breadOnlyQuery\s*\(/, 'it reads through readOnlyQuery()');
  assert.doesNotMatch(source, /(?<![\w.])query\s*\(/, 'no read through query()');
});
