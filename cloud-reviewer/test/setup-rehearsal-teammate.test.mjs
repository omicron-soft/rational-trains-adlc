import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { created, names, onMain, viaPlugin } from '../../ci/test/fixtures/rehearsal-world.mjs';

// protects: #777 the teammate rung reads the session, not the files: no registration is ❌, and so is a skill listed twice; a write into the owner's Claude files is ❌ too
test("#777 the teammate rung: no registration, or a skill listed twice, is ❌; a change to the owner's files fails the run", async () => {
  const w = await created();
  const [one] = names(1);
  w.set({ noRegister: true, leak: true });
  const r = await viaPlugin(w);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, new RegExp(`❌ ${one} teammate: the fresh clone's \\.claude/settings\\.json does not register rational-delivery and enable rational-trains@rational-delivery`));
  assert.match(r.text, /^❌ the owner's Claude files .*, changed during this run: main: settings\.json$/m);
  assert.match(w.report(), /^❌ the owner's Claude files/m);

  const twice = await created();
  twice.set({ dropOverrides: true });
  const t = await viaPlugin(twice);
  assert.equal(t.code, 3, t.text);
  assert.match(t.text, /teammate: not listed exactly once in the session: \S+ 2 times/);
  assert.match(t.text, /^⏳ \S+ machine: waiting for your terminal/m, '#871 F6: the rungs after it still run');
});

// protects: #871 F2 F4 F5 the teammate rung passes only on what a teammate sees after the one command: the install fails without the marketplace, leaves the tree as it was, and loads the copy's version
test("#871 the teammate rung: its install failing, the tree it leaves changed, and a plugin ahead of the copy are each ❌", async () => {
  const cases = [
    [{ noFetch: true }, /❌ \S+ teammate: claude plugin install rational-trains@rational-delivery --scope project: no marketplace rational-delivery$/m],
    [{ oldOrder: true }, /❌ \S+ teammate: the teammate's install left the clone changed \(\.claude\/settings\.json\): the wizard did not write \.claude\/settings\.json as Claude Code does$/m],
    [{ teammateVersion: '0.9.0' }, /❌ \S+ teammate: the teammate's plugin is 0\.9\.0, the clone's copy 0\.1\.0: the plugin outruns the copy$/m],
  ];
  for (const [world, line] of /** @type {[Record<string, unknown>, RegExp][]} */ (cases)) {
    const w = await created();
    w.set(world);
    const r = await viaPlugin(w);
    assert.equal(r.code, 3, r.text);
    assert.match(r.text, line);
  }
});

// protects: #1064 the teammate adds the marketplace at the clone's pin before the install, in a profile emptied of an earlier run's plugin, and its checkout stays clean
test("#1064 the teammate rung: the marketplace added at the clone's pin, then the install, in an empty profile", async () => {
  const w = await created();
  const [one] = names(1);
  const teammate = path.join(w.scratch, `${one}.profiles`, 'teammate', '.claude', 'plugins');
  const stale = path.join(teammate, 'cache', 'rational-delivery', 'rational-trains', '0.9.0');
  fs.mkdirSync(stale, { recursive: true });
  fs.writeFileSync(path.join(teammate, 'known_marketplaces.json'), JSON.stringify({ 'rational-delivery': { source: { source: 'github', repo: 'someone/elsewhere', ref: 'v0.9.0' } } }));
  fs.writeFileSync(path.join(teammate, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'rational-trains@rational-delivery': [{ scope: 'project', installPath: stale, version: '0.9.0', projectPath: path.join(fs.realpathSync(w.scratch), `${one}.teammate`) }] } }));
  const r = await viaPlugin(w);
  assert.equal(r.code, 3, r.text);
  assert.match(r.text, new RegExp(`^✅ ${one} teammate: .*: rational-trains@rational-delivery 0\\.1\\.0, the copy's, loaded, .*the tree left clean$`, 'm'));
  const { source } = JSON.parse(onMain(w, one, ['show', 'main:.claude/settings.json'])).extraKnownMarketplaces['rational-delivery'];
  const theirs = w.calls().filter((l) => l.startsWith('claude ') && l.endsWith(' as teammate')).map((l) => l.split(' in ')[0]);
  assert.deepEqual(theirs.slice(0, 2), [`claude plugin marketplace add ${source.repo}@${source.ref}`, 'claude plugin install rational-trains@rational-delivery --scope project']);
  assert.equal(source.ref, 'v0.1.0', "the pin is the copy's release");
  assert.equal(execFileSync('git', ['-C', path.join(w.scratch, `${one}.teammate`), 'status', '--porcelain'], { encoding: 'utf8' }), '');
});
