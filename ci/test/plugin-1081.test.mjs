import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { filesUnder, skillOf, SKILLS_SOURCE } from '../../lib/skills.mjs';
import { linksOf } from '../../lib/instructions.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { realTool } from './fixtures/stubs.mjs';

const root = productRoot();
const PLUGIN = 'rational-trains';
const DIR = systemPrefix().slice(0, -1) || '.';
const MANIFEST = `${systemPrefix()}.claude-plugin/plugin.json`;
const MARKETPLACE = 'rational-delivery';
const CATALOG = `${systemPrefix()}.claude-plugin/marketplace.json`;
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const skills = () => [...new Set(filesUnder(root, SKILLS_SOURCE).map(skillOf))].filter(Boolean).sort();
const FIELDS = ['name', 'version', 'description', 'author', 'license', 'keywords'];
const FIXTURES = path.join(import.meta.dirname, 'fixtures');
/** null only where `tool` is not installed; a run that times out or fails to start throws. @param {string} tool @param {string[]} args @param {{ cwd?: string, timeout?: number }} [opts] */
const spawnTool = (tool, args, { cwd = root, timeout = 60_000 } = {}) => {
  const run = spawnSync(tool, args, { cwd, encoding: 'utf8', timeout });
  const error = /** @type {NodeJS.ErrnoException | undefined} */ (run.error);
  if (!error) return run;
  if (error.code === 'ENOENT') return null;
  throw new Error(`${tool} ${args.join(' ')}: ${error.code === 'ETIMEDOUT' ? `timed out after ${timeout} ms` : error.message}`);
};
/** @param {string[]} args @param {string} [cwd] */
const cli = (args, cwd = root) => (realTool('claude') ? spawnTool('claude', args, { cwd }) : null);
/** What keeps `catalog` from listing `manifest`'s plugin at its root. @param {any} catalog @param {any} manifest */
const catalogProblems = (catalog, manifest) => {
  const [entry] = catalog.plugins ?? [];
  return [
    !catalog.owner?.name && 'no owner.name',
    catalog.plugins?.length !== 1 && `${catalog.plugins?.length ?? 0} entries, not one`,
    entry?.name !== manifest.name && `the entry names ${entry?.name}, the manifest ${manifest.name}`,
    entry?.source !== './' && `the entry's source is ${entry?.source}, not ./`,
    entry?.description !== manifest.description && "the entry's description is not the manifest's",
  ].filter(Boolean);
};

