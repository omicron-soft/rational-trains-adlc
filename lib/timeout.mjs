#!/usr/bin/env node
// @ts-check
// node lib/timeout.mjs [-k <duration>] <duration> <command> [args…]: GNU timeout's subset, where it is missing (macOS).
// Exit 124 at the limit, 125 its own error, 126 or 127 when the command cannot run, else the command's status.
import os from 'node:os';
import { durationOf, signalGroup, superviseGroup, TIMED_OUT } from './supervise.mjs';

/** @param {string} text @returns {never} */
const say = (text) => {
  process.stderr.write(`timeout: ${text}\n`);
  process.exit(125);
};

/** @param {string | undefined} text @returns {number} milliseconds; 0 is no limit */
const msOf = (text) => durationOf(text) ?? say(`invalid time interval '${text ?? ''}'`);

const args = process.argv.slice(2);
let killAfter = 0;
while (args.length && args[0].startsWith('-')) {
  const flag = /** @type {string} */ (args.shift());
  if (flag === '--') break;
  if (flag === '-k' || flag === '--kill-after') killAfter = msOf(args.shift());
  else if (flag.startsWith('--kill-after=')) killAfter = msOf(flag.slice('--kill-after='.length));
  else if (/^-k./.test(flag)) killAfter = msOf(flag.slice(2));
  else say(`unknown option '${flag}'`);
}
if (args.length < 2) say('usage: timeout [-k <duration>] <duration> <command> [args…]');
const limit = msOf(args.shift());
const [command, ...rest] = args;

const { child, pgid, state } = superviseGroup(command, rest, { stdio: 'inherit', limitMs: limit, graceMs: killAfter > 0 ? killAfter : null });
for (const signal of /** @type {const} */ (['SIGTERM', 'SIGINT', 'SIGHUP'])) process.on(signal, () => signalGroup(pgid, signal));
child.on('error', (e) => {
  const code = /** @type {NodeJS.ErrnoException} */ (e).code;
  process.stderr.write(`timeout: failed to run command '${command}': ${e.message}\n`);
  process.exit(code === 'ENOENT' ? 127 : 126);
});
child.on('exit', (code, signal) => {
  if (state.timedOut) process.exit(TIMED_OUT);
  process.exit(code ?? 128 + (signal ? os.constants.signals[signal] : 0));
});
