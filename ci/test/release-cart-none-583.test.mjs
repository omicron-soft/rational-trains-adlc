import { test } from 'node:test';
import assert from 'node:assert/strict';

import { releasePlan, trainRelease } from '../../train/train-release.mjs';
import { NO_LINE } from '../../train/versions.mjs';

const tail = '\n\n| # | car |\n|---|---|\n| 1 | #88: a car |\n\n## Rules\n';
const cart = (version) => `**Kind:** cart (🛒)\n**Short name:** Copy Cart\n${version ? `**Version:** ${version}\n` : ''}${tail}`;

function dryRun(body) {
  const lines = [];
  const sh = (cmd, args) => {
    const a = args.join(' ');
    if (a === 'rev-parse --abbrev-ref HEAD') return 'train/0.7.17\n';
    if (args[0] === 'rev-parse') return 'c0ffee\n';
    if (a === 'show origin/main:VERSION') return '0.7.16\n';
    return '';
  };
  const out = trainRelease({
    train: 590,
    dryRun: true,
    sh,
    prefix: 'rational-trains/',
    copy: true,
    line: NO_LINE,
    release: { version: 'VERSION', manifest: null, client: null, changelog: 'CHANGELOG.md', list: ['VERSION', 'CHANGELOG.md'], generate: null },
    lowerImpl: () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] }),
    readTrainImpl: () => ({ title: 'x', body, cars: [88] }),
    listDir: (d) => (d === 'changelog.d' ? ['88.md', 'README.md'] : []),
    readFile: () => '- **A car** (#88).\n',
    today: () => '2026-11-06',
    log: (l) => lines.push(l),
  });
  return { out, lines };
}

// protects: under RT_VERSION_LINE=none a product's copy releases a cart at the next third part, as plan-lint accepts it
test('#583: under RT_VERSION_LINE=none a cart in a product copy releases at the next third part', () => {
  const at = (body, opts = {}) => releasePlan({ train: 590, body, mainVersion: '0.7.16', line: NO_LINE, ...opts });
  assert.deepEqual(at(cart('0.7.17')), { version: '0.7.17.0', kind: 'train', note: null });
  assert.equal(at(cart(null)).version, '0.7.17.0');
  assert.throws(() => at(cart(null), { manual: true }), /--manual asks for a fourth digit, and RT_VERSION_LINE=none has none/);
  assert.throws(() => at(cart('0.7.16.1')), /fourth digit is never bumped/);
  assert.throws(() => at(cart('0.7.18')), /the next train release after main's 0\.7\.16 is 0\.7\.17\.0/);

  const { out, lines } = dryRun(cart('0.7.17'));
  assert.deepEqual([out.version, out.kind, out.branch, out.title], ['0.7.17.0', 'train', 'train/0.7.17', 'v0.7.17.0 cart: Copy Cart (#590)']);
  assert.match(out.entry, /^## 0\.7\.17 — 2026-11-06/m);
  assert.ok(lines.includes("== the branch train/0.7.17 is v0.7.17.0's, a train release"), lines.join('\n'));
});

// protects: on a real version line a cart still takes its fourth digit
test('#583: on a version line a cart still needs its fourth digit', () => {
  const at = (body, opts = {}) => releasePlan({ train: 590, body, mainVersion: '0.5.17.1', line: [0, 5], ...opts });
  assert.deepEqual(at(cart('0.5.17.2')), { version: '0.5.17.2', kind: 'manual', note: null });
  assert.equal(at(cart(null), { manual: true }).version, '0.5.17.2');
  assert.throws(() => at(cart('0.5.18')), /line says cart, but its Version line says 0\.5\.18\.0, a train release: a cart takes the fourth digit/);
  assert.throws(() => at(cart(null)), /would be released as 0\.5\.18\.0, a train release/);
});
