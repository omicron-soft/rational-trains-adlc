#!/usr/bin/env node
// @ts-check
// node rational-trains/train/analysers.mjs [--root DIR]   the commands that install this machine's missing analysers, printed, never run (#1105)
import path from 'node:path';
import { parseArgs } from 'node:util';

import { PlatformError, platformOf, standIn } from '../lib/platform.mjs';
import { checkoutRoot, ConfigError, isMainModule, loadSettings, REPO_ROOT } from '../lib/settings.mjs';
import { defaultIo, localAnalysers } from './deployment.mjs';

/** The check's analysers item names this, so its own line stays one line. @param {ReturnType<typeof defaultIo>} io @returns {Promise<{ lines: string[], status: number }>} */
export async function analyserCommands(io) {
  let runner;
  let platform;
  try {
    runner = String(loadSettings({ env: io.env, root: io.root, repoRoot: io.root ?? REPO_ROOT }).get('localRunner') ?? 'host');
    platform = platformOf(standIn(io.env));
  } catch (error) {
    if (!(error instanceof ConfigError || error instanceof PlatformError)) throw error;
    return { lines: [`not read: ${error.message.split('\n')[0]}`], status: 1 };
  }
  const v = await localAnalysers(io, platform, runner);
  return { lines: v.commands ? ['# Run by a person; nothing here has run.', ...v.commands] : [`Nothing to install: ${v.note}.`], status: 0 };
}

if (isMainModule(import.meta.url)) {
  const { values } = parseArgs({ options: { root: { type: 'string' } } });
  const { lines, status } = await analyserCommands(defaultIo({ root: path.resolve(values.root ?? checkoutRoot()) }));
  console.log(lines.join('\n'));
  process.exitCode = status;
}
