// node present.mjs --command <name> | --path <path>: a product's doctor check (#1506), passed when the command is on the
// PATH or the path is in the tree it runs in, else failed; it answers its invocation in the envelope, and prints nothing.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const [how, what] = process.argv.slice(2);
const invocation = JSON.parse(fs.readFileSync(process.env.RT_SEAM_INVOCATION, 'utf8'));
const { contract, seam, adapter, source, scope, component, target, environment, channel } = invocation;
const answer = (state, found) => fs.writeFileSync(process.env.RT_SEAM_RESULT, JSON.stringify({ contract, kind: 'result', seam, adapter, source, scope, component, target, environment, channel, tool: { version: process.versions.node, config: null }, ...state, ...(found ? { payload: { found } } : {}) }));

if (how === '--command' && /^[\w.-]+$/.test(what ?? '')) {
  const at = spawnSync('sh', ['-c', 'command -v "$1"', 'sh', what], { encoding: 'utf8' }).stdout.trim();
  const version = at ? /\d+\.\d+(?:\.\d+)?/.exec(spawnSync(what, ['--version'], { encoding: 'utf8' }).stdout ?? '')?.[0] : null;
  answer({ state: at ? 'passed' : 'failed' }, at ? (version ?? 'on the PATH') : 'not on the PATH');
} else if (how === '--path' && what) {
  answer({ state: fs.existsSync(what) ? 'passed' : 'failed' }, fs.existsSync(what) ? 'present' : 'missing');
} else {
  answer({ state: 'unavailable', reason: 'usage: present.mjs --command <name> | --path <path>' });
}
