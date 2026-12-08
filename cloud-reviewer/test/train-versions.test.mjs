// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { compare, display, full, isTrainLine, manifest, next, parse, releaseVersion } from '../../train/versions.mjs';
import { carsMerged, changelogEntry, fragmentOrder, trainRelease, versionLine, whatsNewOf } from '../../train/train-release.mjs';
import { deploymentOf, verifyPreview } from '../../train/preview-verify.mjs';
import { carries } from '../../quality/prod-verify.mjs';
import { versionOf } from '../../quality/reviews.mjs';
import { oneSide, productTextCheck } from '../../ci/test/fixtures/product.mjs';

const textCheck = await productTextCheck();

test('the version scheme: the per-car line and the train line', () => {
  assert.deepEqual(parse('0.1.247.0'), [0, 1, 247, 0]);
  assert.deepEqual(parse('v0.5.1'), [0, 5, 1, 0]);
  assert.equal(parse('0.5'), null);
  assert.equal(isTrainLine('0.1.247.0'), false);
  assert.equal(isTrainLine('0.5.0.0'), true);
  assert.equal(display('0.1.247.0'), '0.1.247');
  assert.equal(display('0.5.0.0'), '0.5.0.0');
  assert.equal(display('0.5.1.2'), '0.5.1.2');
  assert.equal(full('0.1.247'), '0.1.247.0');
  assert.equal(manifest('0.5.1.2'), '0.5.1');
  assert.ok(compare('0.1.100.0', '0.1.99.0') > 0);
  assert.ok(compare('0.5.0.0', '0.1.300.0') > 0);
  assert.ok(compare('0.5.1.0', '0.5.0.9') > 0);
  assert.equal(full(next('0.1.248.0', { kind: 'train' })), '0.5.0.0');
  assert.equal(full(next('0.5.0.0', { kind: 'train' })), '0.5.1.0');
  assert.equal(full(next('0.5.1.3', { kind: 'train' })), '0.5.2.0');
  assert.equal(full(next('0.5.1.0', { kind: 'manual' })), '0.5.1.1');
  assert.equal(full(next('0.1.248.0', { kind: 'manual' })), '0.1.249.0');
  assert.equal(full(next('0.5.3.1', { kind: 'train', phase: 6 })), '0.6.0.0');
  assert.throws(() => next('0.6.0.0', { kind: 'train', phase: 5 }), /behind/);
  assert.equal(releaseVersion('0.5.2.0', '0.5.1.4'), '0.5.2.0');
  assert.equal(releaseVersion('0.5.1.0', '0.5.1.0'), '0.5.2.0');
  assert.equal(versionOf('v0.1.248.0 feat: x (#605)'), '0.1.248');
  assert.equal(versionOf('v0.5.0.0 feat: x (#605)'), '0.5.0.0');
  assert.equal(carries('a.version="0.1.206",b', '0.1.206'), true);
  assert.equal(carries('const aEe="0.5.0.0",oEe=1', '0.5.0.0'), true, "the build's stamp, assigned");
  assert.equal(carries('[{"version":"0.5.0.0","date":"2026-10-09"}]', '0.5.0.0'), false, 'the release history is not the stamp (#645)');
  assert.equal(carries('a.version="0.1.206"', '0.1.20'), false);
  assert.equal(carries('x="0.5.0"', '0.5.0.0'), false);
});

