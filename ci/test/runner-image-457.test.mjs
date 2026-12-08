// Imported first: the made-up names, before the code it tests.
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DOCKERFILE, managerOf, NO_INSTALL, renderSystem, runnerTag } from '../runner-tag.mjs';
import { ConfigError, PRODUCT_FILE } from '../../lib/settings.mjs';
import { declarationProblems } from '../../lib/seams/validate.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const SCRIPT = path.join(systemRoot(), 'ci/runner-tag.mjs');
const committed = fs.readFileSync(path.join(productRoot(), DOCKERFILE), 'utf8');
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const tagOf = (dir, env = {}) => runnerTag({ root: dir, env });
const track = (dir, ...rels) => execFileSync('git', ['-C', dir, 'add', '-f', '--', ...rels]);
const cli = (dir, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmp('rt-457-home-'), ...NAMES_ENV } });
const refused = (pattern) => (/** @type {Error} */ e) => e instanceof ConfigError && pattern.test(e.message);

const PYTHON_IMAGE = 'FROM python:3.12-slim\nCOPY --from=node:24-bookworm-slim /usr/local/ /usr/local/\nRUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/* && pip install --no-cache-dir uv==0.9.0\n';
const PROFILE = Object.freeze({ RT_INSTALL_COMMAND: 'uv sync --frozen', RT_INSTALL_INPUTS: 'pyproject.toml uv.lock', RT_RUNNER_DOCKERFILE: 'ci/runner.Dockerfile' });

/** A Python service with no lockfile of npm's or pnpm's: its pyproject, its uv.lock, its own image. */
function pythonProduct() {
  const dir = tmp('rt-457-python-');
  write(dir, 'pyproject.toml', '[project]\nname = "service"\nversion = "0.1.0"\ndependencies = ["fastapi>=0.115"]\n');
  write(dir, 'uv.lock', 'version = 1\n\n[[package]]\nname = "fastapi"\nversion = "0.115.0"\n');
  write(dir, 'ci/runner.Dockerfile', PYTHON_IMAGE);
  write(dir, 'src/service/app.py', 'print("ok")\n');
  write(dir, 'package.json', JSON.stringify({ name: 'service', private: true, scripts: { test: 'uv run pytest' } }));
  write(dir, DOCKERFILE, committed);
  execFileSync('git', ['-C', dir, 'init', '-q']);
  track(dir, '.');
  return dir;
}

// protects: an image that keeps a stale install when its inputs or its command change, or rebuilds when nothing it installs did
test("#457 a Python product's image: its Dockerfile, the factory's checks and its install, the tag from its declared inputs", () => {
  const dir = pythonProduct();
  const r = tagOf(dir, PROFILE);
  assert.deepEqual([r.manager, r.staged, r.hashed], ['npm', ['pyproject.toml', 'uv.lock'], ['pyproject.toml', 'uv.lock']]);
  const lines = r.dockerfile.trimEnd().split('\n');
  assert.equal(lines[0], 'FROM python:3.12-slim');
  assert.deepEqual(lines.slice(-3), ['WORKDIR /app', 'COPY manifests/ ./', 'RUN uv sync --frozen']);
  assert.match(r.dockerfile, /^RUN node -e .*the runner needs Node \d+ or later.* && git --version && bash --version > \/dev\/null$/m);
  assert.doesNotMatch(r.dockerfile, /pnpm|@ratio|semgrep/, "nothing of the system's image or of the first product's");
  assert.equal(managerOf(dir, PROFILE.RT_INSTALL_COMMAND), 'npm', 'no lockfile asked for');

  write(dir, 'src/service/app.py', 'print("changed")\n');
  write(dir, 'package.json', JSON.stringify({ name: 'service', private: true, scripts: { test: 'uv run pytest -q' }, dependencies: { left: '1.0.0' } }));
  assert.equal(tagOf(dir, PROFILE).tag, r.tag, 'the source and package.json are no input');
  assert.equal(tagOf(dir, { ...PROFILE, RT_INSTALL_INPUTS: 'uv.lock pyproject.toml uv.lock' }).tag, r.tag, 'the inputs are a set');

  const tags = new Set([r.tag, tagOf(dir, { ...PROFILE, RT_INSTALL_COMMAND: 'uv sync' }).tag]);
  write(dir, 'uv.lock', 'version = 1\n\n[[package]]\nname = "fastapi"\nversion = "0.115.1"\n');
  tags.add(tagOf(dir, PROFILE).tag);
  write(dir, 'ci/runner.Dockerfile', PYTHON_IMAGE.replace('3.12', '3.13'));
  tags.add(tagOf(dir, PROFILE).tag);
  write(dir, 'requirements-dev.txt', 'pytest==8.3.0\n');
  track(dir, 'requirements-dev.txt');
  tags.add(tagOf(dir, { ...PROFILE, RT_INSTALL_INPUTS: 'pyproject.toml uv.lock requirements-dev.txt' }).tag);
  assert.equal(tags.size, 5, 'the command, an input, the environment and the inputs named each make a new image');

  const bare = tagOf(dir, { RT_INSTALL_COMMAND: 'none', RT_RUNNER_DOCKERFILE: PROFILE.RT_RUNNER_DOCKERFILE });
  assert.deepEqual([bare.staged, bare.dockerfile.trimEnd().split('\n').slice(-3)], [[], ['WORKDIR /app', 'COPY manifests/ ./', NO_INSTALL]]);
});

