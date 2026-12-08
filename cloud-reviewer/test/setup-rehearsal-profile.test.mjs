import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { atTheUpdate, created, DATE, install, names, OWNER, PROJECT, viaPlugin, world } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { stateDir, stateRoot } from '../../lib/files.mjs';
import { ledgerFile, readLedger } from '../../lib/update-migrations.mjs';
import { profileEnv, STATE } from '../../train/setup/rehearsal.mjs';
import { TICKS_HOME_SINCE } from '../../train/setup/rehearsal-machine.mjs';

// protects: #828 L18 via the plugin, the proof and the canary's states are read on your own HOME, where cron's ticks write the journal, in Claude's isolated profile
test('#828 --via plugin reads the proof and the canary on your own HOME, where the ticks write', async () => {
  const w = world();
  const [one] = names(1);
  fs.mkdirSync(path.join(w.scratch, one), { recursive: true });
  const rungs = Object.fromEntries(['clone', 'plugin', 'bootstrap', 'merge', 'wizard', 'conf', 'teammate', 'machine', 'check'].map((r) => [r, { mark: '✅', at: `${DATE}T09:00:00.000Z`, text: 'done' }]));
  fs.writeFileSync(path.join(w.scratch, STATE), JSON.stringify({ date: DATE, owner: OWNER, via: 'plugin', repos: [{ name: one, tasks: [], mode: 'local', rungs, canary: 20 }] }));
  w.set({ proof: 'arrived', canary: 'arrived', journalHome: w.home });
  const r = await install(w, ['--resume']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, new RegExp(`^✅ ${one} canary: the canary #20 arrived$`, 'm'));
  const config = path.join(w.scratch, `${one}.profiles`, 'profile', '.claude');
  const read = w.homes().filter((l) => /^train\/(?:ride-check\.mjs|setup\/wizard\.mjs --only) /.test(l));
  assert.deepEqual(read, [`train/setup/wizard.mjs --only ${w.home} ${config}`, ...Array(2).fill(`train/ride-check.mjs ${w.home} ${config}`)]);
});

