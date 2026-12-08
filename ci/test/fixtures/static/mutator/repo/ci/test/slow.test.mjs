import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

import { half } from '../../lib/slow.mjs';
import { alone } from './helpers/alone.mjs';

test('a half, or a hang once a file has been mutated where MUTATOR_FIXTURE_HANG asks for one', async () => {
  const pids = process.env.MUTATOR_FIXTURE_HANG;
  if (pids && fs.existsSync('.metrics')) {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    fs.appendFileSync(pids, `${child.pid}\n`);
    await new Promise((resolve) => setTimeout(resolve, 600_000));
  }
  await alone(() => assert.equal(half(4), 2));
});
