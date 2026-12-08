// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { verdictOf } from '../verdict.mjs';
import { aliasOf, targetOf } from '../target.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const E2E = { verdict: 'PASSED', line: '2 of 2 flows passed; P1 0, P2 0, P3 0', profile: 'iPhone 15', rows: 0, flows: [{ id: 'sign-in-out', status: 'passed' }, { id: 'import', status: 'failed', error: 'timeout' }], findings: [{ severity: 'P2', check: 'tap', what: 'small', flows: ['import', null] }, { severity: 'P3', check: 'x', what: 'hidden', flows: [] }], leftOut: [{ id: 'export', why: 'no file' }] };
const SWEEP = { verdict: 'FAILED', line: 'P1 1, P2 0, P3 0', profiles: ['a', 'b'], pages: ['/app/x'], findings: [{ severity: 'P1', check: 'overflow', what: 'wide', pages: ['/app/x'], roles: ['test'], profiles: ['a'] }] };

test('the verdict line: read from any findings.json, NO-REPORT when it cannot be read', () => {
  const e2e = verdictOf('e2e', JSON.stringify(E2E));
  assert.equal(e2e.verdict, 'PASSED');
  assert.deepEqual(e2e.lines, ['== E2E PASSED: 2 of 2 flows passed; P1 0, P2 0, P3 0 (iPhone 15)', '   passed sign-in-out', '   FAILED import: timeout', '   rows: 0', '   P2 tap: small [import]', '   left out export: no file']);
  const sweep = verdictOf('sweep', JSON.stringify(SWEEP));
  assert.equal(sweep.verdict, 'FAILED');
  assert.deepEqual(sweep.lines, ['== SWEEP FAILED: P1 1, P2 0, P3 0 (2 profiles, 1 pages)', '   P1 overflow: wide [/app/x; test; a]']);

  const { flows, ...noFlows } = E2E;
  const bare = verdictOf('e2e', JSON.stringify(noFlows));
  assert.equal(bare.verdict, 'NO-REPORT');
  assert.deepEqual(bare.lines, ['== E2E: findings.json has no flows (it says PASSED)']);
  assert.equal(verdictOf('e2e', JSON.stringify({ ...E2E, flows: 'x' })).verdict, 'NO-REPORT');
  assert.equal(verdictOf('sweep', JSON.stringify({ ...SWEEP, pages: undefined })).verdict, 'NO-REPORT');
  assert.equal(verdictOf('e2e', JSON.stringify({ ...E2E, verdict: undefined })).lines[0], '== E2E: findings.json has no verdict');
  for (const text of ['', 'not json', 'null', '[]', '3']) {
    for (const kind of ['e2e', 'sweep']) assert.equal(verdictOf(kind, text).verdict, 'NO-REPORT', `${kind}: ${JSON.stringify(text)}`);
  }
  assert.deepEqual(verdictOf('sweep', '').lines, ['== SWEEP: no findings.json arrived']);
  assert.doesNotThrow(() => verdictOf('e2e', JSON.stringify({ ...E2E, findings: [{ severity: 'P1' }], flows: [null] })));
  for (const junk of [null, 3, 'x']) {
    assert.deepEqual(verdictOf('e2e', JSON.stringify({ ...E2E, findings: [junk] })).lines.filter((l) => l.startsWith('   P')), [], String(junk));
    assert.deepEqual(verdictOf('sweep', JSON.stringify({ ...SWEEP, findings: [junk] })).lines, ['== SWEEP FAILED: P1 1, P2 0, P3 0 (2 profiles, 1 pages)'], String(junk));
  }
  assert.throws(() => verdictOf('nope', '{}'), /no such run kind/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verdict-1139-'));
  try {
    const out = path.join(dir, 'verdict');
    const cli = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/verdict.mjs'), 'e2e', out], { input: JSON.stringify(noFlows), encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(fs.readFileSync(out, 'utf8'), 'NO-REPORT');
    assert.match(cli.stdout, /^== E2E: findings\.json has no flows/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const [file, kind] of [[`${systemPrefix()}ci/cloud-e2e.sh`, 'e2e'], [`${systemPrefix()}ci/cloud-sweep.sh`, 'sweep']]) {
    const wrapper = read(file);
    assert.match(wrapper, new RegExp(`node (?:rational-trains|\\$rt)/ci/verdict\\.mjs ${kind} "\\$tmp/verdict"`), file);
    assert.doesNotMatch(wrapper, /JSON\.parse\(s\)/, `${file}: no printer of its own left`);
    assert.ok(wrapper.indexOf('verdict.mjs') < wrapper.indexOf('== report:'), file);
  }
});

const LIST = [
  { Branch: 'train/0.5.20', Source: '0fb4550', Deployment: 'https://3370e7e8.acme-app-9sa.pages.dev' },
  { Branch: 'fix/877-qa-tools', Source: '86a75b7', Deployment: 'https://affba6da.acme-app-9sa.pages.dev' },
  { Branch: 'train/0.5.20', Source: '9dd5a1b', Deployment: 'https://42dcc653.acme-app-9sa.pages.dev' },
  { Branch: 'feat/a-very-long-branch-name-that-goes-on', Source: 'abcdef1', Deployment: 'https://11112222.acme-app-9sa.pages.dev' },
];

test("a preview's run is named after the preview's branch and commit, never the checkout's", () => {
  assert.equal(aliasOf('train/0.5.20'), 'train-0-5-20');
  assert.equal(aliasOf('Fix/877_QA'), 'fix-877-qa');
  assert.equal(aliasOf('feat/a-very-long-branch-name-that-goes-on'), 'feat-a-very-long-branch-name');
  assert.deepEqual(targetOf(LIST, 'https://42dcc653.acme-app-9sa.pages.dev/app/x'), { branch: 'train/0.5.20', commit: '9dd5a1b', url: 'https://42dcc653.acme-app-9sa.pages.dev/app/x' });
  assert.deepEqual(targetOf(LIST, 'https://train-0-5-20.acme-app-9sa.pages.dev'), { branch: 'train/0.5.20', commit: '0fb4550', url: 'https://3370e7e8.acme-app-9sa.pages.dev' });
  assert.deepEqual(targetOf(LIST, 'https://FEAT-A-VERY-LONG-BRANCH-NAME.acme-app-9sa.pages.dev/app/x?y=1'), { branch: 'feat/a-very-long-branch-name-that-goes-on', commit: 'abcdef1', url: 'https://11112222.acme-app-9sa.pages.dev/app/x?y=1' });
  const building = [{ Branch: 'train/0.5.20', Source: 'aaaaaaa', Deployment: 'https://99990000.acme-app-9sa.pages.dev', Status: 'Building' }, { Branch: 'train/0.5.20', Source: 'bbbbbbb', Deployment: 'https://88880000.acme-app-9sa.pages.dev', Status: 'Failure' }, { ...LIST[0], Status: '5 minutes ago' }];
  assert.deepEqual(targetOf(building, 'https://train-0-5-20.acme-app-9sa.pages.dev'), { branch: 'train/0.5.20', commit: '0fb4550', url: 'https://3370e7e8.acme-app-9sa.pages.dev' });
  assert.equal(targetOf(building, 'https://99990000.acme-app-9sa.pages.dev').commit, 'aaaaaaa');
  assert.equal(targetOf(building.slice(0, 2), 'https://train-0-5-20.acme-app-9sa.pages.dev'), null, 'none finished: unknown, on the alias');
  assert.equal(targetOf(LIST, 'https://nope.acme-app-9sa.pages.dev'), null);
  assert.equal(targetOf(LIST, 'https://train-0-5-20.other-9sa.pages.dev'), null);
  assert.equal(targetOf([{ Branch: 'b', Source: '', Deployment: 'https://aa.x.pages.dev' }], 'https://aa.x.pages.dev'), null);
  assert.equal(targetOf(null, 'https://aa.x.pages.dev'), null);
  assert.equal(targetOf(LIST, 'not a url'), null);

  for (const file of [`${systemPrefix()}ci/cloud-sweep.sh`, `${systemPrefix()}ci/cloud-e2e.sh`]) {
    const wrapper = read(file);
    const local = wrapper.indexOf('commit=$(git rev-parse --short HEAD)');
    const lookup = Math.max(wrapper.indexOf('node rational-trains/ci/target.mjs "$url"'), wrapper.indexOf('node $rt/ci/target.mjs "$url"'));
    assert.ok(local > 0 && lookup > local, `${file}: the target replaces the local names`);
    assert.ok(lookup < wrapper.indexOf('run="$('), `${file}: before the run is named`);
    assert.match(wrapper, /branch=\$\{host%%\.\*\}; commit=unknown/, file);
    const parse = wrapper.match(/^\s*(read -r branch commit pinned [^\n]*)$/m);
    assert.ok(parse, `${file}: the url is taken from the lookup`);
    const out = spawnSync('bash', ['-c', `set -euo pipefail; url=https://train-0-5-20.acme-app-9sa.pages.dev; target='train/0.5.20 0fb4550 https://3370e7e8.acme-app-9sa.pages.dev'; ${parse[1]}; printf '%s|%s|%s' "$branch" "$commit" "$url"`], { encoding: 'utf8' });
    assert.equal(out.stdout, 'train/0.5.20|0fb4550|https://3370e7e8.acme-app-9sa.pages.dev', `${file}: ${out.stderr}`);
    assert.ok(wrapper.indexOf(parse[1]) < wrapper.indexOf('_URL=$url'), `${file}: before the build is sent`);
  }
});

function sweepStep({ sweepExit = 0, uploadFails = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-run-1139-'));
  const tmp = path.join(dir, '.tmp');
  const bin = path.join(dir, '.bin');
  for (const d of ['.tmp', '.bin', 'rational-trains/ci', 'rational-trains/lib', 'qa']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.copyFileSync(path.join(systemRoot(), 'ci/sweep-run.sh'), path.join(dir, 'rational-trains/ci/sweep-run.sh'));
  fs.writeFileSync(path.join(dir, 'rational-trains/lib/product.mjs'), "process.stdout.write('qa');\n");
  fs.writeFileSync(path.join(dir, 'qa/sweep.mjs'), `import fs from 'node:fs';\nconst out = process.argv[process.argv.indexOf('--out') + 1];\nfs.writeFileSync(out + '/findings.json', '{}');\nfs.writeFileSync(out + '/report.html', 'r');\nprocess.exit(${sweepExit});\n`);
  fs.writeFileSync(path.join(dir, 'rational-trains/ci/upload-report.mjs'), `const dir = process.argv[2];\nconst which = dir.endsWith('sweep-out') ? 'report' : 'findings';\nprocess.exit(which === ${JSON.stringify(uploadFails)} ? 1 : 0);\n`);
  fs.writeFileSync(path.join(bin, 'npm'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  const r = spawnSync('bash', ['rational-trains/ci/sweep-run.sh'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: tmp, PLAYWRIGHT_VERSION: '1.0.0', SWEEP_URL: 'http://127.0.0.1:1', RUN_DIR: 'run', REPORTS_BUCKET: 'bucket' } });
  const left = fs.readdirSync(tmp);
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: r.status, stdout: r.stdout, left };
}

test('the sweep step: its exit code, and no temp folder left on any way out', () => {
  const ok = sweepStep();
  assert.equal(ok.status, 0);
  assert.deepEqual(ok.left, [], 'the temp folder is removed after a clean run');
  const couldNotRun = sweepStep({ sweepExit: 2 });
  assert.equal(couldNotRun.status, 2, "the sweep's own status");
  assert.deepEqual(couldNotRun.left, []);
  for (const which of ['report', 'findings']) {
    const failed = sweepStep({ uploadFails: which });
    assert.equal(failed.status, 3, which);
    assert.match(failed.stdout, which === 'report' ? /the report did not upload/ : /findings\.json did not upload/);
    assert.deepEqual(failed.left, [], `${which}: the temp folder is removed after a failed upload too`);
  }
  assert.match(read(`${systemPrefix()}ci/sweep-run.sh`), /or 3 when the report or findings\.json did not upload/);
});
