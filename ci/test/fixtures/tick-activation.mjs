// node tick-activation.mjs '<json>': one deployment's tick activation in its own process, as cron starts it (#1101); the
// deployment check, smoke and health check stood in as update-activation.test.mjs's go() stands them in. Prints one JSON line.
import path from 'node:path';

import { activate } from '../../../train/activate.mjs';
import { runCommand } from '../../../train/update-trial.mjs';

const { env, home, deployment, sys, waitMs } = JSON.parse(process.argv[2]);
/** @param {string} cmd @param {string[]} args @param {any} [options] */
const run = (cmd, args, options = {}) => {
  const tool = String(args[0] ?? '');
  if (tool.endsWith('train/deployment.mjs')) {
    const loads = runCommand(process.execPath, [path.join(String(args.at(-1)), sys, 'lib/settings.mjs'), '--show'], options);
    return loads.status === 0 ? { status: 0, stdout: '  ✅ the settings load\n', stderr: '' } : { status: 1, stdout: '  ❌ the settings load\n', stderr: '' };
  }
  if (tool.endsWith('ci/system-smoke.mjs')) return { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' };
  if (tool.endsWith('train/update-health.mjs')) return { status: 0, stdout: `${JSON.stringify({ verdict: 'health_passed', line: 'health: passed', paused: null })}\n`, stderr: '' };
  return runCommand(cmd, args, options);
};
const r = activate({ caller: 'tick', inTick: true, run, env, home, deployment, waitMs });
console.log(JSON.stringify({ state: r.state, why: r.why ?? null, text: r.lines.join('\n') }));
