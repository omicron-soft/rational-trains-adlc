// node stand-in.cjs <crapper|mutator> <log> <the tool's arguments>: copies the LCOV it was handed to <log>, writes
// this folder's EDN where the real tool would, and as mutator first runs the test command once, as the baseline.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const [tool, log, ...args] = process.argv.slice(2);
const root = args[args.indexOf('--root') + 1];
fs.appendFileSync(log, fs.readFileSync(path.join(root, 'target/coverage/lcov.info'), 'utf8'));
if (tool === 'crapper') {
  fs.mkdirSync(path.join(root, '.metrics'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'crap.edn'), path.join(root, '.metrics/crap.edn'));
  process.exit(0);
}
const tests = spawnSync('sh', ['-c', args[args.indexOf('--test-command') + 1]], { cwd: root, encoding: 'utf8' });
if (tests.status !== 0) {
  console.error(`Baseline failed: ${tests.stdout}${tests.stderr}`.slice(-2000));
  process.exit(2);
}
fs.mkdirSync(path.join(root, '.metrics/mutate'), { recursive: true });
fs.copyFileSync(path.join(__dirname, 'lib.grade.edn'), path.join(root, '.metrics/mutate/lib.grade.edn'));
process.exit(3);
