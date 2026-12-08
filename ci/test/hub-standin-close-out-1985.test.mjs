// protects: [2062-e99dcf] stand-in services waiting on a real hub, and [2062-cc3513] ordinary installs losing their served-hub check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { HUB_UNIT, hubPlaces, hubRecord, hubStep } from '../../train/machine.mjs';
import { profileEnv } from '../../train/setup/rehearsal-machine.mjs';

/** @param {import('node:test').TestContext} t @param {boolean} check @param {boolean} served */
function rehearsal(t, check, served = false) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-standin-2062-'));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const repo = /** @type {any} */ ({ name: 'rehearsal-product' });
  const c = /** @type {any} */ ({
    io: { env: { PATH: process.env.PATH }, home: path.join(top, 'owner') },
    scratch: top,
    state: { check },
  });
  const env = profileEnv(c, repo, 'profile');
  const home = String(env.HOME);
  const wt = path.join(top, 'rt-dispatcher');
  const from = path.join(wt, 'rational-trains');
  const ops = path.join(from, 'train', 'ops');
  const units = path.join(from, 'train', 'systemd');
  fs.mkdirSync(ops, { recursive: true });
  fs.mkdirSync(units, { recursive: true });
  fs.writeFileSync(path.join(ops, 'hub.mjs'), '');
  fs.copyFileSync(path.join(systemRoot(), 'train', 'systemd', HUB_UNIT), path.join(units, HUB_UNIT));
  Object.assign(env, { DISPATCH_WORKTREE: wt, RT_PRODUCT_ROOT: top });
  const calls = /** @type {{ cmd: string, args: string[] }[]} */ ([]);
  const ok = (/** @type {unknown} */ value) => ({ status: 0, stdout: `${JSON.stringify(value)}\n`, stderr: '', error: null });
  const servedAnswer = { ...ok({ ok: served, pid: served ? 4242 : null, why: served ? null : 'nothing answers on http://127.0.0.1:8787/' }), status: served ? 0 : 1 };
  const standIn = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    calls.push({ cmd, args });
    if (cmd === 'systemctl') {
      assert.equal(args[0], '--user');
      return { status: 0, stdout: '', stderr: '', error: null };
    }
    if (cmd === process.execPath && path.basename(args[0]) === 'hub-address.mjs') {
      if (args[1] === '--running') return ok(null);
      if (args[1] === '--served') return servedAnswer;
    }
    throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`);
  };
  const run = () => {
    const previous = process.env;
    process.env = env;
    try {
      return hubStep({ home, env, deployment: null, run: standIn, platform: 'linux', held: true });
    } finally {
      process.env = previous;
    }
  };
  const reads = () => calls.filter(({ cmd }) => cmd === process.execPath).map(({ args }) => args.slice(1));
  return { run, reads, calls, home, hub: path.join(ops, 'hub.mjs') };
}

test('[2062-e99dcf] the release-check environment installs the hub through stand-in services without a served-hub poll and explains the skip', (t) => {
  const w = rehearsal(t, true);
  const r = w.run();
  assert.deepEqual(w.reads().filter((args) => args[0] === '--served'), [], `stand-in services start no hub; the release check must skip this poll:\n${r.lines.join('\n')}`);
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.match(r.lines.join('\n'), /(?:skip[^\n]*(?:wait|serv)|(?:wait|serv)[^\n]*skip)/i);
  assert.match(r.lines.join('\n'), /stand.in/i);
  assert.ok(w.calls.some(({ cmd, args }) => cmd === 'systemctl' && args[1] === 'restart' && args[2] === HUB_UNIT));
  assert.match(fs.readFileSync(hubPlaces(w.home).unit, 'utf8'), /^Restart=always$/m);
  assert.equal(hubRecord(w.home)?.hub, w.hub);
  assert.equal(hubRecord(w.home)?.port, 8787);
});

for (const served of [false, true]) {
  test(`[2062-cc3513] without the release-check marker the hub step checks the served hub and ${served ? 'accepts its success' : 'rolls back its failure'}`, (t) => {
    const w = rehearsal(t, false, served);
    const r = w.run();
    assert.deepEqual(w.reads().filter((args) => args[0] === '--served'), [['--served', '--port', '8787']]);
    assert.equal(r.ok, served, r.lines.join('\n'));
    assert.equal(fs.existsSync(hubPlaces(w.home).unit), served);
    assert.equal(Boolean(hubRecord(w.home)), served);
    assert.match(r.lines.join('\n'), served ? /the supervised hub \(pid 4242\) serves/ : /the hub is put back as it was: nothing answers/);
  });
}
