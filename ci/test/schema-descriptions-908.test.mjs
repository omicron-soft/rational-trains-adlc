import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCHEMA = fileURLToPath(new URL('../../quality/schema/', import.meta.url));
const LIMIT = 1024;

/** @param {any[]} fields @param {string} at @returns {string[]} */
const tooLong = (fields, at) => fields.flatMap((f) => [
  ...((f.description ?? '').length > LIMIT ? [`${at}${f.name}: ${f.description.length}`] : []),
  ...(Array.isArray(f.fields) ? tooLong(f.fields, `${at}${f.name}.`) : []),
]);

// protects: a column description over BigQuery's limit, which stops every deployment's setup.sh --tables
test('#908 every column description in quality/schema is at most 1024 characters', () => {
  const files = fs.readdirSync(SCHEMA).filter((f) => f.endsWith('.json'));
  assert.ok(files.length > 0);
  const over = files.flatMap((f) => tooLong(JSON.parse(fs.readFileSync(path.join(SCHEMA, f), 'utf8')), `${f} `));
  assert.deepEqual(over, []);
});
