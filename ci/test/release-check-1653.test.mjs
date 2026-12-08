import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adapterOf, cacheFile, check, CHECK_EVERY_MS, newestOf, readingOf, sourceKey, summaryOf } from '../../train/watch/release-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NOW = new Date('2026-11-27T12:00:00.000Z');
const listing = (...tags) => tags.map((t, i) => `${String(i).padStart(40, '0')}\trefs/tags/${t}`).join('\n');
const CHANGELOG = ['# changelog', '', '## 0.7.38.1 — 2026-11-28', '', '- **A fix on the way** (#2): it.', '', '## 0.7.38 — 2026-11-27', '', 'Breaking:', '', '- **The pane says a new release** (#1653): once a day.', '- Another (#1).', '', '## 0.7.37 — 2026-11-20', '', '- Old.'].join('\n');

/** A plugin root of its own version, a machine home, and a fake marketplace whose every read is counted. */
function world(running = '0.7.37') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-check-'));
  fs.mkdirSync(path.join(dir, 'plugin/.claude-plugin'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, '.claude-plugin/marketplace.json'), path.join(dir, 'plugin/.claude-plugin/marketplace.json'));
  fs.writeFileSync(path.join(dir, 'plugin/.claude-plugin/plugin.json'), JSON.stringify({ name: 'rational-trains', version: running }));
  const reads = { tags: 0, changelog: 0 };
  const market = { tags: listing('v0.7.36', 'v0.7.37', 'v0.7.38', 'v0.7.38^{}', 'not-a-version'), changelog: /** @type {string | null | Error} */ (CHANGELOG) };
  const adapter = {
    name: 'https://github.com/acme/rt.git',
    repo: 'acme/rt',
    pinned: null,
    tags: async () => (reads.tags++, market.tags instanceof Error ? Promise.reject(market.tags) : market.tags),
    changelog: async () => (reads.changelog++, market.changelog instanceof Error ? Promise.reject(market.changelog) : market.changelog),
  };
  const run = (now = NOW, a = adapter) => check({ pluginRoot: path.join(dir, 'plugin'), home: path.join(dir, 'home'), account: path.join(dir, 'account'), now, adapter: a });
  return { dir, reads, market, adapter, run, cache: () => JSON.parse(fs.readFileSync(cacheFile(path.join(dir, 'home'), adapter), 'utf8')) };
}

// protects: [1653-newer] a newer tag on the fake list is said with its one line, its What's new link and the update command
test('[1653-newer] a newer release on the tag list is shown with its summary and how to update', async () => {
  const w = world();
  try {
    assert.deepEqual(await w.run(), { state: 'newer', running: '0.7.37', latest: '0.7.38', summary: 'The pane says a new release, and 1 more change', whatsNew: 'https://github.com/acme/rt/blob/v0.7.38/CHANGELOG.md', update: 'claude plugin marketplace update rational-delivery && claude plugin update rational-trains@rational-delivery', pinned: null });
    assert.deepEqual(w.cache(), { source: sourceKey(w.adapter), checkedAt: NOW.toISOString(), latest: '0.7.38', summary: { version: '0.7.38', line: 'The pane says a new release, and 1 more change' } });
    assert.equal((await w.run(NOW, { ...w.adapter, pinned: 'v0.7.37' })).update, null, 'a pinned marketplace is moved by the copy refresh');
  } finally {
    fs.rmSync(w.dir, { recursive: true, force: true });
  }
});

// protects: [1653-equal] the newest tag equal to the plugin's own version says nothing
test('[1653-equal] an equal release is current, and nothing is shown', async () => {
  const w = world('0.7.38');
  try {
    assert.equal((await w.run()).state, 'current');
    assert.equal(readingOf({ running: '0.7.38.1', cache: { source: sourceKey(/** @type {any} */ ({ name: 'x' })), latest: '0.7.38' }, adapter: /** @type {any} */ ({ name: 'x' }), cat: { marketplace: 'm', key: 'k' } }).state, 'current', 'a manual release ahead is current too');
  } finally {
    fs.rmSync(w.dir, { recursive: true, force: true });
  }
});

