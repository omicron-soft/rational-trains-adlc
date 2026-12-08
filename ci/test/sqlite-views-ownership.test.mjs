import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { ensureTables } from '../../quality/sqlite-schema.mjs';
import { ensureViews, readTwin } from '../../quality/sqlite-views.mjs';

const N = '0.7.10';
const OLDER = '0.7.9';
const NEWER_TWINS = [readTwin('v_one', 'CREATE VIEW v_one AS SELECT 1 AS x, 2 AS y'), readTwin('v_two', 'CREATE VIEW v_two AS SELECT 2 AS x')];
const OLDER_TWINS = [readTwin('v_one', 'CREATE VIEW v_one AS SELECT 1 AS x')];

const views = (db) => db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY name").all().map((r) => [r.name, r.sql]);
const stamp = (db) => Object.fromEntries(db.prepare("SELECT key, value FROM _meta WHERE key IN ('views', 'views_version')").all().map((r) => [r.key, r.value]));
const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const journal = () => {
  const file = path.join(dirs[dirs.push(fs.mkdtempSync(path.join(os.homedir(), 'rt-930-'))) - 1], 'journal.db');
  const db = openDatabase(file);
  ensureTables(db);
  return { db, file };
};

/** @param {string} file @param {string} version @param {[string, string][]} sources */
function openIn(file, version, sources) {
  const open = [
    "import { openDatabase } from './lib/sqlite.mjs'; import { ensureTables } from './quality/sqlite-schema.mjs'; import { ensureViews, readTwin } from './quality/sqlite-views.mjs';",
    `const db = openDatabase(${JSON.stringify(file)}); ensureTables(db);`,
    `console.log(JSON.stringify(ensureViews(db, { version: ${JSON.stringify(version)}, all: ${JSON.stringify(sources)}.map(([n, s]) => readTwin(n, s)) })));`,
  ].join('\n');
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', open], { cwd: systemRoot(), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

// protects: an older process dropping a newer one's views at its open, and the newer one making them again at its next
test("a fresh older process keeps the newer version's views, and the newer one reads them again with no rebuild", () => {
  const { db, file } = journal();
  assert.deepEqual(ensureViews(db, { version: N, all: NEWER_TWINS }), ['v_one', 'v_two']);
  const [held, stamped] = [views(db), stamp(db)];
  assert.equal(stamped.views_version, N);
  assert.deepEqual(openIn(file, OLDER, OLDER_TWINS.map((t) => [t.name, t.sql])), []);
  assert.deepEqual([views(db), stamp(db)], [held, stamped]);
  assert.deepEqual(ensureViews(db, { version: N, all: NEWER_TWINS }), []);
  assert.deepEqual(db.prepare('SELECT y FROM v_one').all().map((r) => r.y), [2]);
});

// protects: a journal made before the stamp, an older stamp or a developer's other hash left with views not its own
test('no stamp, an older stamp, or the same version with another hash is rebuilt and stamped with this version', () => {
  const { db } = journal();
  assert.deepEqual(ensureViews(db, { version: OLDER, all: OLDER_TWINS }), ['v_one']);
  db.exec("DELETE FROM _meta WHERE key = 'views_version'");
  assert.deepEqual(ensureViews(db, { version: OLDER, all: OLDER_TWINS }), ['v_one'], 'a journal with no views_version');
  assert.equal(stamp(db).views_version, OLDER);
  assert.deepEqual(ensureViews(db, { version: N, all: NEWER_TWINS }), ['v_one', 'v_two'], 'an older stamp');
  assert.equal(stamp(db).views_version, N);
  const other = [readTwin('v_one', 'CREATE VIEW v_one AS SELECT 3 AS x')];
  assert.deepEqual(ensureViews(db, { version: N, all: other }), ['v_one'], 'the same version, another hash');
  assert.deepEqual(views(db), [['v_one', 'CREATE VIEW v_one AS SELECT 3 AS x']]);
  db.exec("UPDATE _meta SET value = 'not a version' WHERE key = 'views_version'");
  assert.deepEqual(ensureViews(db, { version: OLDER, all: OLDER_TWINS }), ['v_one'], 'a stamp that is no version');
  assert.equal(stamp(db).views_version, OLDER);
});

// protects: a process whose VERSION is unreadable taking a stamped journal's views, or stamping a guess
test('a process of no known version keeps stamped views, and stamps none when it makes them', () => {
  const { db } = journal();
  ensureViews(db, { version: N, all: NEWER_TWINS });
  assert.deepEqual(ensureViews(db, { version: null, all: OLDER_TWINS }), []);
  assert.equal(views(db).length, 2);
  db.exec("DELETE FROM _meta WHERE key = 'views_version'");
  assert.deepEqual(ensureViews(db, { version: null, all: OLDER_TWINS }), ['v_one']);
  assert.equal(stamp(db).views_version, undefined);
  assert.deepEqual(ensureViews(db, { version: null, all: OLDER_TWINS }), []);
});
