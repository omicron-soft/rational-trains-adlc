import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { atTheUpdate, candidate, FACTORY, git, names, onMain, OWNER, published, stateOf, world } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { stateDir, stateRoot } from '../../lib/files.mjs';
import { releaseCheck } from './rehearsal-release-helpers.mjs';

// protects: #1062 a wizard that registers the plugin on a checkout by default: the conf rung commits and pushes its .claude/settings.json too, so both checkout repositories reach the machine rung with nothing uncommitted and no line of the wizard's files off origin/main
test('#1062 --release-check: on the checkout channel the conf rung carries the wizard\'s .claude/settings.json to origin/main', async () => {
  const w = world();
  published(w);
  w.set({ checkRed: true });
  const r = await w.run(['--release-check', '--from', candidate().candidate, '--source', FACTORY, '--walk', 'v0.1.0,v0.2.0']);
  assert.equal(r.code, 1, r.text);
  assert.doesNotMatch(w.report(), /not on origin\/main yet/);
  const [one, , three] = names(3);
  for (const name of [one, three]) {
    const clone = path.join(w.scratch, name);
    assert.match(r.text, new RegExp(`^✅ ${name} conf: rational-trains\\.product\\.conf and CHANGELOG\\.md and \\.claude/settings\\.json committed alone, pushed to main$`, 'm'));
    assert.match(r.text, new RegExp(`^✅ ${name} machine: read back`, 'm'));
    assert.equal(git(clone, 'status', '--porcelain'), '', `${name}: nothing uncommitted`);
    assert.equal(onMain(w, name, ['show', 'main:.claude/settings.json']), fs.readFileSync(path.join(clone, '.claude', 'settings.json'), 'utf8'));
  }
  assert.equal(w.calls().filter((l) => l === 'train/dispatch.sh --install').length, 3, "#1063: the terminal's commands, run by the rung itself");
});

// protects: #1092 while N predates #1064, a teammate's clone that Claude Code reordered alone is listed and put back, so its removal runs, and a content change stays ❌; the walk's own machine runs no session hook, which the pre-bridge's trial reads as newly ❌
test('#1092 --release-check: a teammate settings file reordered alone is listed and put back, one with other content is ❌; the walk answers no to the session hook', async () => {
  const w = world();
  published(w);
  w.set({ oldOrder: true });
  const r = await w.run(releaseCheck());
  assert.equal(r.code, 0, r.text);
  const [one, two, three] = names(3);
  assert.match(r.text, new RegExp(`^✅ ${two} teammate: .*, the tree clean once its \\.claude/settings\\.json, reordered alone, was put back, listed below$`, 'm'));
  assert.match(r.text, new RegExp(`^✅ ${two} remove: nothing of the system is left`, 'm'));
  assert.match(w.report(), /^teammate:\n\n```\n\.claude\/settings\.json: the same content in Claude Code's key order, which N's wizard \(v0\.2\.0\) predates \(#1064\): put back as committed\n```$/m);
  const follows = (/** @type {string} */ name) => JSON.parse(fs.readFileSync(path.join(w.hub, `${name}.answers`), 'utf8'))['machine-install.follows'];
  assert.deepEqual([one, two, three].map(follows), ['yes', 'yes', 'no']);

  const v = world();
  published(v);
  v.set({ oldOrder: true, teammateAdds: true });
  const t = await v.run(releaseCheck());
  assert.equal(t.code, 1, t.text);
  assert.match(t.text, new RegExp(`^❌ ${two} teammate: the teammate's install left the clone changed \\(\\.claude/settings\\.json\\): the wizard did not write`, 'm'));
});

// protects: #1092 while N predates #1064, a rollback that leaves .claude/settings.json with the same content in another key order is listed and ✅; other content stays ❌, naming the file
test('#1092 the rollback rung: a settings file reordered alone is listed, one with other content is ❌', async () => {
  const { w, one } = await atTheUpdate({ reorder: true });
  const r = await w.run(['--install', '--resume']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, new RegExp(`^✅ ${one} rollback: .*, each settings file as before the update, byte for byte but \\.claude/settings\\.json's key order, listed below, nothing left`, 'm'));
  assert.match(w.report(), /^rollback:\n\n```\n\.claude\/settings\.json: the same content as before the update, its keys in another order, as N's code \(v0\.2\.0\) from before #1064 writes them\n```$/m);

  const { w: v, one: two, clone: other } = await atTheUpdate({ reword: true });
  const t = await v.run(['--install', '--resume']);
  assert.equal(t.code, 1, t.text);
  assert.ok(t.text.includes(`❌ ${two} rollback: update.mjs left nothing, and these settings files are not as before the update: ${path.join(other, '.claude', 'settings.json')}`), t.text);
});

