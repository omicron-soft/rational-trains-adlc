import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { alone } from './helpers/alone.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const say = (n) => execFileSync(process.execPath, [path.join(ROOT, 'lib/cli.mjs'), String(n)], { encoding: 'utf8' }).trim();

test('the command line names its items', () =>
  alone(() => {
    assert.equal(say(1), '1 item');
    assert.equal(say(0), '0 items');
  }));