// protects: a declared profile on the system's image inheriting the first product's selectors
test("#457 on the system's image: its install slot filled, pnpm at the product's pin where the command runs it, RT_INSTALL_FILTERS a pnpm install's", () => {
  const dir = pythonProduct();
  const uv = tagOf(dir, { RT_INSTALL_COMMAND: PROFILE.RT_INSTALL_COMMAND, RT_INSTALL_INPUTS: PROFILE.RT_INSTALL_INPUTS });
  assert.equal(uv.dockerfile, renderSystem(committed, null, 'RUN uv sync --frozen'), 'no package manager for a command that runs none');
  write(dir, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  write(dir, 'package.json', JSON.stringify({ name: 'service', private: true, packageManager: 'pnpm@10.33.0' }));
  track(dir, 'pnpm-lock.yaml', 'package.json');
  const base = { RT_INSTALL_COMMAND: 'pnpm install --frozen-lockfile && pnpm store prune', RT_INSTALL_INPUTS: 'pnpm-lock.yaml package.json' };
  const r = tagOf(dir, base);
  assert.equal(r.dockerfile, renderSystem(committed, '# The version the root package.json pins (packageManager).\nRUN npm install -g pnpm@10.33.0 && npm cache clean --force', `RUN ${base.RT_INSTALL_COMMAND}`));
  assert.equal(tagOf(dir, { ...base, RT_INSTALL_FILTERS: 'none' }).tag, r.tag, 'none is no selector, as unset');
  const filtered = tagOf(dir, { ...base, RT_INSTALL_FILTERS: '@acme/api... !@acme/old' });
  assert.match(filtered.dockerfile, /^RUN pnpm install --filter "@acme\/api\.\.\." --filter "!@acme\/old" --frozen-lockfile && pnpm store prune$/m);
  assert.notEqual(filtered.tag, r.tag);
  assert.throws(() => tagOf(dir, { ...PROFILE, RT_INSTALL_FILTERS: '@acme/api...' }), refused(/RT_INSTALL_COMMAND \("uv sync --frozen"\) is not a pnpm install/));
});

test('#457 what the profile refuses, each in one sentence naming its key', () => {
  const dir = pythonProduct();
  const outside = path.join(tmp('rt-457-outside-'), 'secret.txt');
  fs.writeFileSync(outside, 'not the repository\'s\n');
  fs.symlinkSync(outside, path.join(dir, 'linked.txt'));
  fs.symlinkSync(path.dirname(outside), path.join(dir, 'vendor'));
  for (const [env, said] of /** @type {[Record<string, string>, RegExp][]} */ ([
    [{ ...PROFILE, RT_INSTALL_INPUTS: 'pyproject.toml linked.txt' }, /RT_INSTALL_INPUTS names linked\.txt, which is not a file of the repository/],
    [{ ...PROFILE, RT_INSTALL_INPUTS: 'vendor/secret.txt' }, /RT_INSTALL_INPUTS names vendor\/secret\.txt, which is not a file of the repository/],
    [{ RT_INSTALL_COMMAND: 'uv sync' }, /RT_INSTALL_COMMAND is "uv sync", and RT_INSTALL_INPUTS is unset: name the files it reads/],
    [{ ...PROFILE, RT_INSTALL_INPUTS: 'pyproject.toml requirements.txt' }, /RT_INSTALL_INPUTS names requirements\.txt, which is not a file/],
    [{ ...PROFILE, RT_INSTALL_INPUTS: 'src' }, /RT_INSTALL_INPUTS names src, which is not a file/],
    [{ ...PROFILE, RT_RUNNER_DOCKERFILE: 'ci/gone.Dockerfile' }, /RT_RUNNER_DOCKERFILE is ci\/gone\.Dockerfile, which is not a file/],
    [{ RT_RUNNER_DOCKERFILE: PROFILE.RT_RUNNER_DOCKERFILE }, /RT_INSTALL_COMMAND is unset: an image of the product's own installs by its command, or none/],
    [{ RT_INSTALL_INPUTS: 'uv.lock' }, /RT_INSTALL_COMMAND is unset: the inputs are an install command's/],
    [{ RT_INSTALL_COMMAND: 'none', RT_INSTALL_INPUTS: 'uv.lock' }, /RT_INSTALL_COMMAND is none: the inputs are an install command's/],
    [{ ...PROFILE, RT_INSTALL_COMMAND: 'none', RT_INSTALL_FILTERS: 'x...' }, /RT_INSTALL_COMMAND is none: the runner installs nothing, so the key is none or left out/],
  ])) assert.throws(() => tagOf(dir, env), refused(said), JSON.stringify(env));
});

test('#457 the CLI stages the inputs and writes the Dockerfile its tag hashed; --manager reads npm with no lockfile', () => {
  const dir = pythonProduct();
  write(dir, PRODUCT_FILE, Object.entries(PROFILE).map(([k, v]) => `${k}=${v}\n`).join(''));
  const out = tmp('rt-457-stage-');
  const run = cli(dir, '--stage', path.join(out, 'manifests'), '--dockerfile', path.join(out, 'Dockerfile'));
  assert.equal(run.status, 0, run.stderr);
  const r = tagOf(dir);
  assert.equal(run.stdout.trim(), r.tag);
  assert.deepEqual(fs.readdirSync(path.join(out, 'manifests')).sort(), ['pyproject.toml', 'uv.lock']);
  assert.equal(fs.readFileSync(path.join(out, 'Dockerfile'), 'utf8'), r.dockerfile);
  assert.deepEqual([cli(dir, '--manager').stdout, cli(dir, '--manager').status], ['npm\n', 0]);

  write(dir, PRODUCT_FILE, `RT_INSTALL_COMMAND=none\nRT_RUNNER_DOCKERFILE=${PROFILE.RT_RUNNER_DOCKERFILE}\n`);
  const empty = tmp('rt-457-empty-');
  assert.equal(cli(dir, '--stage', path.join(empty, 'manifests')).status, 0);
  assert.deepEqual(fs.readdirSync(path.join(empty, 'manifests')), [], 'the folder COPY reads is there, empty');
});

// protects: a product's runs stopped, or its image changed, by a base image without a digest
test("#1502 a product's unpinned FROM is warned about on stderr; the tag and the Dockerfile stay as they were", () => {
  const dir = pythonProduct();
  write(dir, PRODUCT_FILE, Object.entries(PROFILE).map(([k, v]) => `${k}=${v}\n`).join(''));
  const out = tmp('rt-1502-stage-');
  const run = cli(dir, '--dockerfile', path.join(out, 'Dockerfile'));
  const r = tagOf(dir);
  assert.deepEqual([run.status, run.stdout.trim()], [0, r.tag]);
  assert.equal(fs.readFileSync(path.join(out, 'Dockerfile'), 'utf8'), r.dockerfile);
  assert.ok(r.dockerfile.startsWith(PYTHON_IMAGE.trimEnd()));
  assert.deepEqual(run.stderr.trimEnd().split('\n'), [
    `runner-tag: warning: ci/runner.Dockerfile:1: FROM python:3.12-slim has no digest; pin its multi-platform index (node ${systemPrefix()}ci/image-pins.mjs --resolve python:3.12-slim)`,
    `runner-tag: warning: ci/runner.Dockerfile:2: COPY --from=node:24-bookworm-slim has no digest; pin its multi-platform index (node ${systemPrefix()}ci/image-pins.mjs --resolve node:24-bookworm-slim)`,
  ]);

  write(dir, 'ci/runner.Dockerfile', PYTHON_IMAGE.replace('3.12-slim', `3.12-slim@sha256:${'a'.repeat(64)}`).replace('bookworm-slim', `bookworm-slim@sha256:${'b'.repeat(64)}`));
  track(dir, 'ci/runner.Dockerfile');
  const pinned = cli(dir);
  assert.deepEqual([pinned.status, pinned.stderr, pinned.stdout.trim()], [0, '', tagOf(dir).tag]);
});

// protects: a registry token in an ignored .npmrc, or any secret in a named input, uploaded to the build and kept in the image
test('#1315 an input git does not track, named as a credential, or holding a secret stops the tag, and the CLI stages nothing', () => {
  const dir = pythonProduct();
  const token = `${['_auth', 'Token'].join('')}=${'x'.repeat(24)}`;
  write(dir, '.gitignore', '.npmrc\n');
  write(dir, '.npmrc', `//registry.example/:${token}\n`);
  write(dir, 'deps.txt', `fastapi==0.115.0\n# ${token}\n`);
  track(dir, '.gitignore', 'deps.txt');
  for (const [rel, said] of [['.npmrc', /RT_INSTALL_INPUTS names \.npmrc, which git does not track/], ['deps.txt', /RT_INSTALL_INPUTS names deps\.txt, which holds a secret's shape/]]) {
    write(dir, PRODUCT_FILE, Object.entries({ ...PROFILE, RT_INSTALL_INPUTS: `pyproject.toml uv.lock ${rel}` }).map(([k, v]) => `${k}=${v}\n`).join(''));
    const out = tmp('rt-1315-stage-');
    const run = cli(dir, '--stage', path.join(out, 'manifests'), '--dockerfile', path.join(out, 'Dockerfile'));
    assert.deepEqual([run.status, run.stdout], [1, ''], run.stderr);
    assert.match(run.stderr, said);
    assert.deepEqual(fs.readdirSync(out), [], `${rel}: nothing staged`);
  }
  write(dir, '.npmrc', 'registry=https://registry.example/\n');
  track(dir, '.npmrc');
  assert.throws(() => tagOf(dir, { ...PROFILE, RT_INSTALL_INPUTS: 'uv.lock .npmrc' }), refused(/RT_INSTALL_INPUTS names \.npmrc, a credential's file by its name/));
  write(dir, '.env.example', 'API_URL=https://api.example/\n');
  track(dir, '.env.example');
  assert.deepEqual(tagOf(dir, { ...PROFILE, RT_INSTALL_INPUTS: 'uv.lock .env.example' }).staged, ['.env.example', 'uv.lock'], 'an example passes, as it does the upload');
});

test("#457 the settings as the runner seam's declaration: the table holds the image profile, with or without its filters", () => {
  const envelope = (spec) => ({ contract: 1, kind: 'declaration', seam: 'runner', adapter: { id: 'python-image', version: '1.0.0' }, invoke: { profile: 'command', argv: ['true'] }, enforcement: 'enforce', spec });
  const spec = { profile: 'image', dockerfile: PROFILE.RT_RUNNER_DOCKERFILE, install: PROFILE.RT_INSTALL_COMMAND, inputs: PROFILE.RT_INSTALL_INPUTS.split(' ') };
  assert.deepEqual(declarationProblems(envelope(spec)), []);
  assert.deepEqual(declarationProblems(envelope({ profile: 'image', install: 'pnpm install --frozen-lockfile', inputs: ['pnpm-lock.yaml'], filters: ['@acme/api...'] })), []);
  assert.deepEqual(declarationProblems(envelope({ profile: 'image', dockerfile: spec.dockerfile, install: 'none' })), []);
  assert.notDeepEqual(declarationProblems(envelope({ ...spec, inputs: [] })), [], 'an inputs list names one file at least');
});