// protects: #957 G16 a failed health check, its push and its hold, is ❌ at the health rung and so is a hold left after a pass; once it recovers the removal leaves no health, pause or refresh lock, and a lock left is ❌ naming it
test('#957 a health failure and its recovery, then a removal with no health, pause or refresh-lock state left', async () => {
  const { w, one, profile } = await atTheUpdate({ health: 'health_failed' });
  const failed = await w.run(['--install', '--resume']);
  assert.equal(failed.code, 1, failed.text);
  assert.match(failed.text, new RegExp(`^✅ ${one} update: `, 'm'));
  assert.match(failed.text, new RegExp(`^❌ ${one} health: the health check FAILED at smoke after v0\\.3\\.0, one push sent; the dispatcher is paused by the health check$`, 'm'));
  const state = stateDir(profile, one);
  fs.writeFileSync(path.join(state, 'health.json'), JSON.stringify({ version: '0.3.0', verdict: 'health_passed', check: null, pushed: '0.3.0', token: null }));
  assert.match((await w.run(['--install', '--resume'])).text, new RegExp(`❌ ${one} health: the health check passed after v0\\.3\\.0, the update's v0\\.3\\.0; the dispatcher is paused by the health check$`, 'm'));
  fs.rmSync(path.join(state, 'dispatch-paused.json'));
  w.set({ keepsLock: true });
  const locks = path.join(stateRoot(profile), 'plugin-refresh');
  const locked = await w.run(['--install', '--resume']);
  assert.equal(locked.code, 1, locked.text);
  assert.match(locked.text, new RegExp(`✅ ${one} health: the health check passed after v0\\.3\\.0, nothing paused`));
  assert.ok(locked.text.includes(`❌ ${one} remove: uninstall: train/uninstall.mjs exit 0 on the profile's HOME and your own; still on this machine: the plugin refresh's locks in ${locks}`), locked.text);
  w.set({ keepsLock: false });
  const done = await w.run(['--install', '--resume']);
  assert.equal(done.code, 0, done.text);
  assert.ok(!fs.existsSync(locks) && fs.readdirSync(state).length === 0, 'health.json and dispatch-pause.lock went with the uninstall');
});

