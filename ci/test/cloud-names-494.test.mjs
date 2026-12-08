import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CLOUD_JOBS, cloudJobOf, ConfigError, jobMark, loadSettings, OLD_CLOUD_NAMES, PRODUCT_FILE, takeJob } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { checkDeployment, MARK } from '../../train/deployment.mjs';
import { itemsOf, namesOf } from '../../train/setup/steps/50-cloud.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';

const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const JOBS = /** @type {(keyof typeof CLOUD_JOBS)[]} */ (Object.keys(CLOUD_JOBS));
const PROJECT = ['RT_REPO_OWNER=example-owner', 'RT_REPO_NAME=example-repo', 'RT_GCP_PROJECT=example-project', 'RT_DATASET=example_dataset'];
const REPOSITORY_ITEM = "the runner's Docker repository in the region (RT_GCP_REGION)";

/** A checkout with its product file (null: none) and rational-trains.env, and a home. @param {{ product?: string | null, env?: string[] }} [o] */
function standIn({ product = 'RT_APP_DIR=.\n', env = PROJECT } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-names-609-')));
  const root = path.join(dir, 'checkout');
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.mkdirSync(home);
  if (product != null) fs.writeFileSync(path.join(root, PRODUCT_FILE), product);
  fs.writeFileSync(path.join(root, 'rational-trains.env'), [...env, ''].join('\n'));
  return { root, home };
}
/** @param {string} root @param {Record<string, string>} [env] */
const settingsOf = (root, env = {}) => loadSettings({ env, root, repoRoot: root, localDir: null, probes: NO_PROBES });
/** @param {ReturnType<typeof loadSettings>} s */
const cloudNames = (s) => ({ runnerRepository: s.get('runnerRepository'), ...Object.fromEntries(JOBS.map((j) => [j, cloudJobOf(s, j)])) });
const { prefix: OLD, runnerRepository: OLD_TOOLS } = OLD_CLOUD_NAMES;
const OLD_FIRST = { runnerRepository: OLD_TOOLS, probeJob: `${OLD}-probe`, coverageJob: `${OLD}-coverage-daily`, trainJob: `${OLD}-nightly-train` };

// protects: a fresh install making its cloud resources under the first product's names
test("#609 a fresh install's cloud names are rt-* only, and its wizard plan makes no other", () => {
  const { root, home } = standIn();
  const s = settingsOf(root);
  assert.deepEqual(cloudNames(s), { runnerRepository: 'rt-tools', probeJob: 'rt-probe', coverageJob: 'rt-coverage-daily', trainJob: 'rt-nightly-train' });
  const plan = itemsOf(namesOf('example-project', 'example_dataset', 'europe-central2', String(s.get('runnerRepository'))), { home, system: systemRoot() }).flatMap((i) => i.commands.map((c) => c.argv.join(' ')));
  assert.ok(plan.some((c) => c.startsWith('gcloud artifacts repositories create rt-tools ')), 'the repository is made under its rt- name');
  assert.deepEqual(plan.filter((c) => new RegExp(`\\b${OLD}[-_]`, 'i').test(c)), []);
});

// protects: two deployments in one project scheduling over each other's jobs
test('#609 two fresh deployments in one project share the repository, never a job; an explicit name wins, a first one is refused', () => {
  const { root } = standIn();
  const shop = cloudNames(settingsOf(root, { RT_DEPLOYMENT: 'shop' }));
  const blog = cloudNames(settingsOf(root, { RT_DEPLOYMENT: 'blog' }));
  assert.deepEqual(shop, { runnerRepository: 'rt-tools', probeJob: 'rt-shop-probe', coverageJob: 'rt-shop-coverage-daily', trainJob: 'rt-shop-nightly-train' });
  assert.equal(blog.runnerRepository, shop.runnerRepository);
  for (const j of JOBS) assert.notEqual(blog[j], shop[j], j);
  assert.equal(cloudJobOf(settingsOf(root, { RT_DEPLOYMENT: 'shop', RT_PROBE_JOB: 'shop-availability' }), 'probeJob'), 'shop-availability');
  for (const first of ['rt-probe', OLD_FIRST.probeJob]) {
    assert.throws(() => cloudJobOf(settingsOf(root, { RT_DEPLOYMENT: 'shop', RT_PROBE_JOB: first }), 'probeJob'), (e) => e instanceof ConfigError && e.variable === 'RT_PROBE_JOB' && e.message.includes("the first deployment's"));
  }
  assert.equal(cloudJobOf(settingsOf(root, { RT_PROBE_JOB: OLD_FIRST.probeJob }), 'probeJob'), OLD_FIRST.probeJob, "the first deployment may keep its own");
});

