import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { loadSettings } from '../../lib/settings.mjs';
import { readState, stateDbFile } from '../../lib/state-db.mjs';
import { CACHE_ROW, cacheStore, readCache, readUsage, sqliteCache, writeCache } from '../../train/usage.mjs';
import { fakeUsage, gateHome, OK } from './fake-usage-endpoint.mjs';

const NOW = 1_800_000_000_000;
const reading = (left, ageS = 0) => ({ read_at: NOW / 1000 - ageS, read_at_iso: '?', five_hour: { left, resets_at: 'r' }, seven_day: { left: left + 1, resets_at: 'w' } });

test('#220 files is the default; under it nothing makes a state.db, and GATE_USAGE_CACHE keeps the file under sqlite', () => {
  assert.equal(loadSettings({ env: {}, root: null, localDir: null }).get('stateStore'), 'files');
  const h = gateHome();
  try {
    const store = cacheStore({ HOME: h.home, RT_STATE_STORE: 'files' });
    store.write(reading(40), null);
    assert.deepEqual(store.read(NOW, null)?.c.five_hour, { left: 40, resets_at: 'r' });
    assert.ok(fs.existsSync(h.cache));
    const file = path.join(h.home, 'test-cache.json');
    cacheStore({ HOME: h.home, RT_STATE_STORE: 'sqlite', GATE_USAGE_CACHE: file }).write(reading(30), null);
    assert.equal(readCache(file, NOW)?.c.five_hour.left, 30);
    assert.equal(fs.existsSync(stateDbFile(h.home)), false);
  } finally {
    h.done();
  }
});

// protects: the same writes give readCache the same { c, age } per account from state.db as from the file
test('#220 under sqlite the usage cache reads as the file does, per account', () => {
  const h = gateHome();
  try {
    const store = cacheStore({ HOME: h.home, RT_STATE_STORE: 'sqlite' });
    const writes = [[null, reading(50, 10)], ['/acc/b', reading(20, 30)], [null, reading(45, 5)], ['/acc/c', reading(70, 2)], ['/acc/b', reading(25, 1)]];
    for (const [key, c] of writes) {
      store.write(c, key);
      writeCache(h.cache, c, key);
    }
    for (const key of [null, '/acc/b', '/acc/c', '/acc/none']) assert.deepEqual(store.read(NOW, key), readCache(h.cache, NOW, key), String(key));
    assert.equal(store.read(NOW, '/acc/b')?.c.five_hour.left, 25);
    assert.deepEqual(Object.keys(/** @type {any} */ (readState(CACHE_ROW, { file: stateDbFile(h.home) })).accounts), ['/acc/b', '/acc/c']);
  } finally {
    h.done();
  }
});

// protects: two deployments of one machine, one on files and one on sqlite, share one reading per account (#365)
test('#365 files and sqlite deployments share one reading: each reads the newer of the row and the file', () => {
  const h = gateHome();
  try {
    const onFiles = cacheStore({ HOME: h.home, RT_STATE_STORE: 'files' });
    const onSqlite = cacheStore({ HOME: h.home, RT_STATE_STORE: 'sqlite' });
    onFiles.write(reading(60, 20), null);
    onFiles.write(reading(15, 20), '/acc/b');
    assert.equal(onSqlite.read(NOW, '/acc/b')?.c.five_hour.left, 15);
    onSqlite.write(reading(40, 10), null);
    assert.equal(onFiles.read(NOW, null)?.c.five_hour.left, 40, "a files deployment sees the sqlite deployment's reading");
    onFiles.write(reading(99, 0), null);
    assert.equal(onSqlite.read(NOW, null)?.c.five_hour.left, 99, "a sqlite deployment sees the files deployment's newer reading");
    onSqlite.write(reading(33, 0), '/acc/c');
    assert.deepEqual([onFiles.read(NOW, '/acc/c')?.c.five_hour.left, onSqlite.read(NOW, '/acc/b')?.c.five_hour.left], [33, 15]);
    writeCache(h.cache, reading(5, 50), '/acc/c');
    assert.equal(onSqlite.read(NOW, '/acc/c')?.c.five_hour.left, 33, "an older file reading never hides the row's newer one");
  } finally {
    h.done();
  }
});

// protects: a broken state.db is no cache, so the gate asks the endpoint as it does for a broken file
test('#220 an unreadable state.db reads as no cache, and readUsage asks the endpoint', async () => {
  const usage = await fakeUsage([OK(70, 40)]);
  const h = gateHome();
  try {
    const env = { HOME: h.home, GATE_USAGE_URL: usage.url, RT_STATE_STORE: 'sqlite' };
    const first = await readUsage({ env });
    assert.match(first[0], /^70% left, resets /);
    assert.match((await readUsage({ env }))[2], /^read \d+ s ago$/, 'the second read is the shared minute');
    assert.equal(usage.requests(), 1);
    assert.equal(readCache(h.cache, Date.now())?.c.five_hour.left, 70, 'under sqlite usage-cache.json is written too');

    fs.mkdirSync(path.join(h.home, 'broken', '.rational-trains'), { recursive: true });
    fs.writeFileSync(stateDbFile(path.join(h.home, 'broken')), 'not a database, not at all, not even a header');
    const brokenJson = path.join(h.home, 'broken', 'usage-cache.json');
    const broken = sqliteCache(stateDbFile(path.join(h.home, 'broken')), brokenJson);
    assert.equal(broken.read(NOW, null), null);
    assert.doesNotThrow(() => broken.write(reading(10), null));
    assert.equal(broken.read(NOW, null)?.c.five_hour.left, 10, 'the file stands when state.db cannot');
    fs.rmSync(brokenJson);
    const asked = await readUsage({ env, store: broken });
    assert.match(asked[0], /^70% left, resets /);
    assert.equal(asked[2], '');
    assert.equal(usage.requests(), 2);
  } finally {
    usage.close();
    h.done();
  }
});
