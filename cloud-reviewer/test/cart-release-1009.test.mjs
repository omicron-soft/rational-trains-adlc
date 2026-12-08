import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { releaseBody, releaseKind, releasePlan, trainRelease, versionLine } from '../../train/train-release.mjs';
import { oneSide, productTextCheck } from '../../ci/test/fixtures/product.mjs';

const textCheck = await productTextCheck();

function fixture(branch) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cart-release-'));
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
  g('checkout', '-qb', branch);
  w('changelog.d/1009.md', '- **Carts release themselves** (#1009).\n');
  w('changelog.d/986.md', '- **Train-level reviews are recorded** (#986).\n');
  g('add', '-A');
  g('commit', '-qm', 'two cars');
  g('push', '-q', 'origin', branch);
  return { dir, work, g, read: (f) => fs.readFileSync(path.join(work, f), 'utf8') };
}

function release({ branch, body, manual = false }) {
  const r = fixture(branch);
  const cwd = process.cwd();
  process.chdir(r.work);
  try {
    const calls = [];
    const lines = [];
    const sh = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'gh') return 'https://github.com/o/r/pull/900\n';
      return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    };
    const out = trainRelease({ train: 988, manual, sh, lowerImpl: () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] }), readTrainImpl: () => ({ title: 'x', body, cars: [1009, 986] }), today: () => '2026-10-15', log: (l) => lines.push(l), textCheck });
    const files = ['VERSION', 'apps/web/package.json', 'CHANGELOG.md', 'apps/web/src/content/release-notes.md', 'apps/web/src/utils/changelog.generated.json'];
    return {
      out,
      lines,
      text: Object.fromEntries(files.map((f) => [f, r.read(f)])),
      fragments: fs.readdirSync(path.join(r.work, 'changelog.d')),
      clean: r.g('status', '--porcelain') === '',
      pushed: r.g('rev-parse', 'HEAD').trim() === r.g('rev-parse', `origin/${branch}`).trim(),
      commit: r.g('log', '-1', '--format=%s').trim(),
      pr: calls.find((c) => c[0] === 'gh'),
    };
  } finally {
    process.chdir(cwd);
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
}

const plan = '| # | car |\n|---|---|\n| 1 | #1009: carts |\n| 2 | #986: reviews |\n';
const whatsNew = "\n## What's new\n\nNothing you can see changes in this one.\n\n## Rules\n";

