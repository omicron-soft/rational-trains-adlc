// Another product's release files, read through the settings loader over a throwaway checkout whose
// rational-trains.product.conf names them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ENV_FILE, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { loadFacts } from '../../lib/product.mjs';
import { loadReleaseFiles } from '../../train/release-files.mjs';

const THEIRS = 'RT_VERSION_FILE=meta/REL\nRT_VERSION_MANIFEST=none\nRT_NOTES_CHANGELOG=HISTORY.md\nRT_NOTES_CLIENT=none\nRT_NOTES_GENERATE=python3 tools/notes.py\nRT_NOTES_GENERATED=site/notes.json\n';

const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };

export const unsetRelease = () => loadReleaseFiles({ fact: () => null });

/**
 * The release files of a checkout whose product file is `product`, with `local` as its rational-trains.env.
 * @param {string} [local] @param {string} [product]
 */
export function releaseThrough(local = '', product = THEIRS) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-facts-'));
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    fs.writeFileSync(path.join(dir, PRODUCT_FILE), product);
    fs.writeFileSync(path.join(dir, ENV_FILE), local);
    const settings = loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null, probes: NO_PROBES });
    return loadReleaseFiles({ fact: loadFacts({ env: {}, settings }).get });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
