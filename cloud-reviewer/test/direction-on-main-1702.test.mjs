import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ENV_FILE, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { checkDeployment, MARK, wizardChangesOff } from '../../train/deployment.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { onMain } from '../../train/setup/steps/60-machine-install.mjs';
import { main as wizard } from '../../train/setup/wizard.mjs';

const GITHUB = 'https://github.com/acme/shop.git';
const OWN_AGENTS = '# Our rules\n\nKeep the tests green.\n';
const LABEL = "the wizard's changes on origin/main";
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'direction-on-main-1702-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const run = (/** @type {string} */ file, /** @type {string[]} */ args) => {
  const r = spawnSync(file, args, { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};

/** A product on origin/main as bootstrap leaves it, its own AGENTS.md, no direction yet. @param {string} name @param {string} [ignore] */
function product(name, ignore = '') {
  const origin = path.join(dir, `${name}.git`);
  const root = path.join(dir, name);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  fs.writeFileSync(path.join(root, PRODUCT_FILE), 'RT_APP_DIR=.\nRT_QA_DIR=none\n');
  fs.writeFileSync(path.join(root, 'AGENTS.md'), OWN_AGENTS);
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n${ignore}`);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'bootstrap');
  git(root, 'config', `url.${origin}.pushInsteadOf`, GITHUB);
  git(root, 'remote', 'add', 'origin', GITHUB);
  git(root, 'push', '-q', '-u', 'origin', 'main');
  return root;
}

/** The deployment step alone, as the wizard runs it with the answers given. @param {string} root @param {Record<string, string>} answers */
async function deployment(root, answers) {
  const said = [];
  const io = { root, home: `${root}.home`, env: {}, dryRun: false, tty: false, run, gh: () => assert.fail('gh was asked'), say: (/** @type {string} */ l) => said.push(l), ask: async () => false, prompt: async () => '', settings: () => loadSettings({ env: {}, root, localDir: null, repoRoot: root }) };
  const file = path.join(dir, `${path.basename(root)}.answers.json`);
  fs.writeFileSync(file, JSON.stringify(answers));
  const facts = (/** @type {string} */ id, /** @type {unknown} */ value) => ({ id, title: id, detect: () => value, questions: () => [], apply: () => ({ lines: [], status: 0, commands: [] }) });
  const machine = { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } };
  const status = await wizard(['--answers', file], { io: /** @type {any} */ (io), steps: [facts('machine', machine), facts('keys', { claude: 'found' }), deploymentStep(() => ({ lines: [], status: 0 }))] });
  assert.equal(status, 0, said.join('\n'));
}

/** @param {string} root */
const offOf = (root) => wizardChangesOff((args) => run('git', ['-C', root, ...args]).stdout || null, root)?.map((o) => [o.file, o.state]);
/** @param {{ argv: string[] }[]} commands */
const runAll = (commands) => commands.forEach((c) => execFileSync(c.argv[0], c.argv.slice(1), { stdio: 'ignore' }));

/** The check's line for the item. @param {string} root */
async function checkLine(root) {
  const none = () => assert.fail('not read here');
  const io = { env: { HOME: root }, root, home: root, codeRoot: root, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null }, logins: { gh: () => null, gcloud: () => null }, gh: none, run: (/** @type {string} */ file, /** @type {string[]} */ args) => {
    const r = file === 'git' ? run(file, args) : null;
    return r?.status === 0 ? r.stdout : null;
  }, query: async () => none(), secret: none, httpStatus: async () => 500 };
  const { lines } = await checkDeployment(/** @type {any} */ (io));
  return lines.find((l) => l.includes(LABEL))?.trim() ?? assert.fail(lines.join('\n'));
}

// protects: a setup that reads ✅ while origin/main, where the trains work, holds neither the direction's drafts nor AGENTS.md's pointer
test('#1702 a fresh setup at the default places: the drafts and AGENTS.md are among the wizard\'s changes, committed with its settings and read on origin/main', async () => {
  const root = product('fresh');
  await deployment(root, {});
  const off = offOf(root) ?? [];
  for (const file of ['docs/product.md', 'docs/principles.md', 'AGENTS.md']) assert.deepEqual(off.find(([f]) => f === file), [file, 'uncommitted'], JSON.stringify(off));
  assert.match(await checkLine(root), /^❌ .*docs\/product\.md uncommitted/);
  const first = onMain(/** @type {any} */ ({ root, run }));
  assert.deepEqual(first.commands.map((c) => c.id), ['product-commit', 'product-push']);
  assert.deepEqual(first.commands[0].argv.filter((a) => ['docs/product.md', 'docs/principles.md', 'AGENTS.md'].includes(a)).toSorted(), ['AGENTS.md', 'docs/principles.md', 'docs/product.md']);
  runAll(first.commands);
  assert.match(git(root, 'show', 'origin/main:docs/product.md'), /^# Product\n/);
  assert.match(git(root, 'show', 'origin/main:AGENTS.md'), /docs\/principles\.md.*#1578/);
  assert.deepEqual(offOf(root), []);
  assert.equal(onMain(/** @type {any} */ ({ root, run })).lines[0].mark, MARK.ok);
  assert.match(await checkLine(root), /^✅ /);
});

// protects: a moved place whose new draft and replaced pointer stay off origin/main, or the wizard's own unpushed commit of them read as the person's
test('#1702 a rerun that moves a place: the new draft and AGENTS.md are committed with the product file, and their unpushed commit is offered the push', async () => {
  const root = product('moved');
  await deployment(root, {});
  runAll(onMain(/** @type {any} */ ({ root, run })).commands);
  await deployment(root, { 'deployment.RT_PRODUCT_DOC': 'plan/product.md' });
  const off = offOf(root) ?? [];
  assert.deepEqual(off.filter(([f]) => f !== PRODUCT_FILE).toSorted(), [['AGENTS.md', 'uncommitted'], ['plan/product.md', 'uncommitted']], JSON.stringify(off));
  const commit = onMain(/** @type {any} */ ({ root, run })).commands.find((c) => c.id === 'product-commit');
  assert.ok(commit && [PRODUCT_FILE, 'plan/product.md', 'AGENTS.md'].every((f) => commit.argv.includes(f)), JSON.stringify(commit));
  runAll([commit]);
  assert.deepEqual(onMain(/** @type {any} */ ({ root, run })).commands.map((c) => c.id), ['product-push'], "the wizard's own commit is no commit of the person's");
  git(root, 'push', '-q', 'origin', 'main');
  assert.match(git(root, 'show', 'origin/main:AGENTS.md'), /plan\/product\.md/);
  assert.deepEqual(offOf(root), []);
});

// protects: a draft the product's .gitignore keeps out offered for a commit that can never carry it, or a change of the person's swept in
test('#1702 an ignored draft stays out, and AGENTS.md with lines of the person\'s beside the pointer is theirs to commit', async () => {
  const root = product('ignored', 'docs/principles.md\n');
  fs.mkdirSync(path.join(root, 'docs'));
  fs.writeFileSync(path.join(root, 'docs/principles.md'), '# Ours, kept off git\n');
  await deployment(root, {});
  fs.appendFileSync(path.join(root, 'AGENTS.md'), 'A line of mine.\n');
  assert.deepEqual(offOf(root)?.filter(([f]) => f !== PRODUCT_FILE).toSorted(), [['AGENTS.md', 'yours'], ['docs/product.md', 'uncommitted']]);
  const said = onMain(/** @type {any} */ ({ root, run }));
  assert.match(said.lines.map((l) => l.text).join('\n'), /AGENTS\.md holds changes of yours beside the wizard's, which the commands below leave out/);
  const commit = said.commands.find((c) => c.id === 'product-commit');
  assert.ok(commit?.argv.includes('docs/product.md') && !commit.argv.includes('AGENTS.md') && !commit.argv.includes('docs/principles.md'), JSON.stringify(commit));
});
