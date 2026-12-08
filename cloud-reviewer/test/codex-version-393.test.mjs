import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CODEX_MIN_VERSION, CODEX_UPGRADE, codexTooOld, codexVersionOf, modelNotFoundLine } from '../codex-train.mjs';
import { checkDeployment, MARK } from '../../train/deployment.mjs';

const ITEM = "the Codex CLI's version (codex --version)";
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-version-393-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const answers = path.join(dir, 'answers');
fs.mkdirSync(answers);

/** The item's line, with the stand-in codex in ci/test/fixtures/bin answering `codex --version`. @param {string} reviewers @param {string | null} said */
async function codexLine(reviewers, said) {
  const checkout = fs.mkdtempSync(path.join(dir, 'checkout-'));
  fs.mkdirSync(path.join(checkout, '.git'));
  fs.writeFileSync(path.join(checkout, 'rational-trains.env'), `RT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-repo\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n${reviewers}\n`);
  fs.writeFileSync(path.join(checkout, 'rational-trains.product.conf'), 'RT_APP_DIR=app\nRT_VERSION_LINE=1.0\n');
  if (said == null) fs.rmSync(path.join(answers, 'codex.out'), { force: true });
  else fs.writeFileSync(path.join(answers, 'codex.out'), said);
  const refused = () => {
    throw new Error('not asked here');
  };
  const io = {
    env: { HOME: path.join(dir, 'home') },
    root: checkout,
    home: path.join(dir, 'home'),
    codeRoot: dir,
    probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null },
    logins: { gh: () => null, gcloud: () => null },
    gh: refused,
    query: refused,
    secret: refused,
    httpStatus: async () => 0,
    run: (/** @type {string} */ file, /** @type {string[]} */ args) => {
      if (file !== 'codex') return null;
      try {
        return execFileSync(file, args, { encoding: 'utf8', env: { ...process.env, RT_STUB_ANSWERS: answers }, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        return null;
      }
    },
  };
  const { lines } = await checkDeployment(io);
  return lines.find((l) => l.includes(ITEM))?.trim() ?? assert.fail(lines.join('\n'));
}

// protects: an old codex-cli that cannot reach the plan's model passing --check
test('#393 --check refuses a codex-cli below the minimum, printing its upgrade; ➖ where no list names Codex', async () => {
  const old = await codexLine('RT_CAR_REVIEWERS=sonnet,codex', 'codex-cli 0.156.1\n');
  assert.equal(old, `${MARK.bad} ${ITEM}: codex-cli 0.156.1, older than ${CODEX_MIN_VERSION}, which reaching the model through a ChatGPT login needs: ${CODEX_UPGRADE}`);
  assert.equal(await codexLine('RT_CLOSEOUT_REVIEWERS=claude,codex', 'codex-cli 0.166.0\n'), `${MARK.ok} ${ITEM}: codex-cli 0.166.0`);
  assert.match(await codexLine('RT_CLOSEOUT_REVIEWERS=codex', null), new RegExp(`^${MARK.bad} .*named no version .*: ${CODEX_UPGRADE.replace(/[.@]/g, '\\$&')}$`));
  assert.equal(await codexLine('RT_CAR_REVIEWERS=sonnet', 'codex-cli 0.156.1\n'), `${MARK.notMine} ${ITEM}: neither RT_CAR_REVIEWERS nor RT_CLOSEOUT_REVIEWERS names Codex`);
  assert.equal(CODEX_UPGRADE, `npm install -g @openai/codex@${CODEX_MIN_VERSION}`);
});

test('#393 the version compares by number, never as text', () => {
  assert.equal(codexVersionOf('codex-cli 0.166.0-alpha.2'), '0.166.0');
  assert.equal(codexVersionOf('no version here'), null);
  assert.deepEqual(['0.99.9', '0.165.9', '0.166.0', '0.166.1', '1.0.0'].map((v) => codexTooOld(v, '0.166.0')), [true, true, false, false, false]);
});

// protects: a model_not_found run reading as a bare "empty answer", with no word of the CLI's version
test('#393 a model_not_found run names the CLI version and the upgrade; another failure names nothing', () => {
  const event = JSON.stringify({ type: 'error', message: "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account. (model_not_found)" });
  assert.equal(modelNotFoundLine({ stdout: `${event}\n`, stderr: '' }, { version: () => '0.156.1' }), `codex: model_not_found on codex-cli 0.156.1; a CLI older than ${CODEX_MIN_VERSION} cannot reach the model through a ChatGPT login: ${CODEX_UPGRADE}`);
  assert.match(modelNotFoundLine({ stdout: '', stderr: 'ERROR: model_not_found\n' }, { version: () => null }) ?? '', /on codex-cli \(its version not read\)/);
  const answer = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'the diff handles model_not_found' } });
  assert.equal(modelNotFoundLine({ stdout: `${answer}\n`, stderr: '' }, { version: () => assert.fail('not read') }), null);
});
