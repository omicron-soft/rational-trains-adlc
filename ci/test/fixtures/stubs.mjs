// The tool stubs (bin/, stub.sh), which lib/test-names.mjs puts first on PATH; a test of a real tool runs only
// where RT_TEST_REAL_TOOLS names it (or says all).
import fs from 'node:fs';
import path from 'node:path';

import { STUB_TOOLS, STUBS } from '../../../lib/test-names.mjs';

export { STUB_TOOLS, STUBS };

/** @param {string} tool @param {NodeJS.ProcessEnv} [env] */
export function realTool(tool, env = process.env) {
  const named = (env.RT_TEST_REAL_TOOLS ?? '').split(',');
  return named.includes(tool) || named.includes('all');
}

/** The skip reason for a test of the real `tool`, or false where it is opted in. @param {string} tool */
export const unlessReal = (tool) => (realTool(tool) ? false : `a test of the real ${tool}: RT_TEST_REAL_TOOLS=${tool} runs it`);

/** `rest` with the stubs ahead of it, for an environment built from nothing (cron's `/usr/bin:/bin`). @param {string} rest */
export const stubbedPath = (rest) => `${STUBS}${path.delimiter}${rest}`;

/**
 * Copies the stubs into `bin`, stub.sh beside it, for a script that puts its own folders ahead of the PATH it is
 * given (dispatch.sh's `$HOME/.local/bin`).
 * @param {string} bin
 */
export function stubsInto(bin) {
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(STUBS, '..', 'stub.sh'), path.join(bin, '..', 'stub.sh'));
  for (const tool of STUB_TOOLS) {
    fs.copyFileSync(path.join(STUBS, tool), path.join(bin, tool));
    fs.chmodSync(path.join(bin, tool), 0o755);
  }
  return bin;
}
