import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_SERVICE, LoginError, oauthToken, serviceOf, signedIn } from '../../lib/claude-login.mjs';
import { fakeUsage, gateEnv, gateHome, OK } from './fake-usage-endpoint.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const USAGE = path.join(systemRoot(), 'train/usage.mjs');
const GATE = path.join(systemRoot(), 'train/gate.sh');
const TOKEN = 'stand-in-keychain-token-192';
const CREDENTIALS = JSON.stringify({ claudeAiOauth: { accessToken: TOKEN } });
const lastLine = (r) => r.stdout.trim().split('\n').at(-1);

/** No .credentials.json; a `security` on PATH that records its arguments and answers as the Keychain would. */
function keychainHome({ exit = 0, file = false } = {}) {
  const h = gateHome();
  if (!file) fs.rmSync(path.join(h.home, '.claude', '.credentials.json'));
  const calls = path.join(h.home, 'security-calls');
  const answer = `case " $* " in *" -w "*) printf '%s\\n' '${CREDENTIALS}' ;; *) echo 'keychain: "login.keychain-db"' ;; esac`;
  fs.writeFileSync(path.join(h.bin, 'security'), `#!/bin/sh\nfor a in "$@"; do printf '%s|' "$a" >> '${calls}'; done\necho >> '${calls}'\n[ ${exit} = 0 ] || exit ${exit}\n${answer}\n`, { mode: 0o755 });
  const said = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split('|').slice(0, -1)) : []);
  return { ...h, calls: said };
}

const leftBehind = (r, h) => [r.stdout, r.stderr, ...(fs.existsSync(h.cache) ? [fs.readFileSync(h.cache, 'utf8')] : [])].join('\n');

async function withKeychain(o, plan, body) {
  const usage = await fakeUsage(plan);
  const h = keychainHome(o);
  try {
    await body({ usage, h });
  } finally {
    usage.close();
    h.done();
  }
}

// protects: a Mac's gate saying WAIT forever because the login is in the Keychain, not in ~/.claude
test('#192 the default folder\'s token is read by Claude Code-credentials, and gate.sh --check says GO', async () => {
  await withKeychain({}, [OK()], async ({ usage, h }) => {
    const r = spawnSync('bash', [GATE, '--check'], { env: gateEnv(h, usage), encoding: 'utf8', timeout: 60_000 });
    assert.equal(lastLine(r), 'GATE: GO', r.stdout + r.stderr);
    assert.deepEqual(h.calls(), [['find-generic-password', '-s', DEFAULT_SERVICE, '-w']]);
    assert.ok(usage.lines().length > 0 && usage.lines().every((l) => l.endsWith(`Bearer ${TOKEN}`)), 'the token reached the stand-in alone');
    assert.ok(!leftBehind(r, h).includes(TOKEN), 'the token in an output or the cache');
  });
});

// protects: a second account read under the default account's item, or under no item at all
test("#192 a named account's token is read by its own service", async () => {
  await withKeychain({}, [OK()], async ({ usage, h }) => {
    const dir = path.join(h.home, '.claude-work');
    fs.mkdirSync(dir);
    const env = gateEnv(h, usage, { RT_CLAUDE_ACCOUNTS: `main=${h.home}/.claude,work=${dir}` });
    const r = spawnSync(process.execPath, [USAGE, '--account', 'work'], { env, encoding: 'utf8', timeout: 60_000 });
    const service = `${DEFAULT_SERVICE}-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`;
    assert.equal(serviceOf({ dir }, { HOME: h.home }), service);
    assert.equal(serviceOf({ dir: path.join(h.home, '.claude') }, { HOME: h.home }), DEFAULT_SERVICE);
    assert.deepEqual(h.calls(), [['find-generic-password', '-s', service, '-w']]);
    assert.match(r.stdout.split('\n')[0], /^45% left, resets 2026-10-12T20:00:00\+00:00$/, r.stdout + r.stderr);
    assert.ok(!leftBehind(r, h).includes(TOKEN));
  });
});

