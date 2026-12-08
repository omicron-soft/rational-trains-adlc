const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
fs.appendFileSync(globalThis.cfg.log, `${JSON.stringify(args)}\n`);
if (args[0] === '-c') {
  process.stdout.write(JSON.stringify({ vcs_info: { vcs: 'git', commit_id: globalThis.cfg.commit } }));
  process.exit(0);
}
const opt = (k) => args[args.indexOf(k) + 1];
for (const line of fs.readFileSync(opt('--predictions_path'), 'utf8').split('\n').filter(Boolean)) {
  const p = JSON.parse(line);
  const fixed = /^\+ {4}return a \+ b$/m.test(p.model_patch);
  const dir = path.join('logs', 'run_evaluation', opt('--run_id'), p.model_name_or_path.replaceAll('/', '__'), p.instance_id);
  fs.mkdirSync(dir, { recursive: true });
  const f2p = fixed ? { success: ['test_add'], failure: [] } : { success: [], failure: ['test_add'] };
  const tests_status = { FAIL_TO_PASS: f2p, PASS_TO_PASS: { success: ['test_zero'], failure: [] } };
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ [p.instance_id]: { patch_successfully_applied: true, resolved: fixed, tests_status } }));
}
