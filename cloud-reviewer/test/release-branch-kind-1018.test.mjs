import { test } from 'node:test';
import assert from 'node:assert/strict';

import { releaseBranch, releasePlan, trainRelease } from '../../train/train-release.mjs';
import { oneSide, productTextCheck } from '../../ci/test/fixtures/product.mjs';

const textCheck = await productTextCheck();

const MAIN = '0.5.17.1';
const tail = '\n\n| # | car |\n|---|---|\n| 1 | #1009: carts |\n\n## What\'s new\n\nNothing you can see changes in this one.\n\n## Rules\n';
const CART = `**Kind:** cart (🛒)\n**Short name:** Reviewer Trial\n**Version:** **0.5.17.2**, by the same rule as 0.5.17.1.${tail}`;
const TRAIN = `**Kind:** standard\n**Short name:** One Journal\n**Version:** 0.5.18. The train release.${tail}`;

function run({ branch, body, dryRun = false }) {
  const calls = [];
  const writes = [];
  const lines = [];
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    const a = args.join(' ');
    if (cmd === 'gh') return 'https://github.com/o/r/pull/900\n';
    if (cmd !== 'git') return '';
    if (a === 'status --porcelain' || args[0] === 'fetch' || args[0] === 'log') return '';
    if (a === 'rev-parse --abbrev-ref HEAD') return `${branch}\n`;
    if (args[0] === 'rev-parse') return 'c0ffee\n';
    if (a === 'show origin/main:VERSION') return `${MAIN}\n`;
    return '';
  };
  const args = {
    train: 988,
    dryRun,
    sh,
    lowerImpl: () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] }),
    readTrainImpl: () => ({ title: 'x', body, cars: [1009] }),
    listDir: (d) => (d === 'changelog.d' ? ['1009.md', 'README.md'] : []),
    readFile: (f) =>
      ({
        'CHANGELOG.md': '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.5.17.1 — 2026-10-14\n\n- a cart\n',
        'apps/web/src/content/release-notes.md': '<!--\n  rules\n-->\n\n## 0.5.17.1\n\nA fix.\n',
        'apps/web/package.json': '{\n  "version": "0.5.17"\n}\n',
      })[f] ?? '- **Carts release themselves** (#1009).\n',
    writeFile: (f) => writes.push(f),
    today: () => '2026-10-15',
    log: (l) => lines.push(l),
    textCheck,
  };
  let out = null;
  let error = null;
  try {
    out = trainRelease(args);
  } catch (e) {
    error = e;
  }
  const acted = calls.filter(([cmd, sub]) => cmd === 'gh' || ['commit', 'push', 'rm', 'add'].includes(sub));
  return { out, error, writes, acted, lines };
}

test("#1018: the release's branch is the one its version names", { skip: oneSide() }, () => {
  assert.equal(releaseBranch('0.5.17.2', 'manual'), 'train/0.5.17.2');
  assert.equal(releaseBranch('0.5.18.0', 'train'), 'train/0.5.18');
  assert.equal(releaseBranch('0.6.0.0', 'train'), 'train/0.6.0');

  const cartOnTrain = run({ branch: 'train/0.5.18', body: CART });
  assert.match(String(cartOnTrain.error?.message), /this is train\/0\.5\.18, but v0\.5\.17\.2 is a manual release, released from train\/0\.5\.17\.2/);
  assert.deepEqual([cartOnTrain.writes, cartOnTrain.acted], [[], []], 'refused before anything is written');
  const trainOnCart = run({ branch: 'train/0.5.17.2', body: TRAIN });
  assert.match(String(trainOnCart.error?.message), /this is train\/0\.5\.17\.2, but v0\.5\.18\.0 is a train release, released from train\/0\.5\.18/);
  assert.deepEqual([trainOnCart.writes, trainOnCart.acted], [[], []], 'refused before anything is written');
  assert.match(String(run({ branch: 'train/0.5.19', body: TRAIN }).error?.message), /released from train\/0\.5\.18/);
  assert.match(String(run({ branch: 'train/0.5.18', body: CART, dryRun: true }).error?.message), /released from train\/0\.5\.17\.2/);

  const cart = run({ branch: 'train/0.5.17.2', body: CART, dryRun: true });
  assert.equal(cart.error, null, String(cart.error));
  assert.deepEqual([cart.out.version, cart.out.kind, cart.out.branch], ['0.5.17.2', 'manual', 'train/0.5.17.2']);
  assert.ok(cart.lines.includes('== the branch train/0.5.17.2 is v0.5.17.2\'s, a manual release'), cart.lines.join('\n'));
  const train = run({ branch: 'train/0.5.18', body: TRAIN });
  assert.equal(train.error, null, String(train.error));
  assert.deepEqual([train.out.version, train.out.kind], ['0.5.18.0', 'train']);
  assert.ok(train.lines.includes('== the branch train/0.5.18 is v0.5.18.0\'s, a train release'), train.lines.join('\n'));
  assert.ok(train.acted.some(([cmd]) => cmd === 'gh'), 'the real run goes on to its PR');
});

test("#1018: a release's kind is the issue's Kind line's", () => {
  const at = (body, opts = {}) => releasePlan({ train: 988, body, mainVersion: MAIN, ...opts });

  assert.throws(() => at('**Kind:** cart\n**Version:** 0.5.18.'), /#988's \*\*Kind:\*\* line says cart, but its Version line says 0\.5\.18\.0, a train release: a cart takes the fourth digit, never a train number \(the next is 0\.5\.17\.2, versions\.mjs next --manual\); write \*\*Version:\*\* 0\.5\.17\.2 on it$/);
  assert.throws(() => at('**Kind:** cart (🛒)\n**Version:** <0.5.x>'), /#988's \*\*Kind:\*\* line says cart, but it has no Version line, so it would be released as 0\.5\.18\.0, a train release.*0\.5\.17\.2.*or pass --manual/);
  assert.throws(() => at('**Kind:** cart'), /would be released as 0\.5\.18\.0, a train release/);
  for (const kind of ['**Kind:** standard\n', '**Kind:** ambulance\n', '']) {
    assert.throws(() => at(`${kind}**Version:** 0.5.17.2`), /#988's \*\*Kind:\*\* is (standard|ambulance) \(a train; a cart says \*\*Kind:\*\* cart\), but its Version line says 0\.5\.17\.2, a manual release: a train takes the next train number, 0\.5\.18\.0/, kind || 'no Kind line');
  }
  assert.throws(() => at('**Kind:** standard', { manual: true }), /#988's \*\*Kind:\*\* is standard .*, but --manual asks for 0\.5\.17\.2, a manual release: a train takes the next train number, 0\.5\.18\.0/);
  assert.throws(() => at('<!-- **Kind:** cart -->\n**Version:** 0.5.17.2'), /is standard/);

  assert.deepEqual(at('**Kind:** cart\n**Version:** 0.5.17.2'), { version: '0.5.17.2', kind: 'manual', note: null });
  assert.equal(at('**Kind:** cart', { manual: true }).version, '0.5.17.2');
  assert.deepEqual(at('**Kind:** standard\n**Version:** 0.5.18.'), { version: '0.5.18.0', kind: 'train', note: null });
  assert.deepEqual(at('**Kind:** ambulance\n**Version:** 0.5.18.'), { version: '0.5.18.0', kind: 'train', note: null });
  assert.equal(at('**Version:** 0.5.18').version, '0.5.18.0', 'no Kind line is a standard train');
});
