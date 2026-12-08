import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main } from '../../train/setup/rehearsal.mjs';

const ioSaying = (/** @type {string[]} */ said) => /** @type {any} */ ({ say: (/** @type {string} */ line) => said.push(line), home: os.tmpdir(), copy: () => null });

// protects: #1233 --file-canary --out, the mode a clone's canary rung runs, writes its one-line result and exits by it; without --out it is a usage error
test('#1233 --file-canary writes its refusal to --out and exits 1; without --out it is usage, 64', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-main-'));
  const out = path.join(dir, 'canary.json');
  const said = [];
  assert.equal(await main(['--file-canary', '3=src/pairs.mjs', '--out', out], { io: ioSaying(said) }), 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { error: '--file-canary takes two <issue>=<touches>, separated by a comma' });
  assert.equal(fs.statSync(out).mode & 0o777, 0o600);
  assert.deepEqual(said, []);
  assert.equal(await main(['--file-canary', '3=a,4=b'], { io: ioSaying(said) }), 64);
  assert.match(said.join('\n'), /^usage: node train\/setup\/rehearsal\.mjs --create/);
  fs.rmSync(dir, { recursive: true, force: true });
});