// protects: #1186 via the plugin the canary is filed on your own HOME, so its draft lands in the journal the ticks and ride-check use
test('#1186 --via plugin files the canary on your own HOME, so ride-check reads draft → ready → running → arrived', async () => {
  const w = world();
  const [one] = names(1);
  fs.mkdirSync(path.join(w.scratch, one), { recursive: true });
  const rungs = Object.fromEntries(['clone', 'plugin', 'bootstrap', 'merge', 'wizard', 'conf', 'teammate', 'machine', 'check', 'proof'].map((r) => [r, { mark: '✅', at: `${DATE}T09:00:00.000Z`, text: 'done' }]));
  fs.writeFileSync(path.join(w.scratch, STATE), JSON.stringify({ date: DATE, owner: OWNER, via: 'plugin', repos: [{ name: one, tasks: [{ number: 1, touches: 'a.mjs' }, { number: 2, touches: 'b.mjs' }], mode: 'local', rungs }] }));
  w.set({ journalHome: w.home });
  assert.match((await install(w, ['--resume', '--yes', 'canary'])).text, /the canary cart #20 is filed/);
  w.set({ go: true });
  assert.match((await install(w, ['--resume', '--yes', 'canary'])).text, /the canary #20 rides \(draft → ready, waiting for running\)/);
  w.set({ canary: 'arrived' });
  const r = await install(w, ['--resume']);
  assert.match(r.text, new RegExp(`^✅ ${one} canary: the canary #20 arrived$`, 'm'), r.text);
  const config = path.join(w.scratch, `${one}.profiles`, 'profile', '.claude');
  const canary = w.homes().filter((l) => /^train\/(?:setup\/rehearsal|signal|ride-check)\.mjs /.test(l));
  assert.ok(canary.length >= 4, canary.join('\n'));
  assert.deepEqual([...new Set(canary.map((l) => l.split(' ').slice(1).join(' ')))], [`${w.home} ${config}`]);
});

// protects: #828 L19 the isolated profile's gcloud reads your own login where it is, so cloud mode stays offered
test("#828 the isolated profile reads gcloud's config where it is", () => {
  const c = { io: { env: { PATH: '/bin', XDG_CONFIG_HOME: '/elsewhere' }, home: '/h' }, scratch: '/s' };
  assert.equal(profileEnv(/** @type {any} */ (c), /** @type {any} */ ({ name: 'r' }), 'profile').CLOUDSDK_CONFIG, '/h/.config/gcloud');
  c.io.env = { PATH: '/bin', CLOUDSDK_CONFIG: '/mine/gcloud' };
  assert.equal(profileEnv(/** @type {any} */ (c), /** @type {any} */ ({ name: 'r' }), 'teammate').CLOUDSDK_CONFIG, '/mine/gcloud');
});

// protects: #871 F1 the isolated profile's sign-in is the person's step for the terminal, read back on --resume, never a ❌; a red line besides it still is one
test("#871 F1 the wizard rung via the plugin: the profile's sign-in waits for your terminal, then passes on --resume", async () => {
  const w = await created();
  const [one] = names(1);
  const profile = path.join(w.scratch, `${one}.profiles`, 'profile');
  w.set({ signIn: true });
  const waits = await viaPlugin(w);
  assert.equal(waits.code, 3, waits.text);
  assert.ok(waits.text.includes(`⏳ ${one} wizard: waiting for your terminal: the isolated profile's sign-in to Claude, yours alone (the rehearsal never signs in): env HOME=${profile} CLAUDE_CONFIG_DIR=${path.join(profile, '.claude')} `), waits.text);
  assert.match(waits.text, / claude auth login, then --install --resume$/m);
  assert.ok(!waits.text.includes(`${one} conf:`), 'nothing after the wizard ran');
  assert.match(w.report(), /^\| wizard \| ⏳ \| \d\d:\d\d \| waiting for your terminal: the isolated profile's sign-in/m);
  assert.equal((await viaPlugin(w, ['--resume'])).code, 3, 'still not signed in: still waiting');
  fs.writeFileSync(path.join(profile, '.claude', '.credentials.json'), '{}\n');
  const signed = await viaPlugin(w, ['--resume']);
  assert.equal(signed.code, 3, signed.text);
  for (const rung of ['wizard', 'conf', 'teammate']) assert.match(signed.text, new RegExp(`^✅ ${one} ${rung}: `, 'm'), rung);

  const other = await created();
  other.set({ signIn: true, ghRed: true });
  const red = await viaPlugin(other);
  assert.equal(red.code, 1, red.text);
  assert.match(red.text, /❌ \S+ wizard: machine: claude: not signed in to the subscription: claude auth login, then run this step again \(and 2 more\)$/m);
});

// protects: #1097 a cloud repository's resume past the sign-in wait reads its settled journal as cloud offered, and gcloud with no project still refuses it
test('#1097 the wizard rung via the plugin: a cloud repository waits for the sign-in, then passes on --resume', async () => {
  const w = await created();
  const [one] = names(1);
  const cloud = ['--mode', 'cloud', '--project', PROJECT];
  w.set({ signIn: true });
  assert.equal((await viaPlugin(w, cloud)).code, 3);
  fs.writeFileSync(path.join(w.scratch, `${one}.profiles`, 'profile', '.claude', '.credentials.json'), '{}\n');
  const signed = await viaPlugin(w, ['--resume', ...cloud]);
  assert.ok(!signed.text.includes('❌'), signed.text);
  for (const rung of ['wizard', 'conf']) assert.match(signed.text, new RegExp(`^✅ ${one} ${rung}: `, 'm'), rung);
  const profile = path.join(w.scratch, `${one}.profiles`, 'profile');
  assert.match(signed.text, new RegExp(`^ {4}env HOME=${profile} CLAUDE_CONFIG_DIR=${profile}/\\.claude GH_CONFIG_DIR=\\S+ .*CLOUDSDK_CONFIG=\\S+ gcloud services enable `, 'm'), "the cloud's commands keep the profile");

  const none = await created();
  none.set({ noGcloud: true });
  const refused = await viaPlugin(none, cloud);
  assert.equal(refused.code, 1, refused.text);
  assert.match(refused.text, /❌ \S+ wizard: cloud mode is not offered: gcloud signed in with the project first/);
});

// protects: #1484 via the plugin, the update and rollback rungs read the ledger, health.json, the pause and the machine's settings where update.mjs wrote them: your own HOME from an N that carries RT_TICKS_HOME, the profile's before it, the plugin's refresh in the profile either way
test('#1484 --via plugin, local: from an N at #1484 the update keeps the machine on your own HOME, where the ticks read it; an older N keeps it in the profile and says so', async () => {
  const esc = (/** @type {string} */ s) => s.replaceAll('.', '\\.');
  for (const [n, next] of [[TICKS_HOME_SINCE, '0.7.37'], ['0.2.0', '0.3.0']]) {
    const apart = n === TICKS_HOME_SINCE;
    const { w, one, profile } = await atTheUpdate({ health: 'health_failed', canary: 'arrived', go: true }, { n, next, local: true });
    const [ticks, other] = apart ? [w.home, profile] : [profile, w.home];
    let r = await w.run(['--install', '--resume', '--yes', 'canary']);
    if (r.code === 3) r = await w.run(['--install', '--resume', '--yes', 'canary']);
    assert.equal(r.code, 1, r.text);
    for (const rung of ['canary', 'telemetry', 'ride-check']) assert.match(r.text, new RegExp(`^✅ ${one} ${rung}: `, 'm'), rung);
    const where = apart ? ", its ledger, health\\.json and the machine's settings files on your own HOME, where the ticks read them, Claude's accounts in the profile" : `, run on the profile's HOME as before #1484: v${esc(n)}'s update\\.mjs predates RT_TICKS_HOME`;
    assert.match(r.text, new RegExp(`^✅ ${one} update: .*, the check green, each of its \\d+ skills listed once${where}$`, 'm'), n);
    assert.match(r.text, new RegExp(`^❌ ${one} health: the health check FAILED at smoke after v${esc(next)}, one push sent; the dispatcher is paused by the health check$`, 'm'), n);
    const [state, away] = [stateDir(ticks, one), stateDir(other, one)];
    assert.deepEqual(['update-migrations.json', 'health.json', 'dispatch-paused.json'].map((f) => [fs.existsSync(path.join(state, f)), fs.existsSync(path.join(away, f))]), Array(3).fill([true, false]), `${n}: the machine where update.mjs keeps it`);
    assert.deepEqual([readLedger(ledgerFile(ticks, one)).migrated, readLedger(ledgerFile(ticks, one)).update], [next, undefined], `${n}: the ledger closed`);
    assert.deepEqual([stateRoot(profile), stateRoot(w.home)].map((h) => fs.existsSync(path.join(h, 'plugin-refresh'))), [true, false], "the plugin's refresh, its lock and log, in the profile");
    assert.match(r.text, /^✅ the owner's Claude files .*, byte-identical at its end/m);

    const settings = path.join(ticks, '.config', 'rt-train', `dispatch-${one}.env`);
    const kept = fs.readFileSync(settings, 'utf8');
    fs.writeFileSync(path.join(state, 'health.json'), JSON.stringify({ version: next, verdict: 'health_passed', check: null, pushed: null, token: null }));
    fs.rmSync(path.join(state, 'dispatch-paused.json'));
    w.set({ health: 'health_passed', drift: true });
    const drifted = await w.run(['--install', '--resume']);
    assert.match(drifted.text, new RegExp(`^✅ ${one} health: the health check passed after v${esc(next)}, nothing paused$`, 'm'), drifted.text);
    assert.ok(drifted.text.includes(`❌ ${one} rollback: update.mjs left nothing, and these settings files are not as before the update: ${settings}\n`), drifted.text);
    fs.writeFileSync(settings, kept);
    const done = await w.run(['--install', '--resume']);
    assert.equal(done.code, 0, done.text);
    assert.match(done.text, new RegExp(`^✅ ${one} rollback: update\\.mjs --to v${esc(n)} --yes, `, 'm'));
    for (const rung of ['update', 'health', 'rollback', 'remove']) assert.match(w.report(), new RegExp(`^\\| ${rung} \\| ✅ \\| \\d\\d:\\d\\d \\| `, 'm'), rung);
  }
});