// protects: an existing deployment's update making its tools look for resources its project does not hold
// protects: [2084-edfea3] the first product's cloud names read through OLD_CLOUD_NAMES, never a literal
test('#609 the update keeps a deployment its cloud names from before 0.7.18, named or not, and leaves an explicit one', () => {
  const first = standIn();
  const r = migrateSettings({ root: first.root, from: '0.7.17', to: '0.7.18', env: { HOME: first.home } });
  assert.deepEqual(r.files, [PRODUCT_FILE]);
  assert.deepEqual(cloudNames(settingsOf(first.root)), OLD_FIRST);
  assert.equal(migrateSettings({ root: first.root, from: '0.7.17', to: '0.7.18', env: { HOME: first.home } }).files.length, 0, 'again: nothing to change');

  const env = { RT_DEPLOYMENT: 'rational-delivery' };
  const named = standIn({ product: 'RT_APP_DIR=.\nRT_COVERAGE_JOB=delivery-nightly\n' });
  migrateSettings({ root: named.root, from: '0.7.17', to: '0.7.18', env: { HOME: named.home, ...env } });
  assert.deepEqual(cloudNames(settingsOf(named.root, env)), { runnerRepository: OLD_TOOLS, probeJob: 'rational-delivery-probe', coverageJob: 'delivery-nightly', trainJob: 'rational-delivery-nightly-train' });

  const bare = standIn({ product: null });
  assert.deepEqual(migrateSettings({ root: bare.root, from: '0.7.17', to: '0.7.18', env: { HOME: bare.home } }).files, [PRODUCT_FILE], 'a product with no file gets one');
  assert.deepEqual(cloudNames(settingsOf(bare.root)), OLD_FIRST);
  assert.equal(migrateSettings({ root: standIn().root, from: '0.7.18', to: '0.7.19', env: { HOME: first.home } }).files.length, 0, 'an install made on 0.7.18 keeps the new names');
});

// protects: a deployment with no Google Cloud project getting the first product's cloud names written into its product file
test('#662 a local deployment, RT_GCP_PROJECT=none in its file or its environment, gets no cloud name; a cloud one crossing 0.7.18 still does', () => {
  const LOCAL = ['RT_REPO_OWNER=example-owner', 'RT_REPO_NAME=example-repo', 'RT_GCP_PROJECT=none'];
  for (const to of ['0.7.18', '0.7.19']) {
    const local = standIn({ env: LOCAL });
    const cloudLine = /^RT_(?:RUNNER_REPOSITORY|PROBE_JOB|COVERAGE_JOB|NIGHTLY_TRAIN_JOB)=/m;
    migrateSettings({ root: local.root, from: '0.7.17', to, env: { HOME: local.home } });
    assert.doesNotMatch(fs.readFileSync(path.join(local.root, PRODUCT_FILE), 'utf8'), cloudLine, to);
    assert.deepEqual(cloudNames(settingsOf(local.root)), { runnerRepository: 'rt-tools', probeJob: 'rt-probe', coverageJob: 'rt-coverage-daily', trainJob: 'rt-nightly-train' }, to);
    const named = standIn();
    migrateSettings({ root: named.root, from: '0.7.17', to, env: { HOME: named.home, RT_GCP_PROJECT: 'none' } });
    assert.doesNotMatch(fs.readFileSync(path.join(named.root, PRODUCT_FILE), 'utf8'), cloudLine, `${to}: the environment wins`);
    const cloud = standIn();
    migrateSettings({ root: cloud.root, from: '0.7.17', to, env: { HOME: cloud.home } });
    assert.deepEqual(cloudNames(settingsOf(cloud.root)), OLD_FIRST, to);
  }
});

