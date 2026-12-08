import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMigration, migrationFiles, migrationsDir, unapplied, checkLedgers, checkTables, describe, PROJECTS } from '../../quality/migration-ledger.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

test('reads a migration file name, and nothing else', () => {
  assert.deepEqual(parseMigration('20261013000000_eligibility_confirmations.sql'), { version: '20261013000000', name: 'eligibility_confirmations' });
  assert.equal(parseMigration('README.md'), null);
  assert.equal(parseMigration('2026_short.sql'), null);
});

test("lists the repo's own files, oldest first", { skip: migrationsDir() == null ? 'the product names no migrations folder' : notHeld(migrationsDir()) }, () => {
  const files = migrationFiles();
  assert.ok(files.length > 30);
  assert.ok(files.some((f) => f.version === '20261012000000' && f.name === 'terms_acceptances'));
  assert.deepEqual([...files].sort((a, b) => a.version.localeCompare(b.version)), files);
});

test('a file is unapplied when its version has no row; a row with no file is not its business', () => {
  const files = [{ version: '1', name: 'a' }, { version: '2', name: 'b' }];
  assert.deepEqual(unapplied(files, ['1', '99']), [{ version: '2', name: 'b' }]);
  assert.deepEqual(unapplied(files, ['1', '2']), []);
});

const files = [{ version: '20261012000000', name: 'terms_acceptances' }, { version: '20261013000000', name: 'eligibility_confirmations' }];
const fakeFetch = (byRef) => async (url, init) => {
  const ref = url.match(/projects\/([^/]+)\//)[1];
  assert.equal(init.headers.Authorization, 'Bearer t0ken');
  const answer = byRef[ref];
  if (answer instanceof Error) return { ok: false, status: 500, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => answer.map((version) => ({ version })) };
};

test('names what is missing per environment', async () => {
  const result = await checkLedgers({
    files,
    token: 't0ken',
    fetchImpl: fakeFetch({ [PROJECTS.dev]: ['20261012000000', '20261013000000'], [PROJECTS.prod]: ['20261012000000'] }),
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.envs.dev.missing, []);
  assert.deepEqual(result.envs.prod.missing, [{ version: '20261013000000', name: 'eligibility_confirmations' }]);
  assert.deepEqual(describe(result), [
    '== migrations on dev: every file has a ledger row',
    '!! migrations on prod: 1 file(s) not applied: 20261013000000_eligibility_confirmations. Apply by hand (CLAUDE.md), dev first.',
  ]);
});

test('is ok only when both answer with every file', async () => {
  const all = ['20261012000000', '20261013000000'];
  assert.equal((await checkLedgers({ files, token: 't0ken', fetchImpl: fakeFetch({ [PROJECTS.dev]: all, [PROJECTS.prod]: all }) })).ok, true);
  const failed = await checkLedgers({ files, token: 't0ken', fetchImpl: fakeFetch({ [PROJECTS.dev]: all, [PROJECTS.prod]: new Error('down') }) });
  assert.equal(failed.ok, false);
  assert.match(describe(failed)[1], /^== migrations on prod: could not check \(HTTP 500\)$/);
});

test('asks only the environments it is given', async () => {
  const asked = [];
  const result = await checkLedgers({
    files,
    token: 't0ken',
    projects: { dev: PROJECTS.dev },
    fetchImpl: async (url, init) => {
      asked.push(url.match(/projects\/([^/]+)\//)[1]);
      return { ok: true, status: 200, json: async () => [{ version: '20261012000000' }, { version: '20261013000000' }] };
    },
  });
  assert.deepEqual(asked, [PROJECTS.dev]);
  assert.deepEqual(Object.keys(result.envs), ['dev']);
  assert.equal(result.ok, true);
});

test('checkTables reads the schema and fails unless every table is on both environments', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    const ref = url.match(/projects\/([^/]+)\//)[1];
    seen.push(JSON.parse(init.body).query);
    const row = ref === PROJECTS.dev ? { terms_acceptances: true, eligibility_confirmations: true } : { terms_acceptances: true, eligibility_confirmations: false };
    return { ok: true, status: 200, json: async () => [row] };
  };
  const result = await checkTables(['terms_acceptances', 'eligibility_confirmations'], { token: 't0ken', fetchImpl });
  assert.equal(result.ok, false);
  assert.deepEqual(result.envs.dev.missing, []);
  assert.deepEqual(result.envs.prod.missing, ['eligibility_confirmations']);
  assert.match(seen[0], /to_regclass\('public\.terms_acceptances'\) is not null as "terms_acceptances"/);
  await assert.rejects(() => checkTables(["x'; drop table y; --"], { token: 't0ken', fetchImpl }));
});

test('never throws when the migrations directory cannot be read', async () => {
  const result = await checkLedgers({ dir: '/nonexistent/supabase/migrations', token: 't0ken', fetchImpl: async () => assert.fail('no request without files') });
  assert.equal(result.ok, false);
  assert.match(describe(result)[0], /^== migrations on dev: could not check \(no migrations directory \(ENOENT\): RT_MIGRATIONS_DIR in rational-trains\.product\.conf names a folder that is not there; none for a product with no migrations\)$/);
});
