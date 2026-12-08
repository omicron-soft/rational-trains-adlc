import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { deployedFunctions } from '../../quality/project-fields.mjs';
import { viewStatements } from '../../quality/sqlite-views.mjs';

// protects: a twin that is not one CREATE VIEW, or has no AS, turned into statements instead of refused (#664)
test('viewStatements: a view with a column list is one statement; anything but CREATE VIEW <name> [(…)] AS is refused', () => {
  assert.deepEqual(viewStatements('CREATE VIEW v (a, b) AS SELECT 1, 2'), [{ name: 'v', sql: 'CREATE VIEW v (a, b) AS SELECT 1, 2' }]);
  for (const sql of ['SELECT 1', 'CREATE TABLE t AS SELECT 1']) assert.throws(() => viewStatements(sql), /a twin is one CREATE VIEW <name> AS/, sql);
  assert.throws(() => viewStatements('CREATE VIEW v SELECT 1'), /^Error: v: no AS after its name$/);
});

// protects: a function's deploy time read wrong when the Management API answers it as a number, digits or a date
test("deployedFunctions: each function's last deploy in ms, whatever form the API gives it; a refusal or another shape throws", async () => {
  /** @type {string[]} */
  const asked = [];
  const answer = (/** @type {object} */ res) => async (/** @type {string} */ url, /** @type {any} */ o) => (asked.push(`${url} ${o.headers.Authorization}`), res);
  const list = [{ slug: 'a', updated_at: 5 }, { slug: 'b', updated_at: '123' }, { slug: 'c', updated_at: '2026-11-19T00:00:00Z' }];
  const got = await deployedFunctions({ token: 't', fetchImpl: /** @type {any} */ (answer({ ok: true, json: async () => list })) });
  assert.deepEqual([...got], [['a', 5], ['b', 123], ['c', Date.parse('2026-11-19T00:00:00Z')]]);
  assert.deepEqual(asked, ['https://api.supabase.com/v1/projects/exampleprodprojectrf/functions Bearer t']);
  await assert.rejects(deployedFunctions({ token: 't', fetchImpl: /** @type {any} */ (answer({ ok: false, status: 401 })) }), /^Error: HTTP 401$/);
  await assert.rejects(deployedFunctions({ token: 't', fetchImpl: /** @type {any} */ (answer({ ok: true, json: async () => ({ functions: list }) })) }), /unexpected answer/);
});