// protects: a product with no tests getting nightly job names written that no job will ever carry (#872)
test("#872 the update writes no nightly job's name for a product with no tests; its probe's, an explicit one and a tested product's stay", () => {
  const nightly = /^RT_(?:COVERAGE_JOB|NIGHTLY_TRAIN_JOB)=/m;
  const env = { RT_DEPLOYMENT: 'rational-delivery' };
  const bare = standIn({ product: 'RT_APP_DIR=.\nRT_TEST_COMMAND=none\n' });
  migrateSettings({ root: bare.root, from: '0.7.17', to: '0.7.18', env: { HOME: bare.home, ...env } });
  const text = fs.readFileSync(path.join(bare.root, PRODUCT_FILE), 'utf8');
  assert.doesNotMatch(text, nightly);
  assert.match(text, /^RT_PROBE_JOB=rational-delivery-probe$/m);
  assert.match(text, new RegExp(`^RT_RUNNER_REPOSITORY=${OLD_TOOLS}$`, 'm'));

  const fromEnv = standIn();
  migrateSettings({ root: fromEnv.root, from: '0.7.17', to: '0.7.18', env: { HOME: fromEnv.home, ...env, RT_TEST_COMMAND: 'none' } });
  assert.doesNotMatch(fs.readFileSync(path.join(fromEnv.root, PRODUCT_FILE), 'utf8'), nightly, 'the environment counts');

  const explicit = standIn({ product: 'RT_APP_DIR=.\nRT_TEST_COMMAND=none\nRT_COVERAGE_JOB=delivery-nightly\n' });
  migrateSettings({ root: explicit.root, from: '0.7.17', to: '0.7.18', env: { HOME: explicit.home, ...env } });
  assert.match(fs.readFileSync(path.join(explicit.root, PRODUCT_FILE), 'utf8'), /^RT_COVERAGE_JOB=delivery-nightly$/m);

  for (const [product, why] of [['RT_APP_DIR=.\nRT_TEST_COMMAND=none\nRT_SYSTEM_LANES=run\n', "the system's own lanes run"], ['RT_APP_DIR=.\nRT_TEST_COMMAND=test\n', 'the product has a suite'], ['RT_APP_DIR=.\nRT_TEST_COMMAND=none\n', "the first deployment's unset lanes"]]) {
    const kept = standIn({ product });
    migrateSettings({ root: kept.root, from: '0.7.17', to: '0.7.18', env: { HOME: kept.home, ...(why.startsWith('the first') ? {} : env) } });
    assert.match(fs.readFileSync(path.join(kept.root, PRODUCT_FILE), 'utf8'), /^RT_COVERAGE_JOB=.*\nRT_NIGHTLY_TRAIN_JOB=/m, why);
  }
});

// protects: #727 an empty last RT_GCP_PROJECT= unsets the file's none, as the loader reads it, so the cloud names are still kept
test('#727 RT_GCP_PROJECT=none then RT_GCP_PROJECT= in one file is a cloud deployment: the update keeps its cloud names', () => {
  const cloudLine = /^RT_(?:RUNNER_REPOSITORY|PROBE_JOB|COVERAGE_JOB|NIGHTLY_TRAIN_JOB)=/m;
  for (const [last, kept] of [['RT_GCP_PROJECT=', true], ['RT_GCP_PROJECT=none', false]]) {
    const s = standIn({ env: ['RT_REPO_OWNER=example-owner', 'RT_REPO_NAME=example-repo', last === 'RT_GCP_PROJECT=' ? 'RT_GCP_PROJECT=none' : 'RT_GCP_PROJECT=', last] });
    migrateSettings({ root: s.root, from: '0.7.17', to: '0.7.19', env: { HOME: s.home } });
    (kept ? assert.match : assert.doesNotMatch)(fs.readFileSync(path.join(s.root, PRODUCT_FILE), 'utf8'), cloudLine, last);
  }
});

