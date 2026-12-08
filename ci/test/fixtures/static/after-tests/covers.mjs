import fs from 'node:fs';
import path from 'node:path';

export const AFTER_TESTS = 'it reads the LCOV the tests leave';

export async function run(ctx) {
  if (!ctx.lcov.every((file) => path.isAbsolute(file) && fs.existsSync(file))) throw new Error(`not absolute files: ${ctx.lcov.join(', ')}`);
  return { version: '1.0.0', findings: ctx.lcov.map((file) => ({ rule: 'lcov-file', file: path.basename(file) })), metrics: { files: ctx.lcov.length } };
}
