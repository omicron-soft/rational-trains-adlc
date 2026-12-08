import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { jobEnv } from '../../lib/platform.mjs';
import { config, kickEnv } from '../../train/dispatch.mjs';

const SCRIPT = fileURLToPath(new URL('../../train/dispatch.sh', import.meta.url));
const NVM = '/opt/nvm-standin/bin';
const BREW = fs.existsSync('/opt/homebrew/bin') ? ':/opt/homebrew/bin' : '';

function pathSeen(incoming, standIn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-path-'));
  try {
    const bin = path.join(home, '.local', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\nif [ "$2" = --name ]; then echo "${RT_PLATFORM_STANDIN:-linux}"; else echo "$PATH"; fi\n', { mode: 0o755 });
    const env = { HOME: home, PATH: incoming(home), ...(standIn ? { RT_PLATFORM_STANDIN: standIn } : {}) };
    const r = spawnSync('/bin/bash', [SCRIPT, '--status'], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    return { home, seen: r.stdout.trim() };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// protects: #332 C1, a scheduled macOS tick runs the LaunchAgent's node, never an older Homebrew one
test('#332 the scheduled macOS tick keeps the node folder ahead of Homebrew and /usr/local/bin', () => {
  let scheduled = '';
  const { seen } = pathSeen((home) => (scheduled = jobEnv({ home, platform: 'darwin', node: `${NVM}/node`, exists: () => true }).PATH), 'darwin');
  assert.ok(seen.startsWith(`${scheduled}:`), seen);
  assert.ok(seen.indexOf(NVM) < seen.indexOf('/opt/homebrew/bin') && seen.indexOf(NVM) < seen.indexOf('/usr/local/bin'), seen);
});

// protects: #332 C11, a kicked macOS tick finds an nvm, fnm or volta node instead of exiting 127
test('#332 the kicked macOS tick carries jobEnv PATH, the node folder first after ~/.local/bin', () => {
  let kicked = '';
  const { seen } = pathSeen((home) => {
    kicked = kickEnv(config({ HOME: home }), null, 'darwin').PATH;
    assert.equal(kicked.split(':')[1], path.dirname(process.execPath));
    return kicked;
  }, 'darwin');
  assert.ok(seen.startsWith(`${kicked}:`), seen);
});

// protects: #332 Linux PATH, byte for byte the dispatcher's before the fix, the platform probe's node included
test('#332 Linux keeps its fallback folders first and the kick its /usr/bin:/bin', () => {
  let old = '';
  const { home, seen } = pathSeen((h) => {
    old = path.join(h, 'old-node');
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, 'node'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
    return old;
  }, null);
  assert.equal(seen, `${home}/.local/bin:/usr/local/bin${BREW}:/usr/bin:/bin:${old}`);
  assert.equal(kickEnv(config({ HOME: home }), null, 'linux').PATH, '/usr/bin:/bin');
});
