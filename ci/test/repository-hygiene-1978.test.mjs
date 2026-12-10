import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { systemRoot } from '../../lib/system-root.mjs';

const ROOT = systemRoot();

test('[1978-5875d4] every remote workflow action uses a full commit SHA with its tag in a comment', {
  skip: !fs.existsSync(path.join(ROOT, '.github/workflows')) && 'skip: no .github/workflows, which the published tree leaves out (#2200)',
}, () => {
  const workflows = path.join(ROOT, '.github/workflows');
  const files = fs.readdirSync(workflows, { recursive: true }).filter((f) => /\.ya?ml$/.test(f));
  const problems = [];
  let actions = 0;
  for (const file of files) {
    const lines = fs.readFileSync(path.join(workflows, file), 'utf8').split('\n');
    for (const [index, raw] of lines.entries()) {
      const line = raw.trim();
      if (!/^(?:-\s*)?uses:/.test(line)) continue;
      const use = /^(?:-\s*)?uses:\s*(?:"([^"]+)"|'([^']+)'|([^\s#]+))\s*(?:#\s*(.*))?$/.exec(line);
      assert.ok(use, `${file}:${index + 1}: cannot read ${line}`);
      const ref = use[1] ?? use[2] ?? use[3];
      if (ref.startsWith('./')) continue;
      actions += 1;
      if (ref.startsWith('docker://')) {
        if (!/@sha256:[a-f\d]{64}$/i.test(ref)) problems.push(`${file}:${index + 1}: ${ref} has no image digest`);
        continue;
      }
      if (!/^[^@\s]+@[a-f\d]{40}$/i.test(ref)) problems.push(`${file}:${index + 1}: ${ref} is not pinned by commit SHA`);
      else if (!/\bv?\d+(?:\.\d+)*\b/.test(use[4] ?? '')) problems.push(`${file}:${index + 1}: ${ref} has no tag comment`);
    }
  }
  assert.ok(actions > 0, 'the workflows contain remote actions to check');
  assert.deepEqual(problems, []);
});

const CHECKS = [
  ['claude-md.test.mjs', 'relative link', 1],
  ['rules-inventory-1423.test.mjs', 'every rule is in its home|a rule with no line', 2],
  ['instructions-1443.test.mjs', 'app-only start carries no train rule', 1],
];

for (const [file, pattern, count] of CHECKS) {
  test(`[1978-c237bb] ${file} runs its instruction checks in RT without a product CLAUDE.md`, async (t) => {
    assert.equal(fs.existsSync(path.join(ROOT, 'CLAUDE.md')), false, 'use the repository instruction set without a synthetic CLAUDE.md');
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      const { run } = require('node:test');
      const { pathToFileURL } = require('node:url');
      const path = require('node:path');
      (async () => {
        await import(pathToFileURL(path.join(workerData.root, 'lib/test-names.mjs')));
        const stream = run({ files: [workerData.file], isolation: 'none' });
        const cases = [];
        stream.on('data', ({ type, data }) => {
          if (type === 'test:pass' || type === 'test:fail') {
            cases.push({ type, name: data.name, skip: data.skip, todo: data.todo });
          }
        });
        stream.on('end', () => parentPort.postMessage(cases));
      })().catch((error) => { throw error; });
    `, {
      eval: true,
      execArgv: [],
      workerData: { root: ROOT, file: path.join(ROOT, 'cloud-reviewer/test', file) },
      env: { ...process.env, RT_PRODUCT_ROOT: ROOT, NODE_TEST_CONTEXT: '' },
    });
    t.after(() => worker.terminate());
    const results = await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error(`instruction test worker exited before reporting: ${code}`)));
    });
    const cases = results.filter((c) => new RegExp(pattern).test(c.name));
    assert.ok(cases.length >= count, `the existing checks must run (${count} expected): ${JSON.stringify(results)}`);
    assert.deepEqual(cases.filter((c) => c.type !== 'test:pass' || c.skip || c.todo), [], 'instruction checks must execute and pass, rather than skip');
    assert.equal(fs.existsSync(path.join(ROOT, 'CLAUDE.md')), false, 'the checks do not install a synthetic product entry file');
  });
}
