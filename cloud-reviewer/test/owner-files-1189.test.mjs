import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { untouched } from '../../train/setup/rehearsal-machine.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-files-1189-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const home = path.join(dir, 'home');
const plugins = path.join(home, '.claude', 'plugins');
const cache = path.join(plugins, 'cache', 'rational-delivery');
const put = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(plugins, rel)), { recursive: true });
  fs.writeFileSync(path.join(plugins, rel), text);
};
const c = { io: { env: { HOME: home, RT_CLAUDE_ACCOUNTS: 'main=~/.claude' }, home, now: () => new Date('2026-11-17T09:30:00Z'), run: () => ({ status: 1, stdout: '', stderr: '' }) }, scratch: fs.mkdtempSync(path.join(dir, 'scratch-')), state: {} };

/** @param {() => void} act */
const during = (act) => {
  delete c.state.untouched;
  assert.equal(untouched(c, 'start'), null);
  act();
  return String(untouched(c, 'end'));
};

// protects: #1189 a trust step's marketplace and plugin cache in the owner's account fail the run: added, changed in place, a link moved, removed
test("#1189 the owner's known marketplaces and every path, content and link under the plugin cache are read", () => {
  put('cache/rational-delivery/rational-trains/0.1.0/a.txt', 'aaa\n');
  fs.symlinkSync('a.txt', path.join(cache, 'rational-trains/0.1.0/link'));
  assert.match(during(() => {}), /^✅ the owner's Claude files \(each account's settings, skills, plugin marketplaces and cache, and its trust of the scratch folder\), read at 09:30, byte-identical at its end/);
  const changed = (key) => new RegExp(`^❌ .*, changed during this run: main: ${key.replaceAll('.', '\\.')}$`);
  assert.match(during(() => put('known_marketplaces.json', '{"rational-delivery":{}}')), changed('plugins/known_marketplaces.json'));
  assert.match(during(() => put('cache/rational-delivery/rational-trains/0.1.0/a.txt', 'bbb\n')), changed('plugins/cache/rational-delivery'), 'a change in place, the size the same');
  assert.match(during(() => put('cache/rational-delivery/rational-trains/0.1.0/b.txt', '')), changed('plugins/cache/rational-delivery'));
  assert.match(during(() => fs.rmSync(path.join(cache, 'rational-trains/0.1.0/b.txt'))), changed('plugins/cache/rational-delivery'));
  assert.match(during(() => (fs.rmSync(path.join(cache, 'rational-trains/0.1.0/link')), fs.symlinkSync('elsewhere', path.join(cache, 'rational-trains/0.1.0/link')))), changed('plugins/cache/rational-delivery'));
  assert.match(during(() => put('cache/other/x', '')), changed('plugins/cache/other'));
  assert.match(during(() => fs.rmSync(cache, { recursive: true })), changed('plugins/cache/rational-delivery'));
});
