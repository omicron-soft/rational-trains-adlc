// node adapter.mjs <result> [--another-commit | --write-nothing | --noisy | --hang | --killed]: a stand-in seam adapter; it answers the invocation with
// <result>'s state and payload, and keeps a raw artifact where <result> names one.
import fs from 'node:fs';
import path from 'node:path';

const [template, mode] = process.argv.slice(2);
if (mode === '--write-nothing') {
  console.error('the stand-in wrote nothing');
  process.exit(3);
}
if (mode === '--noisy') {
  const line = `${'x'.repeat(1023)}\n`.repeat(2048);
  fs.writeSync(1, line);
  fs.writeSync(2, line);
}
const invocation = JSON.parse(fs.readFileSync(process.env.RT_SEAM_INVOCATION, 'utf8'));
const result = JSON.parse(fs.readFileSync(template, 'utf8'));
const { contract, adapter, scope, component, target, environment, channel } = invocation;
const source = mode === '--another-commit' ? { ...invocation.source, commit: 'f'.repeat(40) } : invocation.source;
if (result.raw) fs.writeFileSync(path.join(invocation.report, result.raw), 'the tool said so\n');
fs.writeFileSync(process.env.RT_SEAM_RESULT, JSON.stringify({ ...result, contract, adapter, source, scope, component, target, environment, channel }));
if (mode === '--hang') setTimeout(() => {}, 600_000);
if (mode === '--killed') process.kill(process.pid, 'SIGKILL');