// protects: the release reads the Version line, the What's new section and the fragments in the plan's order
test("the train release's parts", () => {
  assert.equal(versionLine('Baseline\n**Version:** 0.5.1. The train release.\n'), '0.5.1.0');
  assert.equal(versionLine('Version: <0.5.x, the train>'), null);
  assert.equal(versionLine('Version: 0.5.2.0'), '0.5.2.0');
  assert.equal(versionLine('**Version:** **0.5.1.2**, a cart.'), '0.5.1.2');
  assert.throws(() => versionLine('Version: 0.1.250.1'), /on the per-car line the fourth digit is never bumped, a reader sees the same 0\.1\.250/);
  assert.throws(() => versionLine('Version: 0.5.1.2.3'), /not a version/);
  const body = '## Goal\n\nx\n\n## What\'s new\n\n<!-- for the client -->\nYou can now see a thing.\n\nAnd another.\n\n## Rules\n\n- y\n';
  assert.equal(whatsNewOf(body), 'You can now see a thing.\n\nAnd another.');
  assert.equal(whatsNewOf("## What's new\n\n<written for the client at the close-out>\n"), null);
  assert.equal(whatsNewOf('## Goal\n'), null);
  const plan = [613, 606, 612];
  assert.deepEqual(fragmentOrder(['README.md', '612.md', '700.md', '613.md', '606.md'], plan), ['613.md', '606.md', '612.md', '700.md']);
  assert.equal(changelogEntry('0.5.1.0', '2026-10-20', ['- one (#613)\n', '\n- two (#606)\n']), '## 0.5.1.0 — 2026-10-20\n\n- one (#613)\n- two (#606)\n');
  assert.deepEqual(carsMerged('Merge pull request #701 from example-owner/feat/613-statuses\nMerge pull request #702 from example-owner/fix/606-flags\nMerge remote-tracking branch origin/main\nMerge pull request #703 from example-owner/feat/613-more'), [613, 606]);
  assert.deepEqual(carsMerged('Merge pull request #704 from example-owner/hotfix-ui\x1fv0.5.1.1 fix: a thing (#650)\n\x1eMerge pull request #705 from example-owner/feat/613-x\x1fsomething (#613)\x1e'), [650, 613]);
  assert.deepEqual(carsMerged('Merge pull request #706 from example-owner/hotfix-ui\x1fv0.5.1.2 fix: b (#651)\n\nDepends on (#99).\x1e'), [651], 'the title line, not the description');
});

// protects: [2116-af394b] a product fragment's `**Change:**` line copied into the client-readable CHANGELOG entry
test('[2116-af394b] a product entry drops a fragment\'s kind line and keeps its bullets', () => {
  assert.equal(changelogEntry('1.0.0.0', '2026-12-03', ['**Change:** feature\n- A thing.\n', '**Change:** fix\n\n- Another.\n  - Under it.\n']), '## 1.0.0.0 — 2026-12-03\n\n- A thing.\n- Another.\n  - Under it.\n');
});

function trainRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'train-release-'));
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  w('VERSION', '0.5.0.2\n');
  w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.5.0"\n}\n');
  w('apps/web/src/utils/changelog.generated.json', '[]\n');
  w('CHANGELOG.md', '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.5.0.2 — 2026-10-10\n\n- a hotfix\n');
  w('apps/web/src/content/release-notes.md', '<!--\n  rules\n-->\n\n## 0.5.0.2\n\nA fix.\n');
  w('apps/web/scripts/generate-changelog.mjs', "import fs from 'node:fs';\nfs.writeFileSync('apps/web/src/utils/changelog.generated.json', JSON.stringify([fs.readFileSync('VERSION', 'utf8').trim()]) + '\\n');\n");
  w('changelog.d/README.md', 'fragments\n');
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  g('checkout', '-qb', 'train/0.5.1');
  w('changelog.d/606.md', '- **Flags** (#606).\n');
  w('changelog.d/613.md', '- **Statuses** (#613).\n');
  g('add', '-A');
  g('commit', '-qm', 'two cars');
  g('push', '-q', 'origin', 'train/0.5.1');
  return { dir, work, g };
}

