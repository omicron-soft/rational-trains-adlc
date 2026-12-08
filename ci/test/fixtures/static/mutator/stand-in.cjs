// A stand-in mutator: it logs how it was called to MUTATOR_STANDIN_LOG, runs the test command once in its root as the
// baseline, in a session of its own as mutator does, and writes the file's canned snapshot from snapshots/.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const args = process.argv.slice(2);
const at = (flag) => args[args.indexOf(flag) + 1];
const [root, command, file] = [at('--root'), at('--test-command'), args[args.length - 1]];
const env = { NODE_OPTIONS: process.env.NODE_OPTIONS, RT_TEST_REAL_TOOLS: process.env.RT_TEST_REAL_TOOLS, mark: process.env.MUTATOR_RUN_MARK };
const lcov = fs.readFileSync(path.join(root, 'target/coverage/lcov.info'), 'utf8');
fs.appendFileSync(process.env.MUTATOR_STANDIN_LOG, `${JSON.stringify({ args, cwd: process.cwd(), env, lcov })}\n`);
const tests = spawn('sh', ['-c', command], { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
tests.stdout.on('data', (d) => (out += d));
tests.stderr.on('data', (d) => (out += d));
tests.on('exit', (code) => {
  if (code !== 0) {
    console.error(`Baseline failed for ${file}: ${command}\n${out.slice(-2000)}`);
    process.exit(2);
  }
  const name = `${file.replace(/\.[^.]+$/, '').replaceAll('/', '.')}.edn`;
  const canned = path.join(__dirname, 'snapshots', name);
  if (!fs.existsSync(canned)) process.exit(0);
  fs.mkdirSync(path.join(root, '.metrics/mutate'), { recursive: true });
  fs.copyFileSync(canned, path.join(root, '.metrics/mutate', name));
  process.exit(/"\s+:survived/.test(fs.readFileSync(canned, 'utf8')) ? 3 : 0);
});