// protects: a fresh deployment `shop` writing over the jobs an updated `rt-shop` kept under the same names (#644)
test("#644 a fresh deployment's default name never takes a job another deployment kept or made", () => {
  const old = standIn();
  const env = { RT_DEPLOYMENT: 'rt-shop' };
  migrateSettings({ root: old.root, from: '0.7.17', to: '0.7.18', env: { HOME: old.home, ...env } });
  const kept = cloudNames(settingsOf(old.root, env));
  const fresh = settingsOf(standIn().root, { RT_DEPLOYMENT: 'shop' });
  for (const j of JOBS) assert.equal(cloudJobOf(fresh, j), kept[j], `${j}: the same name, so the guard is needed`);
  const before = 'Daily coverage build of main (#487): rational-trains/ci/coverage-daily-build.json';
  for (const j of JOBS) {
    assert.equal(takeJob(settingsOf(old.root, env), j, before), kept[j], 'the update kept it: its own');
    for (const held of [before, `${before} ${jobMark('rt-shop')}`]) {
      assert.throws(() => takeJob(fresh, j, held), (e) => e instanceof ConfigError && e.variable === fresh.entry(j).variable && e.message.startsWith(`${kept[j]} is already in the project`));
    }
    assert.equal(takeJob(fresh, j, `${before} ${jobMark('shop')}`), kept[j], 'its own, made by an earlier run');
  }
  assert.equal(takeJob(settingsOf(standIn().root), 'probeJob', `x ${jobMark(null)}`), 'rt-probe');
  assert.throws(() => takeJob(settingsOf(standIn().root), 'probeJob', `x ${jobMark('rt')}`), /the deployment rt's/);
});

// protects: the deployment check reading a repository other than the one the deployment builds into
test("#609 a stand-in updated from 0.7.17 reads its old tools repository in the deployment check, a fresh one its rt-tools", async () => {
  /** @param {{ root: string, home: string }} d @param {string} held */
  const check = async (d, held) => {
    const asked = [];
    const io = {
      env: { HOME: d.home },
      root: d.root,
      home: d.home,
      codeRoot: d.root,
      probes: NO_PROBES,
      logins: {},
      gh: () => {
        throw new Error('no gh here');
      },
      /** @param {string} file @param {string[]} args */
      run: (file, args) => {
        if (file !== 'gcloud' || args.slice(0, 3).join(' ') !== 'artifacts repositories describe') return null;
        asked.push(args[3]);
        return args[3] === held ? `projects/example-project/locations/${args[args.indexOf('--location') + 1]}/repositories/${held}\n` : null;
      },
      query: async () => {
        throw new Error('no journal here');
      },
      secret: () => {
        throw new Error('no secret here');
      },
    };
    const line = (await checkDeployment(/** @type {any} */ (io))).lines.find((l) => l.includes(REPOSITORY_ITEM)) ?? '';
    return { line, asked };
  };
  const old = standIn();
  migrateSettings({ root: old.root, from: '0.7.17', to: '0.7.18', env: { HOME: old.home } });
  const kept = await check(old, OLD_TOOLS);
  assert.ok(kept.line.startsWith(`  ${MARK.ok} `), kept.line);
  assert.deepEqual(kept.asked, [OLD_TOOLS]);
  assert.ok((await check(standIn(), 'rt-tools')).line.startsWith(`  ${MARK.ok} `));
  assert.ok((await check(standIn(), OLD_TOOLS)).line.startsWith(`  ${MARK.bad} `), 'a fresh install never reads the old repository as its own');
});

// protects: a cloud name written as a literal where the settings cannot change it
test('#609 no cloud name is a literal outside the settings and their defaults', () => {
  const NAME = new RegExp(`\\b(?:${OLD}|rt)-(?:tools|probe|coverage-daily|nightly-train)\\b`);
  const allowed = new Set(['settings.defaults.conf', 'lib/settings.mjs', 'lib/boundary.mjs']);
  const code = /\.(?:mjs|js|sh|ya?ml)$|-build\.json$|Dockerfile$/;
  /** @param {string} dir @returns {string[]} */
  const walk = (dir) =>
    fs.readdirSync(path.join(systemRoot(), dir), { withFileTypes: true }).flatMap((e) => {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) return ['node_modules', 'test', 'fixtures', 'docs', '.git', 'changelog.d', 'report'].includes(e.name) ? [] : walk(rel);
      return code.test(e.name) && !allowed.has(rel) ? [rel] : [];
    });
  assert.deepEqual(walk('').filter((f) => NAME.test(fs.readFileSync(path.join(systemRoot(), f), 'utf8'))), []);
});