// protects: [1653-offline] an offline or refused read keeps the cache, never throws, and tries again in an hour, not each minute
test('[1653-offline] offline keeps the cache, says nothing and is tried again an hour later', async () => {
  const w = world();
  try {
    w.market.tags = new Error('Could not resolve host: github.com');
    assert.equal((await w.run()).state, 'unread', 'offline with no cache: nothing to show');
    assert.equal((await w.run(new Date(NOW.getTime() + 30 * 60_000))).state, 'unread');
    assert.equal(w.reads.tags, 1, 'not tried again inside the hour');
    w.market.tags = listing('v0.7.38');
    assert.equal((await w.run(new Date(NOW.getTime() + 61 * 60_000))).latest, '0.7.38');
    w.market.tags = new Error('offline again');
    const later = new Date(NOW.getTime() + 61 * 60_000 + CHECK_EVERY_MS);
    assert.equal((await w.run(later)).state, 'newer', 'the cache is kept');
    assert.equal(w.cache().failedAt, later.toISOString());
  } finally {
    fs.rmSync(w.dir, { recursive: true, force: true });
  }
});

// protects: [1653-cache] a cache younger than a day is read without the network
test('[1653-cache] a cache younger than a day reads no tag list', async () => {
  const w = world();
  try {
    await w.run();
    await w.run(new Date(NOW.getTime() + CHECK_EVERY_MS - 1));
    assert.deepEqual(w.reads, { tags: 1, changelog: 1 });
    w.market.tags = listing('v0.7.38', 'v0.7.38.1');
    const next = await w.run(new Date(NOW.getTime() + CHECK_EVERY_MS));
    assert.deepEqual([w.reads.tags, next.latest, next.summary], [2, '0.7.38.1', 'A fix on the way'], 'a day later: read again, a fourth-part release among them');
  } finally {
    fs.rmSync(w.dir, { recursive: true, force: true });
  }
});

// protects: [1653-summary] a release whose changelog cannot be read is still shown, its line honestly unavailable
test('[1653-summary] unavailable release notes leave the summary null, and a refused read never throws', async () => {
  for (const changelog of [null, new Error('HTTP 404'), '## 0.7.37\n\n- Old.']) {
    const w = world();
    try {
      w.market.changelog = changelog;
      const r = await w.run();
      assert.deepEqual([r.state, r.summary], ['newer', null]);
    } finally {
      fs.rmSync(w.dir, { recursive: true, force: true });
    }
  }
});

// protects: the tag filter and the changelog parser take three- and four-part versions, peeled tags and noise ignored
test('#1653 the tag list and the changelog read three- and four-part versions', () => {
  assert.equal(newestOf(listing('v0.7.9', 'v0.7.10', 'v0.7.10.2', 'v0.7.10.2^{}', 'v1.0', 'release-2', 'vx')), '0.7.10.2');
  assert.equal(newestOf(''), null);
  assert.equal(summaryOf(CHANGELOG, '0.7.38.1'), 'A fix on the way');
  assert.equal(summaryOf(CHANGELOG, '0.7.37'), 'Old');
  assert.equal(summaryOf(CHANGELOG, '0.7.39'), null);
});

// protects: the release source is the marketplace Claude Code keeps, and a plugin added from none is unsourced and reads nothing
test('#1653 the source is the marketplace, and none reads nothing, fast', async () => {
  assert.deepEqual([adapterOf({ source: 'github', repo: 'acme/rt', ref: 'v0.7.37' })].map((a) => a && [a.name, a.repo, a.pinned]), [['https://github.com/acme/rt.git', 'acme/rt', 'v0.7.37']]);
  assert.equal(adapterOf({ source: 'git', url: 'https://example.com/rt.git' })?.repo, null);
  assert.equal(adapterOf({ source: 'url', url: 'https://example.com/m.json' }), null);
  assert.equal(adapterOf(null), null);
  const w = world();
  try {
    const account = path.join(w.dir, 'account');
    fs.mkdirSync(path.join(account, 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(account, 'plugins/known_marketplaces.json'), JSON.stringify({ other: { source: { source: 'github', repo: 'x/y' } } }));
    const started = Date.now();
    const cli = spawnSync(process.execPath, [path.join(ROOT, 'train/watch/release-check.mjs'), '--json', '--plugin-root', path.join(w.dir, 'plugin')], { encoding: 'utf8', env: { ...process.env, HOME: path.join(w.dir, 'home'), CLAUDE_CONFIG_DIR: account } });
    assert.equal(JSON.parse(cli.stdout).state, 'unsourced');
    assert.ok(Date.now() - started < 5_000);
    assert.equal(fs.existsSync(path.join(w.dir, 'home/.rational-trains')), false, 'nothing read, nothing cached');
  } finally {
    fs.rmSync(w.dir, { recursive: true, force: true });
  }
});
