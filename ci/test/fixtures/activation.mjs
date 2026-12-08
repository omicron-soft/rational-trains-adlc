// The controller stood in for the real dispatch.sh and --install (#934): each call a line of HOME/activations.jsonl, a
// tick's refusal while the dispatcher's lock names a train (D1 of #961), a failure while HOME/activation-fails holds why,
// else the worktree moved to the fetched origin/main as a tick moved it before.
import fs from 'node:fs';
import path from 'node:path';

const SOURCE = `import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { stateDir, trainLock } from '../lib/files.mjs';

export function activate({ caller, env = process.env, deployment = null }) {
  const wt = env.DISPATCH_WORKTREE;
  fs.appendFileSync(path.join(env.HOME, 'activations.jsonl'), JSON.stringify({ caller, wt, deployment }) + '\\n');
  const train = trainLock(env.DISPATCH_STATE_DIR || stateDir(env.HOME, deployment));
  if (caller === 'tick' && fs.existsSync(train)) {
    const why = 'train #' + (JSON.parse(fs.readFileSync(train, 'utf8')).train ?? '?') + ' runs (' + train + '): a train keeps the versions it started on';
    return { code: 3, state: 'busy', caller, why, did: [], left: [], lines: ['activation: nothing activated, ' + why] };
  }
  const git = (...args) => execFileSync('git', ['-C', wt, ...args], { encoding: 'utf8' }).trim();
  const head = git('rev-parse', 'HEAD');
  const fails = path.join(env.HOME, 'activation-fails');
  if (fs.existsSync(fails)) {
    const why = fs.readFileSync(fails, 'utf8').trim();
    return { code: 1, state: 'failed', caller, step: 'smoke', why, did: [], left: [], lines: ['activation: FAILED at the smoke (' + why + '); ' + head.slice(0, 8) + ' stays installed'] };
  }
  git('fetch', '-q', 'origin', 'main');
  const sha = git('rev-parse', 'origin/main');
  if (sha === head) return { code: 0, state: 'current', caller, sha, did: [], left: [], lines: ['activation: current, ' + sha.slice(0, 8)] };
  git('checkout', '-q', '--detach', sha);
  return { code: 0, state: 'activated', caller, sha, did: [], left: [], lines: ['activation: ' + sha.slice(0, 8) + ' activated, from ' + head.slice(0, 8)] };
}

const argv = process.argv.slice(2);
if (process.argv[1]?.endsWith('activate.mjs') && argv[0] === '--tick') {
  const r = activate({ caller: 'tick', deployment: argv[1] === '--deployment' ? argv[2] || null : undefined });
  for (const line of r.lines) console.log(line);
  console.log(JSON.stringify({ ok: r.code === 0, state: r.state }));
  process.exitCode = r.code;
}
`;

/** Lays the stand-in over the copy's own controller, before the copy is committed. @param {string} system the copy's folder */
export const standInActivation = (system) => fs.writeFileSync(path.join(system, 'train/activate.mjs'), SOURCE);

/** @param {string} home @returns {{ caller: string, wt: string, deployment: string | null }[]} */
export const activations = (home) => {
  const file = path.join(home, 'activations.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};