test('#1445 rational-trains/ is a plugin root: its manifest, and `claude plugin validate --strict`', () => {
  assert.ok(fs.existsSync(path.join(root, MANIFEST)), `${MANIFEST} exists`);
  const manifest = JSON.parse(read(MANIFEST));
  assert.deepEqual(Object.keys(manifest).filter((k) => !FIELDS.includes(k)), [], 'no field outside the L1 set');
  assert.equal(manifest.name, PLUGIN);
  assert.match(manifest.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.equal(manifest.version, rtVersion(), `${MANIFEST}'s version is derived from rational-trains/VERSION (#1746)`);
  assert.ok(manifest.description.length > 20, 'says what it is');
  assert.ok(manifest.author?.name, 'author.name, which Claude Code requires of an author');
  assert.ok(!fs.existsSync(path.join(systemRoot(), 'CLAUDE.md')), 'a CLAUDE.md at a plugin root is never loaded');
  assert.ok(skills().length >= 6, 'the skills sit under the default skills/');
  const run = cli(['plugin', 'validate', '--strict', MANIFEST]);
  if (run) assert.equal(run.status, 0, `claude plugin validate --strict ${MANIFEST}:\n${run.stdout}${run.stderr}`);
});

// protects: the marketplace (L2, #762) lists this plugin at its root under the name products' enabledPlugins carry.
test('#762 the system\'s root is a marketplace: one entry, the manifest\'s plugin at ./', () => {
  assert.ok(fs.existsSync(path.join(root, CATALOG)), `${CATALOG} exists`);
  const catalog = JSON.parse(read(CATALOG));
  const manifest = JSON.parse(read(MANIFEST));
  assert.equal(catalog.name, MARKETPLACE, 'never renamed once published: products key enabledPlugins by it');
  assert.deepEqual(catalogProblems(catalog, manifest), []);
  const run = cli(['plugin', 'validate', '--strict', DIR]);
  if (run) assert.equal(run.status, 0, `claude plugin validate --strict ${DIR}:\n${run.stdout}${run.stderr}`);
});

// protects: a validate that hangs fails with its command and time, never reads as "claude not installed" (#129)
test('#765 a tool run that times out fails with its command and time; a tool not installed is null', () => {
  assert.throws(() => spawnTool(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)'], { timeout: 200 }), /-e setTimeout.* timed out after 200 ms/);
  assert.equal(spawnTool('rt-765-no-such-tool', ['--version']), null);
});

// protects: the manifest and catalog checks are shown red on a broken plugin, not only green on ours (#42)
test('#765 a broken manifest fails validate --strict; a catalog entry naming another plugin fails the catalog check', () => {
  const broken = path.join(FIXTURES, 'plugin-broken-manifest', '.claude-plugin', 'plugin.json');
  const run = cli(['plugin', 'validate', '--strict', broken]);
  if (run) {
    assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
    assert.match(run.stdout, /name: Plugin name cannot contain spaces/);
    assert.match(run.stdout, /version: Invalid input: expected string, received number/);
  }
  const other = path.join(FIXTURES, 'plugin-other-name', '.claude-plugin');
  const problems = catalogProblems(JSON.parse(fs.readFileSync(path.join(other, 'marketplace.json'), 'utf8')), JSON.parse(fs.readFileSync(path.join(other, 'plugin.json'), 'utf8')));
  assert.deepEqual(problems, ['the entry names another-name, the manifest fixture-plugin']);
});

test('#1445 the plugin loads its skills from a scratch folder, and the files they name travel with it', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-1081-'));
  try {
    for (const dir of ['.claude-plugin', 'skills', 'instructions']) {
      fs.cpSync(path.join(systemRoot(), dir), path.join(scratch, PLUGIN, dir), { recursive: true });
    }
    for (const skill of skills()) {
      const from = `${PLUGIN}/skills/${skill}`;
      for (const link of linksOf(read(`${SKILLS_SOURCE}${skill}/SKILL.md`))) {
        const file = link.split('#')[0];
        if (/^\/(docs|\.github)\//.test(file)) continue;
        const target = file.startsWith('/') ? path.join(scratch, PLUGIN, file) : path.resolve(scratch, from, file);
        assert.ok(target.startsWith(path.join(scratch, PLUGIN) + path.sep), `${skill}: ${link} stays inside the plugin`);
        assert.ok(fs.existsSync(target), `${skill}: ${link} travels with the plugin`);
      }
    }
    const run = cli(['--plugin-dir', PLUGIN, 'plugin', 'details', `${PLUGIN}@inline`], scratch);
    if (run) {
      assert.equal(run.status, 0, run.stderr);
      const listed = run.stdout.match(/Skills \((\d+)\)\s+(.*)/);
      assert.ok(listed, run.stdout);
      assert.deepEqual(listed[2].split(',').map((s) => s.trim()).sort(), skills());
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('#1445 every skill says what it needs, and the README carries the exact install', () => {
  for (const skill of skills()) {
    const needs = read(`${SKILLS_SOURCE}${skill}/SKILL.md`).split('\n').find((l) => l.startsWith('**Needs:** '));
    assert.ok(needs, `${skill} has a **Needs:** line`);
    assert.match(needs, /say which in one sentence and stop/, `${skill}: one sentence, never a stack trace`);
    if (needs.includes('rational-trains.env')) {
      assert.match(needs, /primary checkout/, `${skill}: rational-trains.env may come from the primary checkout (#1508)`);
    }
  }
  const readme = read(`${systemPrefix()}README.md`);
  assert.ok(readme.includes(`/${PLUGIN}:rt-setup`), 'the step after the plugin install is its namespaced rt-setup');
  assert.ok(readme.includes(`git archive --format=zip --prefix=${PLUGIN}/ -o ${PLUGIN}.zip HEAD`), 'the sender makes the zip');
  assert.ok(readme.includes(`unzip ${PLUGIN}.zip`), 'the receiver unpacks it at a repository root');
  assert.ok(readme.includes(`claude --plugin-dir ${PLUGIN}`), 'and loads it for the session');
  assert.ok(readme.includes('/plugin marketplace add omicron-soft/rational-trains'), 'the marketplace is added by its repository');
  assert.ok(readme.includes(`/plugin install ${PLUGIN}@${MARKETPLACE}`), 'and the plugin installed from it by name');
  assert.ok(!readme.includes('There is no marketplace yet'), 'L2 is in');
});

const ABSENT =
  "When the root holds no `rational-trains/` and is not the system's own repository, Rational Trains is not installed here: say so in one sentence, name `/rational-trains:rt-setup` as what installs it, and stop.";

// protects: with the plugin alone in a repository, a skill stops on one sentence that names the plugin's installer, never a stack trace
test('#764 every skill but rt-setup says in one sentence that the system is not installed here, naming /rational-trains:rt-setup', () => {
  const others = skills().filter((skill) => skill !== 'rt-setup');
  assert.ok(others.length >= 6, others.join(', '));
  for (const skill of others) {
    const needs = read(`${SKILLS_SOURCE}${skill}/SKILL.md`).split('\n').find((l) => l.startsWith('**Needs:** ')) ?? '';
    assert.ok(needs.includes(ABSENT), `${skill}: its **Needs:** line carries the absent-system sentence:\n${ABSENT}`);
  }
  const setup = read(`${SKILLS_SOURCE}rt-setup/SKILL.md`);
  assert.ok(!setup.includes(ABSENT), 'rt-setup installs the system where the others stop');
  assert.match(setup, /two folders above this skill's base directory/, "rt-setup finds the plugin's bootstrap from where Claude Code loaded it");
  assert.ok(setup.includes("node <the plugin's root>/train/setup/bootstrap.mjs --root <the product's root> --dry-run"), 'its dry run first');
});

// protects: the Factory Center's command is a skill of the plugin, so the manifest takes no commands field for it (#1261)
test('#1261 #1424 /rational-trains:factory is the factory skill: it gives the session\'s own project on the hub, starting the hub when none answers', () => {
  assert.ok(skills().includes('factory'), 'skills/factory/ is the command');
  assert.deepEqual(Object.keys(JSON.parse(read(MANIFEST))).filter((k) => !FIELDS.includes(k)), [], 'no commands field: the plugin lists its skills');
  const skill = read(`${SKILLS_SOURCE}factory/SKILL.md`);
  for (const said of ['lib/files.mjs --deployment', 'http://127.0.0.1:8787/deployments.json', 'http://127.0.0.1:8787/d/<this deployment>/', '<hub> --product .', 'train/ops/hub.mjs', 'Factory Center hub on http://127.0.0.1:<port>/', 'a hub already serves', 'nothing was stopped', 'Never stop that server yourself', '--port 0']) assert.ok(skill.includes(said), said);
  assert.ok(!skill.includes('train/ops/server.mjs --product'), 'the hub, never a server of its own');
  assert.ok(fs.existsSync(path.join(systemRoot(), 'train', 'ops', 'hub.mjs')), 'the hub it starts');
});