test("a cart's release and a train's, from the same fixture", { skip: oneSide() }, () => {
  const cart = release({ branch: 'train/0.5.0.3', body: `**Kind:** cart (🛒)\n\n**Short name:** Reviewer Trial\n\n**Version:** **0.5.0.3**, by the same rule as 0.5.0.2: a release outside a train takes the fourth digit.\n\n${plan}${whatsNew}` });
  const train = release({ branch: 'train/0.5.1', body: `**Short name:** Flags\n**Version:** 0.5.1. The train release.\n\n${plan}${whatsNew}` });
  for (const [r, v, three, noun, name] of [
    [cart, '0.5.0.3', '0.5.0', 'cart', 'Reviewer Trial'],
    [train, '0.5.1.0', '0.5.1', 'train', 'Flags'],
  ]) {
    assert.equal(r.out.version, v);
    assert.equal(r.text.VERSION, `${v}\n`, 'VERSION, four parts');
    assert.equal(JSON.parse(r.text['apps/web/package.json']).version, three, "package.json, VERSION's first three parts");
    assert.match(r.text['CHANGELOG.md'], new RegExp(`-->\\n\\n## ${v.replace(/\./g, '\\.')} — 2026-10-15\\n\\n- \\*\\*Carts release themselves\\*\\* \\(#1009\\)\\.\\n- \\*\\*Train-level reviews are recorded\\*\\* \\(#986\\)\\.\\n\\n## 0\\.5\\.0\\.2 — `));
    assert.match(r.text['apps/web/src/content/release-notes.md'], new RegExp(`-->\\n\\n## ${v.replace(/\./g, '\\.')}\\n\\nNothing you can see changes in this one\\.\\n\\n## 0\\.5\\.0\\.2\\n`));
    assert.equal(r.text['apps/web/src/utils/changelog.generated.json'], `["${v}"]\n`);
    assert.deepEqual(r.fragments, ['README.md'], 'the fragments assembled and removed');
    assert.ok(r.clean && r.pushed, 'one commit, pushed to the branch');
    assert.equal(r.commit, `v${v} release: ${noun} #988, ${name}`);
    assert.deepEqual(r.pr.slice(1, 9), ['pr', 'create', '--base', 'main', '--head', r.out.branch, '--title', `v${v} ${noun}: ${name} (#988)`]);
    const closing = [...r.pr.at(-1).matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)/gi)].map((m) => Number(m[1]));
    assert.deepEqual(closing, [988], 'closes its own issue and nothing else');
  }
  assert.equal(cart.out.kind, 'manual');
  assert.equal(train.out.kind, 'train');
  assert.match(cart.pr.at(-1), /^The release of cart #988, \*\*Reviewer Trial\*\*, as \*\*v0\.5\.0\.3\*\* \(a manual release: the fourth digit/);
  assert.match(train.pr.at(-1), /^The release of train #988, \*\*Flags\*\*, as \*\*v0\.5\.1\.0\*\* \(one version per train\)/);
  assert.match(cart.lines[0], /^== v0\.5\.0\.3, the next manual release after main's 0\.5\.0\.2: cart #988, Reviewer Trial$/);
});

test('a manual release is the next fourth digit, and nothing else', () => {
  const at = (body, opts = {}) => releasePlan({ train: 988, body, mainVersion: '0.5.17.1', ...opts });
  const cart = (line) => `**Kind:** cart\n${line}`;
  assert.deepEqual(at(cart('**Version:** **0.5.17.2**, by the same rule as `0.5.17.1`: a release outside a train takes the fourth digit (`versions.mjs next --manual`).')), { version: '0.5.17.2', kind: 'manual', note: null });
  assert.deepEqual(at('**Version:** 0.5.18. A train.'), { version: '0.5.18.0', kind: 'train', note: null });
  assert.throws(() => at(cart('**Version:** 0.5.17.3')), /the next manual release after main's 0\.5\.17\.1 is 0\.5\.17\.2: fix the Version line$/);
  assert.throws(() => at(cart('**Version:** 0.5.18.1')), /the next manual release after main's 0\.5\.17\.1 is 0\.5\.17\.2/, 'a cart never moves the train number');
  assert.throws(() => at(cart('**Version:** 0.5.17.1')), /is not above main's 0\.5\.17\.1/);
  assert.throws(() => at('**Version:** 0.5.18', { manual: true }), /--manual, but the train issue's Version line says 0\.5\.18\.0, a train release/);
  assert.throws(() => at('**Version:** 0.5.17.2', { phase: '6' }), /--phase starts a train release/);
  assert.throws(() => at('', { manual: true, phase: '6' }), /--phase starts a train release/);
  assert.throws(() => versionLine('Version: 0.1.250.1'), /fourth digit is never bumped/);
  const none = at(cart('**Version:** <0.5.x>'), { manual: true });
  assert.equal(none.version, '0.5.17.2');
  assert.match(none.note, /released as 0\.5\.17\.2, the next manual release after main's 0\.5\.17\.1$/);
  assert.equal(at('').version, '0.5.18.0', 'no line and no --manual: the next train release, as before');
  assert.deepEqual(['0.5.17.2', '0.5.18.0'].map(releaseKind), ['manual', 'train']);
  assert.match(releaseBody({ train: 1, name: 'n', version: '0.5.17.2', branch: 'train/0.5.17.2', cars: [2], noun: 'cart', kind: 'manual' }), /The cart issue closes when this merges/);
});
