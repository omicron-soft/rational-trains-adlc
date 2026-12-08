import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main, renderTypes, TYPES_FILE } from '../../quality/schema-types.mjs';
import { journalTables, SCHEMA_DIR } from '../../quality/sqlite-schema.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-schema-types-'));
  made.push(dir);
  return dir;
};

function cli(argv, io = {}) {
  const out = [];
  const err = [];
  const code = main(argv, { log: (s) => out.push(s), err: (s) => err.push(s), ...io });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

function schemaWith(table, change) {
  const dir = tmp();
  fs.cpSync(SCHEMA_DIR, dir, { recursive: true });
  const file = path.join(dir, `${table}.json`);
  fs.writeFileSync(file, JSON.stringify(change(JSON.parse(fs.readFileSync(file, 'utf8')))));
  return dir;
}

const membersOf = (text, block, table) => {
  const body = text.slice(text.indexOf(`export interface ${block} {`));
  const start = body.indexOf(`  ${table}: {\n`);
  return body.slice(start, body.indexOf('  };', start)).split('\n').slice(1).map((l) => l.trim()).filter(Boolean);
};

test('schema-types: --check passes on the tree', () => {
  const got = cli(['--check']);
  assert.equal(got.code, 0, got.err);
});

// protects: a column added to a schema and not to the declarations fails the check, never passes as current
test('schema-types: --check exits 1 on a schema with a column the declarations lack, and --write makes it current', () => {
  const dir = schemaWith('train_inputs', (fields) => [...fields, { name: 'said_by', type: 'STRING', mode: 'NULLABLE' }]);
  const stale = cli(['--check'], { dir });
  assert.equal(stale.code, 1);
  assert.match(stale.err, /is stale: .* Run node quality\/schema-types\.mjs --write/);
  const file = path.join(tmp(), 'types', 'journal.generated.d.ts');
  assert.equal(cli(['--write'], { dir, file }).code, 0);
  assert.equal(cli(['--check'], { dir, file }).code, 0);
  assert.ok(membersOf(fs.readFileSync(file, 'utf8'), 'InputRows', 'train_inputs').includes('said_by?: StringCell | null;'));
});

test('schema-types: every table has its stored row and its writer input', () => {
  const text = fs.readFileSync(TYPES_FILE, 'utf8');
  for (const table of journalTables()) {
    const columns = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, `${table}.json`), 'utf8')).map((f) => f.name);
    assert.deepEqual(membersOf(text, 'StoredRows', table).map((m) => m.split(/\??:/)[0]), columns, `${table}: stored`);
    assert.deepEqual(membersOf(text, 'InputRows', table).map((m) => m.split(/\??:/)[0]), columns, `${table}: input`);
  }
  assert.match(text, /^export type Input<T extends Table> = Omit<InputRows\[T\], 'repo' \| 'rt_version' \| 'plugin_version' \| 'node_version' \| 'settings_digest'>;$/m);
});

// protects: the stored row and the writer input differ by mode as both stores accept rows
test('schema-types: REQUIRED, NULLABLE and REPEATED columns, stored and written; a query result is a RawRow', () => {
  const text = renderTypes();
  const stored = membersOf(text, 'StoredRows', 'findings');
  const input = membersOf(text, 'InputRows', 'findings');
  assert.ok(stored.includes('head: StringCell;') && input.includes('head: StringCell;'));
  assert.ok(stored.includes('pr: IntegerCell | null;') && input.includes('pr?: IntegerCell | null;'));
  assert.ok(stored.includes('overlap_ids: StringCell[];') && input.includes('overlap_ids?: StringCell[];'));
  assert.match(text, /^export type RawCell = string \| null \| \{ v: string \| null \}\[\];$/m);
  assert.match(text, /^export type RawRow = Record<string, RawCell>;$/m);
});

test('schema-types: a type or a mode it cannot declare throws, naming the column', () => {
  const geography = schemaWith('train_inputs', (fields) => [...fields, { name: 'where', type: 'GEOGRAPHY', mode: 'NULLABLE' }]);
  assert.throws(() => renderTypes({ dir: geography }), /train_inputs\.where: no declaration for BigQuery's GEOGRAPHY/);
  const record = schemaWith('train_inputs', (fields) => [...fields, { name: 'parts', type: 'STRING', mode: 'RECORD' }]);
  assert.throws(() => renderTypes({ dir: record }), /train_inputs\.parts: no declaration for the mode RECORD/);
});

test('schema-types: anything but --write or --check is its usage', () => {
  for (const argv of [[], ['--show'], ['--check', '--write']]) assert.equal(cli(argv).code, 64, argv.join(' '));
});
