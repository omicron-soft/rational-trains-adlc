import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readSwitch } from '../lib/env-names.mjs';
import { cacheDir } from '../lib/files.mjs';

const STATUS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'train-status.mjs');

export const stampFile = (pr, dir = cacheDir('quality')) => path.join(dir, `refresh-${Number(pr)}.stamp`);

// Debounced and detached: only the PR's latest stamp runs; never throws, false when nothing started.
export function refreshTrainStatus(pr, { env = process.env, spawnImpl = spawn, dir = null } = {}) {
  const n = Number(pr);
  if (!Number.isInteger(n) || n <= 0 || readSwitch('QUALITY_OFF', env) === '1') return false;
  try {
    const token = crypto.randomUUID();
    try {
      const stamps = dir ?? cacheDir('quality', { env });
      fs.mkdirSync(stamps, { recursive: true });
      fs.writeFileSync(stampFile(n, stamps), token);
    } catch {
      // No stamp: the refresh runs without waiting for others.
    }
    const child = spawnImpl(process.execPath, [STATUS, '--pr', String(n), '--post', '--debounce', token], { detached: true, stdio: 'ignore', env });
    child.on?.('error', () => {});
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}
