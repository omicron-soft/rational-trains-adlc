// Read-only: each test file lays its own world, and no state passes between files through here (#1664).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { candidate, dir, FACTORY, git, SYSTEM } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { assetNames, buildArtifact } from '../../train/release-artifact.mjs';

export const releaseCheck = () => ['--release-check', '--from', candidate().candidate, '--source', FACTORY, '--walk', 'v0.1.0,v0.2.0'];

/** The rehearsal's main as a copy built from a release tag holds it, unpacked where the factory's checkout is not; `product`: inside a product's checkout, as its copy. */
export async function copied({ product = false } = {}) {
  const out = fs.mkdtempSync(path.join(dir, 'copy-'));
  buildArtifact({ tag: 'v0.1.0', out, from: SYSTEM });
  execFileSync('tar', ['-xzf', path.join(out, assetNames('0.1.0')[0]), '-C', out]);
  if (product) {
    git(out, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(out, 'rational-trains.copy'), 'v0.1.0\n');
  }
  return { root: path.join(out, 'rational-trains'), ...(await import(pathToFileURL(path.join(out, 'rational-trains', 'train', 'setup', 'rehearsal.mjs')).href)) };
}