// protects: #781 the removal resumes a failed machine cleanup from the N+1 and an interruption before the marketplace, the plugin not uninstalled again and the teammate's own install and marketplace removed too
test('#781 a removal resumed twice: from the N+1 each time, each stage once', async () => {
  const { w, one, sys, clone } = await atTheUpdate({ uninstallFails: true });
  const failed = await w.run(['--install', '--resume']);
  assert.equal(failed.code, 1, failed.text);
  assert.match(failed.text, new RegExp(`❌ ${one} remove: uninstall: train/uninstall\\.mjs exit 1: FAILED: the watchdog; still on this machine: the dispatcher's crontab line, the watchdog's timer`));
  assert.ok(!fs.existsSync(path.join(clone, 'rational-trains')), 'the commit took the vendored executable away');
  w.set({ uninstallFails: false, marketplaceFails: true });
  const cut = await w.run(['--install', '--resume']);
  assert.equal(cut.code, 1, cut.text);
  assert.match(cut.text, /remove: the profile's marketplace: exit 1: could not remove it/);
  assert.deepEqual(stateOf(w).repos[0].removal.done, ['uninstall', 'the teammate uninstall', "the profile's plugin"]);
  w.set({ marketplaceFails: false });
  const before = w.calls().length;
  const after = await w.run(['--install', '--resume']);
  assert.equal(after.code, 0, after.text);
  const since = w.calls().slice(before).filter((l) => /^claude plugin (?:uninstall|marketplace remove) /.test(l)).map((l) => `${l.split(' in ')[0]} as ${l.split(' as ')[1]}`);
  assert.deepEqual(since, ['claude plugin marketplace remove rational-delivery as profile', 'claude plugin uninstall rational-trains@rational-delivery --scope project as teammate', 'claude plugin marketplace remove rational-delivery as teammate'], "the plugin not uninstalled again; #871: the teammate's install and marketplace go too");
  assert.deepEqual(w.tools.filter(([, r]) => r === 'train/uninstall.mjs').map(([s]) => s), [sys, sys, sys, sys], "the failed uninstall ran again from the N+1, on both HOMEs, the teammate's once");
});

// protects: #781 a leftover outside the retention contract is ❌ naming it, in the teammate's profile and in the state folder alike; the versions go together with --create
test('#781 the remove rung: an unexpected state file and a leftover in the second profile are each ❌', async () => {
  const w = world();
  assert.match((await w.run(['--create', '--owner', OWNER, '--initial', 'v0.2.0'])).text, /--initial v<x\.y\.z> and --target v<x\.y\.z>, the target the later, go together, with --create/);
  assert.equal((await w.run(['--create', '--owner', OWNER, '--initial', 'v0.3.0', '--target', 'v0.2.0'])).code, 2);
  const { w: v, one, profile } = await atTheUpdate({ keepsData: true });
  const data = path.join(v.scratch, `${one}.profiles`, 'teammate', '.claude', 'plugins', 'data', 'rational-trains-rational-delivery', 'kept.json');
  fs.mkdirSync(path.dirname(data), { recursive: true });
  fs.writeFileSync(data, '{}\n');
  const state = stateDir(profile, one);
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'notes.json'), '{}\n');
  const r = await v.run(['--install', '--resume']);
  assert.equal(r.code, 1, r.text);
  assert.ok(r.text.includes(`still on this machine: in its state folder ${state}: notes.json`), r.text);
  fs.rmSync(path.join(state, 'notes.json'));
  const t = await v.run(['--install', '--resume']);
  assert.equal(t.code, 1, t.text);
  assert.ok(t.text.includes(`❌ ${one} remove: left behind: the teammate profile: ${path.dirname(data)}\n`), t.text);
});

// protects: #871 F6 a teammate ❌ is the finding, not a stop: kept through the update and an interrupted removal, never run again once later rungs started, and the verdict stays failed
test('#871 F6 after a teammate ❌ the later rungs run to the end, and a resume keeps the ❌ without running it again', async () => {
  const { w, one } = await atTheUpdate({ noFetch: true, uninstallFails: true });
  const row = /^\| teammate \| ❌ \| \d\d:\d\d \| claude plugin install rational-trains@rational-delivery --scope project: no marketplace rational-delivery \|$/m;
  assert.match(w.report(), row);
  const teammate = () => w.calls().filter((l) => l.startsWith('claude plugin install ') && l.endsWith(' as teammate')).length;
  const ran = teammate();
  assert.equal(ran, 1);
  const stamp = path.join(w.scratch, `${one}.profiles`, 'teammate', 'stamp');
  fs.writeFileSync(stamp, '');
  w.set({ noFetch: false });
  const cut = await w.run(['--install', '--resume']);
  assert.equal(cut.code, 1, cut.text);
  assert.match(cut.text, new RegExp(`✅ ${one} machine: read back`));
  assert.match(cut.text, new RegExp(`✅ ${one} update: `));
  assert.match(cut.text, new RegExp(`❌ ${one} remove: uninstall: train/uninstall\\.mjs exit 1: FAILED: the watchdog`));
  w.set({ uninstallFails: false });
  const done = await w.run(['--install', '--resume']);
  assert.equal(done.code, 1, done.text);
  assert.match(done.text, new RegExp(`✅ ${one} remove: nothing of the system is left`));
  const again = await w.run(['--install', '--resume']);
  assert.equal(again.code, 1, again.text);
  assert.equal(teammate(), ran, 'the teammate rung never ran again');
  assert.ok(fs.existsSync(stamp), 'nor was its profile made again');
  assert.match(w.report(), row);
  assert.deepEqual(Object.entries(stateOf(w).repos[0].rungs).filter(([, r]) => r.mark !== '✅').map(([n]) => n), ['teammate']);
});
