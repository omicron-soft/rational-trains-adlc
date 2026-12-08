// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SYSTEM_BASELINE_DIR, formatBaseline, readBaseline } from '../static/ratchet.mjs';
import { declaredBy, notApplicable } from '../static/run.mjs';
import { GATE_NAMES, PRODUCT_FILE, parseEnvFile } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { LAUNCHER_FILES } from '../copy-integrity.mjs';

const ROOT = systemRoot();
const CONF = parseEnvFile(fs.readFileSync(path.join(ROOT, PRODUCT_FILE), 'utf8'), PRODUCT_FILE);
// #887: deps and mutator are held in report, by their adapters' REPORT_ONLY.
const REQUIRED = ['crapper', 'depcruise', 'deps', 'eslint', 'gitleaks', 'jscpd', 'knip', 'mutator', 'osv', 'rt-max-lines', 'rt-tsc', 'semgrep'];
const TOOLS = new Set([...GATE_NAMES.tools, ...GATE_NAMES.system]);

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

async function toolProblems(tool, { root, baselineDir }) {
  const out = [];
  const why = await notApplicable(tool, { root, appDir: CONF.RT_APP_DIR, systemDir: '.' });
  if (why) out.push(`${tool}: not applicable (${why})`);
  try {
    const { mode } = readBaseline(baselineDir, tool);
    const want = (await declaredBy(tool)).reportOnly ? 'report' : 'enforce';
    if (mode !== want) out.push(`${tool}: its baseline is ${mode}, not ${want}`);
  } catch (error) {
    out.push(`${tool}: ${error.message}`);
  }
  return out;
}

async function problems({ conf = CONF, root = ROOT, baselineDir = SYSTEM_BASELINE_DIR } = {}) {
  const gates = conf.RT_GATES.split(' ');
  const out = REQUIRED.filter((tool) => !gates.includes(tool)).map((tool) => `${tool}: not in RT_GATES`);
  for (const tool of gates.filter((g) => TOOLS.has(g))) out.push(...(await toolProblems(tool, { root, baselineDir })));
  const needed = [conf.RT_ESLINT_CONFIG, ...conf.RT_STATIC_SOURCE.split(' ')];
  out.push(...needed.filter((rel) => !fs.existsSync(path.join(root, conf.RT_APP_DIR, rel))).map((rel) => `${rel}: not in the tree`));
  return out;
}

function treeWithout({ drop = [], devDependency = null }) {
  const dir = scratch('rt-887-tree-');
  for (const entry of fs.readdirSync(ROOT)) {
    if (['.git', 'node_modules', 'package.json', ...drop].includes(entry)) continue;
    fs.symlinkSync(path.join(ROOT, entry), path.join(dir, entry));
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  delete pkg.devDependencies[devDependency];
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  return dir;
}

// protects: a factory gate silently not applicable, unheld, or held only in report on its own tree
test('#887 every static gate of the factory applies to its own tree and is held by an enforcing baseline', async () => {
  assert.deepEqual(await problems(), []);
});

// protects: the smoke itself passing once a required gate leaves RT_GATES, so removing a gate removes its check
test('#887 the smoke fails when a required gate is left out of RT_GATES', async () => {
  const gates = CONF.RT_GATES.split(' ').filter((g) => g !== 'knip').join(' ');
  assert.deepEqual(await problems({ conf: { ...CONF, RT_GATES: gates } }), ['knip: not in RT_GATES']);
});

// protects: a baseline switched off or to report, or deleted, passing the smoke
test('#887 the smoke fails when a gate baseline is off, report or missing', async () => {
  const dir = scratch('rt-887-baseline-');
  for (const file of fs.readdirSync(SYSTEM_BASELINE_DIR)) fs.copyFileSync(path.join(SYSTEM_BASELINE_DIR, file), path.join(dir, file));
  for (const [tool, mode] of [['eslint', 'off'], ['knip', 'report']]) fs.writeFileSync(path.join(dir, `${tool}.json`), formatBaseline({ ...readBaseline(dir, tool), mode }));
  fs.rmSync(path.join(dir, 'jscpd.json'));
  assert.deepEqual(await problems({ baselineDir: dir }), ['eslint: its baseline is off, not enforce', 'jscpd: jscpd.json cannot be read (ENOENT)', 'knip: its baseline is report, not enforce']);
});

// protects: a gate's package or config taken out of the tree reading as a passing smoke
test("#887 the smoke fails when a gate's package or config file is taken out", async () => {
  assert.deepEqual(await problems({ root: treeWithout({ devDependency: 'knip' }) }), ['knip: not applicable (the app (.) does not install knip)']);
  const noConfigs = treeWithout({ drop: ['.dependency-cruiser.cjs', 'eslint.factory.config.mjs'] });
  assert.deepEqual(await problems({ root: noConfigs }), ['depcruise: not applicable (the repository has no .dependency-cruiser.cjs)', 'eslint.factory.config.mjs: not in the tree']);
});

// protects: the factory's Semgrep counting the files cloud-test.sh writes into the upload, the branch's commits among them (#888)
test("#888 the factory's .semgrepignore leaves out every file the launcher adds to a run", () => {
  const ignored = fs.readFileSync(path.join(ROOT, '.semgrepignore'), 'utf8').split('\n');
  assert.deepEqual(LAUNCHER_FILES.map((file) => path.posix.basename(file)).filter((name) => !ignored.includes(name)), []);
});