test("a train's release: one version, one entry, one PR", { skip: oneSide() }, async () => {
  const r = trainRepo();
  const cwd = process.cwd();
  process.chdir(r.work);
  try {
    const calls = [];
    const sh = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'gh') return 'https://github.com/o/r/pull/700\n';
      return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    };
    const issue = (body) => () => ({ title: 'Autopilot session 2026-10-20: Flags and statuses (#613, #606)', body, cars: [613, 606] });
    const plan = '| # | car |\n|---|---|\n| 1 | #613: statuses |\n| 2 | #606: flags |\n';
    const base = { train: 640, sh, lowerImpl: () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] }), today: () => '2026-10-20', log: () => {}, textCheck };
    assert.throws(() => trainRelease({ ...base, readTrainImpl: issue(`Short name: Flags\n\n${plan}`) }), /no "## What's new" section/);
    assert.throws(() => trainRelease({ ...base, readTrainImpl: issue(`Version: 0.5.3\n\n## What's new\n\nNew things.\n`) }), /the next train release after main's 0\.5\.0\.2 is 0\.5\.1\.0/);
    assert.equal(calls.filter((c) => c[0] === 'gh').length, 0);
    const out = trainRelease({ ...base, readTrainImpl: issue(`**Short name:** Flags and statuses\n**Version:** 0.5.1\n\n${plan}\n## What's new\n\nYou can now switch a feature off without an update.\n\n## Rules\n`) });
    assert.equal(out.version, '0.5.1.0');
    const read = (f) => fs.readFileSync(path.join(r.work, f), 'utf8');
    assert.equal(read('VERSION'), '0.5.1.0\n');
    assert.match(read('apps/web/package.json'), /"version": "0\.5\.1"/);
    assert.match(read('CHANGELOG.md'), /-->\n\n## 0\.5\.1\.0 — 2026-10-20\n\n- \*\*Statuses\*\* \(#613\)\.\n- \*\*Flags\*\* \(#606\)\.\n\n## 0\.5\.0\.2/);
    assert.match(read('apps/web/src/content/release-notes.md'), /-->\n\n## 0\.5\.1\.0\n\nYou can now switch a feature off without an update\.\n\n## 0\.5\.0\.2/);
    assert.equal(read('apps/web/src/utils/changelog.generated.json'), '["0.5.1.0"]\n');
    assert.deepEqual(fs.readdirSync(path.join(r.work, 'changelog.d')), ['README.md']);
    assert.equal(r.g('status', '--porcelain'), '');
    assert.equal(r.g('rev-parse', 'HEAD').trim(), r.g('rev-parse', 'origin/train/0.5.1').trim(), 'pushed to the train branch');
    const pr = calls.find((c) => c[0] === 'gh');
    assert.deepEqual(pr.slice(1, 9), ['pr', 'create', '--base', 'main', '--head', 'train/0.5.1', '--title', 'v0.5.1.0 train: Flags and statuses (#640)']);
    const closing = [...pr.at(-1).matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)/gi)].map((m) => Number(m[1]));
    assert.deepEqual(closing, [640], 'the closing keyword names the train issue and nothing else');
  } finally {
    process.chdir(cwd);
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('the train branch preview, at the merge commit', async () => {
  const list = [
    { Branch: 'train/0.5.1', Source: 'aaaaaaa', Deployment: 'https://old.acme-app-9sa.pages.dev' },
    { Branch: 'feat/1-x', Source: 'bbbbbbb', Deployment: 'https://other.acme-app-9sa.pages.dev' },
    { Branch: 'train/0.5.1', Source: 'bbbbbbb', Deployment: 'https://new.acme-app-9sa.pages.dev', Build: 'https://dash.cloudflare.com/x' },
  ];
  assert.equal(deploymentOf(list, { branch: 'train/0.5.1', sha: 'b'.repeat(40) }).Deployment, 'https://new.acme-app-9sa.pages.dev');
  assert.equal(deploymentOf(list, { branch: 'train/0.5.1', sha: 'c'.repeat(40) }), null);
  let t = 0;
  const now = () => t;
  const sleep = async (ms) => {
    t += ms;
  };
  const answers = { 'https://new.acme-app-9sa.pages.dev/': ['text/html', '<script src="/assets/index-AbC.js">'], 'https://new.acme-app-9sa.pages.dev/assets/index-AbC.js': ['application/javascript', 'export const x = 1;'] };
  const fetchImpl = async (url) => (url in answers ? new Response(answers[url][1], { status: 200, headers: { 'content-type': answers[url][0] } }) : new Response('<!doctype html><p>Not found.</p>', { status: 404, headers: { 'content-type': 'text/html' } }));
  const { serves } = await import('../../train/preview-verify.mjs');
  let lists = 0;
  const listImpl = () => (++lists < 3 ? list.slice(0, 2) : list);
  const ok = await verifyPreview({ branch: 'train/0.5.1', sha: 'b'.repeat(40), listImpl, servesImpl: (u) => serves(u, { fetchImpl }), sleep, now, timeoutMs: 600_000 });
  assert.deepEqual([ok.ok, ok.bundle, lists], [true, 'assets/index-AbC.js', 3]);
  delete answers['https://new.acme-app-9sa.pages.dev/assets/index-AbC.js'];
  t = 0;
  const bad = await verifyPreview({ branch: 'train/0.5.1', sha: 'b'.repeat(40), listImpl: () => list, servesImpl: (u) => serves(u, { fetchImpl }), sleep, now, timeoutMs: 60_000 });
  assert.deepEqual([bad.ok, bad.why], [false, 'the bundle answered 404']);
});
