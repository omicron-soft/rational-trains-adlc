import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const CHECKS = fileURLToPath(new URL('../../../lib/seams/checks.mjs', import.meta.url));
const RUN_TESTS = fs.readFileSync(fileURLToPath(new URL('../../run-tests.sh', import.meta.url)), 'utf8').split('\n');

/** run-tests.sh's resolution of the lint, format and type checks (#460), run by this checkout's checks.mjs. */
export function checksBlock() {
  const from = RUN_TESTS.indexOf('check_list=$(mktemp)');
  const to = RUN_TESTS.indexOf('done < "$check_list"');
  if (from < 0 || to < from) throw new Error('run-tests.sh resolves its checks between check_list=$(mktemp) and done < "$check_list"');
  return RUN_TESTS.slice(from, to + 1).join('\n').replace('node $rt/lib/seams/checks.mjs', `node ${JSON.stringify(CHECKS)}`);
}