// protects: Linux, or a Mac signed in by file, asking the Keychain for what the folder holds
test('#192 with .credentials.json there, security is never called', async () => {
  await withKeychain({ file: true }, [OK()], async ({ usage, h }) => {
    const r = spawnSync(process.execPath, [USAGE], { env: gateEnv(h, usage), encoding: 'utf8', timeout: 60_000 });
    assert.match(r.stdout.split('\n')[0], /^45% left, resets /, r.stdout + r.stderr);
    assert.deepEqual(h.calls(), []);
    assert.equal(signedIn({ dir: path.join(h.home, '.claude') }, { run: () => assert.fail('security was asked') }), true);
  });
});

// protects: a missing Keychain item read as an unexplained error, or its output quoted in the gate's line
test('#192 a failing security: the service and the exit code, never what it printed', async () => {
  await withKeychain({ exit: 44 }, [OK()], async ({ usage, h }) => {
    const r = spawnSync('bash', [GATE, '--check'], { env: gateEnv(h, usage), encoding: 'utf8', timeout: 60_000 });
    assert.equal(lastLine(r), `GATE: WAIT (usage unreadable: keychain item ${DEFAULT_SERVICE} not found (exit 44))`, r.stdout + r.stderr);
    assert.equal(usage.requests(), 0, 'no token, no request');
  });
  const account = { dir: path.join(path.sep, 'nowhere-192', '.claude') };
  const env = { HOME: path.join(path.sep, 'nowhere-192') };
  const thrown = (answer) => {
    try {
      oauthToken(account, { env, run: () => answer });
    } catch (error) {
      assert.ok(error instanceof LoginError, String(error));
      assert.ok(!error.message.includes(TOKEN), error.message);
      return error.message;
    }
    return assert.fail('no error');
  };
  assert.equal(thrown({ status: 36, stdout: TOKEN }), `keychain item ${DEFAULT_SERVICE} not readable (exit 36)`);
  assert.equal(thrown({ status: null, stdout: TOKEN }), `keychain item ${DEFAULT_SERVICE} not readable (no answer)`);
  assert.equal(thrown({ status: 0, stdout: `${TOKEN} is no JSON` }), `keychain item ${DEFAULT_SERVICE} holds no Claude login`);
  assert.equal(thrown({ status: 0, stdout: JSON.stringify({ other: TOKEN }) }), `keychain item ${DEFAULT_SERVICE} holds no Claude login`);
  assert.equal(oauthToken(account, { env, run: () => ({ status: 0, stdout: `${CREDENTIALS}\n` }) }), TOKEN);
  const noSecurity = Object.assign(new Error('spawnSync security ENOENT'), { code: 'ENOENT' });
  assert.throws(() => oauthToken(account, { env, run: () => ({ status: null, error: noSecurity }) }), { code: 'ENOENT', name: 'Error' }, "Linux's error, as before");
});

// protects: the dispatcher never choosing a named account a Mac signed in through the Keychain
test("#192 signedIn asks the Keychain by the attributes alone, never -w", () => {
  const account = { dir: path.join(path.sep, 'nowhere-192', '.claude-work') };
  const env = { HOME: path.join(path.sep, 'nowhere-192') };
  const asked = [];
  const run = (status) => (command, args) => {
    asked.push([command, ...args]);
    return status === 'none' ? { status: null, error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) } : { status };
  };
  assert.equal(signedIn(account, { env, run: run(0) }), true);
  assert.equal(signedIn(account, { env, run: run(44) }), false);
  assert.equal(signedIn(account, { env, run: run('none') }), false);
  assert.deepEqual(asked[0], ['security', 'find-generic-password', '-s', serviceOf(account, env)]);
  assert.ok(asked.every((a) => !a.includes('-w')));
});
