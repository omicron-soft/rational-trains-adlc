import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { carReviewers } from '../../lib/reviewers.mjs';
import { ConfigError, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { configuredRoles, defaultsOf, resolve, reviewEffortOf, settingsLines } from '../../train/settings.mjs';

const BLANK = fileURLToPath(new URL('../../ci/test/fixtures/blank-product', import.meta.url));
const NONE = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
// The first product's two lines in its committed product file, copied: the new defaults must leave them as they are.
const FIRST_LINES = ['RT_CAR_REVIEWERS=sonnet,deepseek_agentic,kimi_agentic', 'RT_CLOSEOUT_REVIEWERS=codex'];

/** A checkout of its own, so no primary checkout's rational-trains.env is read. @param {string[]} [lines] */
function productOf(lines = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'defaults-185-'));
  fs.cpSync(BLANK, dir, { recursive: true });
  fs.mkdirSync(path.join(dir, '.git'));
  if (lines.length) fs.appendFileSync(path.join(dir, PRODUCT_FILE), `\n${lines.join('\n')}\n`);
  const settings = loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null, probes: NONE });
  return { dir, settings };
}

/** The lane's line the gate prints for a car with this body. @param {any} settings @param {string} body */
const laneLine = (settings, body = '') => {
  const defaults = defaultsOf(configuredRoles({ settings }), reviewEffortOf(settings));
  return settingsLines({ car: 7, settings: resolve({ car: 7, carBody: body, defaults }).settings }).at(-1);
};

// protects: a new installation reviews each car with Sonnet alone at high and each train with Claude alone (#185)
test('#185 a blank product with no local file: Sonnet per car at high, Claude per train, both at the system level', () => {
  const { dir, settings } = productOf();
  try {
    assert.deepEqual([settings.resolve('RT_CAR_REVIEWERS')?.value, settings.resolve('RT_CAR_REVIEWERS')?.level], ['sonnet', 'system']);
    assert.deepEqual([settings.resolve('RT_CLOSEOUT_REVIEWERS')?.value, settings.resolve('RT_CLOSEOUT_REVIEWERS')?.level], ['claude', 'system']);
    assert.deepEqual([...carReviewers(() => settings).keys], ['sonnet']);
    assert.equal(reviewEffortOf(settings), 'high');
    assert.match(laneLine(settings), /its lane reviews with claude-pr\.mjs --effort high and starts /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the precedence of the review effort: the car's line, then the product's, then the system's (#185)
test("#185 a product's RT_SONNET_EFFORT wins over the default, and a car's **Review effort:** line wins over both", () => {
  const { dir, settings } = productOf(['RT_SONNET_EFFORT=max']);
  try {
    assert.deepEqual([settings.resolve('RT_SONNET_EFFORT')?.value, settings.resolve('RT_SONNET_EFFORT')?.level], ['max', 'project']);
    assert.match(laneLine(settings), /claude-pr\.mjs --effort max /);
    assert.match(laneLine(settings, '**Review effort:** low\n'), /claude-pr\.mjs --effort low /);
    fs.appendFileSync(path.join(dir, PRODUCT_FILE), 'RT_SONNET_EFFORT=High\n');
    assert.throws(() => reviewEffortOf(loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null, probes: NONE })), (e) => e instanceof ConfigError && /\(RT_SONNET_EFFORT\) is not an effort the CLI takes/.test(e.message));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a product that pins its own lists keeps them at the project level, the first product's unchanged (#185)
test("#185 the first product's committed reviewer lines resolve as before, at the project level", () => {
  const { dir, settings } = productOf(FIRST_LINES);
  try {
    assert.deepEqual([settings.resolve('RT_CAR_REVIEWERS')?.value, settings.resolve('RT_CAR_REVIEWERS')?.level], ['sonnet,deepseek_agentic,kimi_agentic', 'project']);
    assert.deepEqual([settings.resolve('RT_CLOSEOUT_REVIEWERS')?.value, settings.resolve('RT_CLOSEOUT_REVIEWERS')?.level], ['codex', 'project']);
    assert.deepEqual([...carReviewers(() => settings).keys], ['sonnet', 'deepseek_agentic', 'kimi_agentic']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
