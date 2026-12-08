import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main, references, resolve, RUNTIME, shippedFiles, unpinned } from '../image-pins.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const ROOT = systemRoot();
const D = (c) => `sha256:${c.repeat(64)}`;
const made = [];
const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = () => {
    throw new Error('the network was reached');
  };
});
after(() => {
  globalThis.fetch = realFetch;
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

// protects: a shipped base or step image that drifts between two builds of the same inputs
test('#1502 every shipped Dockerfile and Cloud Build file names its images by tag and digest', async () => {
  const files = shippedFiles(ROOT);
  for (const f of ['ci/coverage-daily-build.json', 'ci/nightly-train-build.json', 'ci/test-runner.Dockerfile', 'cloud-reviewer/Dockerfile', 'quality/probe.Dockerfile', 'quality/telemetry/Dockerfile', 'ci/cloudbuild-runner.yaml', 'ci/cloudbuild-e2e.yaml', 'ci/cloudbuild-sweep.yaml', 'ci/cloudbuild-tests.yaml', 'cloud-reviewer/cloudbuild.yaml', 'quality/probe-build.yaml']) assert.ok(files.includes(f), f);
  assert.equal(files.filter((f) => f.startsWith('ci/test/fixtures/')).length, 0);
  const said = [];
  assert.equal(await main([], { err: (s) => said.push(s) }), 0, said.join('\n'));

  const upload = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1502-upload-'));
  made.push(upload);
  for (const rel of ['ci/test-runner.Dockerfile', 'ci/test/fixtures/x/Dockerfile', 'node_modules/y/Dockerfile', 'quality/probe-build.yaml', 'ci/readme.md']) {
    fs.mkdirSync(path.dirname(path.join(upload, rel)), { recursive: true });
    fs.writeFileSync(path.join(upload, rel), '');
  }
  assert.deepEqual(shippedFiles(upload).sort(), ['ci/test-runner.Dockerfile', 'quality/probe-build.yaml'], 'the cloud run uploads no repository');
});

// protects: a stage name, scratch or a variable taken for an image, or a digest without its tag passing
test('#1502 references: stages, COPY --from, scratch and variables read right', () => {
  const text = ['FROM node:24@' + D('a') + ' AS build', 'FROM build', 'COPY --from=build /a /a', 'COPY --chown=1:1 --from=alpine:3 /b /b', 'COPY --from=0 /c /c', 'FROM scratch', 'ARG BASE', 'FROM ${BASE}', 'FROM --platform=linux/amd64 busybox@' + D('b')].join('\n');
  const refs = references(text, 'dockerfile');
  assert.deepEqual(refs.map((r) => [r.line, r.image]), [[1, `node:24@${D('a')}`], [4, 'alpine:3'], [8, '${BASE}'], [9, `busybox@${D('b')}`]]);
  assert.deepEqual(unpinned(refs).map((r) => [r.line, r.why]), [[4, 'is not pinned by digest'], [8, 'cannot be read: a variable is pinned where its value is written'], [9, 'is not pinned by digest']]);

  const continued = ['FROM \\', '  python:3.12 AS base', '# a comment', 'COPY --chown=1:1 \\', '  --from=node:24 /usr/local/ /usr/local/', 'COPY --from=base /x /x', 'RUN echo FROM evil:1'].join('\n');
  assert.deepEqual(references(continued, 'dockerfile').map((r) => [r.line, r.keyword, r.image]), [[1, 'FROM', 'python:3.12'], [4, 'COPY --from=', 'node:24']]);
});

// protects: [1833-02c026] a comment or blank line inside a continued instruction ending it, so the image after it goes unread
test('#1833 a comment or blank line inside a continued instruction does not end it', () => {
  const text = ['FROM \\', '# the base', '  node:24 AS base', 'COPY \\', '', '  --from=alpine:3 /a /a'].join('\n');
  assert.deepEqual(references(text, 'dockerfile').map((r) => [r.line, r.keyword, r.image]), [[1, 'FROM', 'node:24'], [4, 'COPY --from=', 'alpine:3']]);
});

// protects: [1833-791daf] a system ignored or untracked inside a product's repository scanned as no files, so the check passes on nothing
test('#1833 shippedFiles walks the tree where git tracks no file of it', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1833-repo-'));
  made.push(repo);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  spawnSync('git', ['init', '-q'], { cwd: repo, env });
  fs.writeFileSync(path.join(repo, '.gitignore'), 'rational-trains/\n');
  const system = path.join(repo, 'rational-trains');
  fs.mkdirSync(path.join(system, 'ci'), { recursive: true });
  fs.writeFileSync(path.join(system, 'ci/test-runner.Dockerfile'), 'FROM node:24\n');
  assert.deepEqual(shippedFiles(system), ['ci/test-runner.Dockerfile']);
});

// protects: a runtime substitution exempting any step image, or the runner's left out of the deferred check
test("#1502 a Cloud Build file's step images, YAML or JSON: ${_RUNNER} alone is deferred to its launcher's check", async () => {
  const yaml = "steps:\n  - id: a\n    name: '${_RUNNER}'\n  - name: \"${_OTHER}\"\n  - name: gcr.io/x/y\navailableSecrets:\n  - name: not-a-step\nsubstitutions:\n  _RUNNER: r:missing\n";
  const refs = references(yaml, 'cloudbuild');
  assert.deepEqual(refs.map((r) => [r.line, r.image, Boolean(r.runtime)]), [[3, '${_RUNNER}', true], [4, '${_OTHER}', false], [5, 'gcr.io/x/y', false]]);
  assert.deepEqual(unpinned(refs).map((r) => r.line), [4, 5]);
  assert.deepEqual([...RUNTIME], ['${_RUNNER}']);

  const flush = "steps:\n- name: node:24\n# a comment between steps\n- id: b\n  name: 'gcr.io/x/z'\n  volumes:\n  - name: cache\n    path: /c\n      name: deeper\ntimeout: 60s\n";
  assert.deepEqual(references(flush, 'cloudbuild').map((r) => [r.line, r.image]), [[2, 'node:24'], [5, 'gcr.io/x/z']]);
  const json = JSON.stringify({ steps: [{ id: 'a', name: 'node:24' }, { name: `node:24@${D('f')}` }, { name: 'node:24' }], options: { name: 'x' } }, null, 2);
  assert.deepEqual(references(json, 'json').map((r) => [r.line, r.image]), [[5, 'node:24'], [8, `node:24@${D('f')}`], [11, 'node:24']]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1502-json-'));
  made.push(dir);
  fs.writeFileSync(path.join(dir, 'nightly-build.json'), json);
  const said = [];
  assert.equal(await main([path.join(dir, 'nightly-build.json')], { err: (s) => said.push(s) }), 1);
  assert.equal(said.length, 2, 'a JSON build named by hand is read as JSON');
  for (const f of ['ci/cloudbuild-tests.yaml', 'ci/cloudbuild-e2e.yaml', 'ci/cloudbuild-sweep.yaml']) assert.ok(references(fs.readFileSync(path.join(ROOT, f), 'utf8'), 'cloudbuild').some((r) => r.runtime), f);
});

/** A registry of stand-ins: url -> { status, body, headers }. */
function registry(routes) {
  const asked = [];
  const fetch = async (url, init) => {
    asked.push({ url, auth: init?.headers?.authorization ?? null });
    const r = routes[url] ?? { status: 404, body: '{}' };
    const route = typeof r === 'function' ? r(init) : r;
    const body = typeof route.body === 'string' ? route.body : JSON.stringify(route.body);
    return new Response(body, { status: route.status ?? 200, headers: route.headers ?? {} });
  };
  return { fetch, asked };
}
const digestOf = (body) => `sha256:${crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex')}`;
const AMD = { mediaType: 'application/vnd.oci.image.manifest.v1+json', layers: [1] };
const ARM = { mediaType: 'application/vnd.oci.image.manifest.v1+json', layers: [2] };
const INDEX = {
  mediaType: 'application/vnd.oci.image.index.v1+json',
  manifests: [
    { digest: digestOf(AMD), platform: { os: 'linux', architecture: 'amd64' } },
    { digest: digestOf(ARM), platform: { os: 'linux', architecture: 'arm64', variant: 'v8' } },
    { digest: D('e'), platform: { os: 'unknown', architecture: 'unknown' } },
  ],
};

// protects: an amd64 manifest's digest pinned as if it were the image, or a token flow that never reaches the manifest
test('#1502 --resolve: the index digest, the single-platform case, and a platform manifest refused naming its index', async () => {
  const hub = 'https://registry-1.docker.io/v2/library/node/manifests/';
  const { fetch, asked } = registry({
    [`${hub}24-slim`]: (init) => (init.headers.authorization === 'Bearer t0k' ? { body: INDEX } : { status: 401, body: '{}', headers: { 'www-authenticate': 'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/node:pull"' } }),
    ['https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Fnode%3Apull']: { body: { token: 't0k' } },
    'https://gcr.io/v2/cloud-builders/docker/manifests/20.10.24': { body: AMD },
  });
  assert.deepEqual(await resolve('node:24-slim', { fetch }), { ok: true, lines: [`node:24-slim@${digestOf(INDEX)}`, 'index (2 platforms)'] });
  assert.equal(asked.filter((a) => a.auth === 'Bearer t0k').length, 1);
  assert.deepEqual(await resolve('gcr.io/cloud-builders/docker:20.10.24', { fetch }), { ok: true, lines: [`gcr.io/cloud-builders/docker:20.10.24@${digestOf(AMD)}`, 'single-platform: no index is served'] });

  assert.equal((await resolve(`node:24-slim@${digestOf(INDEX)}`, { fetch })).ok, true);
  const amd = await resolve(`node:24-slim@${digestOf(AMD)}`, { fetch });
  assert.deepEqual(amd, { ok: false, lines: [`${digestOf(AMD)} is the linux/amd64 manifest of ${digestOf(INDEX)}: pin the index`] });

  const said = [];
  assert.equal(await main(['--resolve', `node:24-slim@${digestOf(ARM)}`], { fetch, out: (s) => said.push(s), err: (s) => said.push(s) }), 1);
  assert.match(said[0], /is the linux\/arm64\/v8 manifest of sha256:[0-9a-f]{64}: pin the index$/);
});

// protects: a registry that refuses, signs in privately or answers with no media type, said rather than pinned
test("#1672 --resolve: a challenge with no realm, a refused token, an error answer, access_token and the content-type's index", async () => {
  const at = 'https://r.example/v2/x/y/manifests/';
  const challenge = (value) => ({ status: 401, body: '{}', headers: { 'www-authenticate': value } });
  const { fetch, asked } = registry({
    [`${at}private`]: challenge('Basic charset="UTF-8"'),
    [`${at}refused`]: challenge('Bearer realm="https://r.example/refuse"'),
    'https://r.example/refuse?service=r.example&scope=repository%3Ax%2Fy%3Apull': { status: 403, body: '{}' },
    [`${at}plain`]: (init) => (init.headers.authorization === 'Bearer a1' ? { body: { manifests: INDEX.manifests }, headers: { 'content-type': 'application/vnd.oci.image.index.v1+json; charset=utf-8' } } : challenge('Bearer realm="https://r.example/token"')),
    'https://r.example/token?service=r.example&scope=repository%3Ax%2Fy%3Apull': { body: { access_token: 'a1' } },
  });
  await assert.rejects(resolve('r.example/x/y:private', { fetch }), /^Error: r\.example asks for a sign-in this tool does not give$/);
  await assert.rejects(resolve('r.example/x/y:refused', { fetch }), /^Error: https:\/\/r\.example\/refuse gave no anonymous pull token \(403\)$/);
  const said = [];
  assert.equal(await main(['--resolve', 'r.example/x/y:gone'], { fetch, err: (s) => said.push(s) }), 2);
  assert.deepEqual(said, ['image-pins: r.example/x/y:gone: the registry answered 404']);
  assert.deepEqual((await resolve('r.example/x/y:plain', { fetch })).lines[1], 'index (2 platforms)');
  assert.equal(asked.filter((a) => a.auth === 'Bearer a1').length, 1);
});

// protects: [1833-5ec828] a localhost registry's image resolved against Docker Hub
test('#1833 --resolve reads localhost as a registry, not a Docker Hub namespace', async () => {
  const { fetch, asked } = registry({ 'https://localhost/v2/foo/manifests/tag': { body: AMD } });
  assert.deepEqual(await resolve('localhost/foo:tag', { fetch }), { ok: true, lines: [`localhost/foo:tag@${digestOf(AMD)}`, 'single-platform: no index is served'] });
  assert.deepEqual(asked.map((a) => a.url), ['https://localhost/v2/foo/manifests/tag']);
});

// protects: an unpinned runner image handed to the tests', e2e and sweep builds
test('#1502 ensure_runner hands every launcher <image>:<tag>@<digest>, and stops on a digest it cannot read', () => {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1502-runner-'));
  made.push(box);
  const put = (rel, text, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(box, rel)), { recursive: true });
    fs.writeFileSync(path.join(box, rel), text, { mode });
  };
  put('ci/lib.sh', fs.readFileSync(path.join(ROOT, 'ci/lib.sh'), 'utf8'));
  put('ci/image-pins.mjs', fs.readFileSync(path.join(ROOT, 'ci/image-pins.mjs'), 'utf8'));
  put('ci/runner-tag.mjs', "console.log('0123456789abcdef');\n");
  put('lib/gcloud.mjs', '');
  put('bin/gcloud', `#!/usr/bin/env bash\necho "$*" >> "${box}/gcloud.log"\ncase "$*" in *--format*) printf '%s\\n' "$STUB_DIGEST" ;; esac\n`, 0o755);
  const run = (digest) => spawnSync('bash', ['-c', '. ci/lib.sh && ensure_runner "$0"', box], { cwd: box, encoding: 'utf8', env: { PATH: `${box}/bin:${process.env.PATH}`, HOME: box, RUNNER: 'eu-docker.pkg.dev/p/r/app-test-runner', PROJECT: 'p', STUB_DIGEST: digest } });
  const ok = run(D('c'));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, `eu-docker.pkg.dev/p/r/app-test-runner:0123456789abcdef@${D('c')}\n`);
  assert.doesNotMatch(fs.readFileSync(path.join(box, 'gcloud.log'), 'utf8'), /builds submit/);
  const none = run('');
  assert.equal(none.status, 1);
  assert.equal(none.stdout, '');
  assert.match(none.stderr, /app-test-runner:0123456789abcdef@ is not pinned by digest/);

  for (const launcher of ['ci/cloud-test.sh', 'ci/cloud-e2e.sh', 'ci/cloud-sweep.sh']) {
    const text = fs.readFileSync(path.join(ROOT, launcher), 'utf8');
    assert.match(text, /^image=\$\(ensure_runner "\$tmp"\) \|\| \{/m, launcher);
    assert.match(text, /--substitutions "\^~\^_RUNNER=\$image~/, launcher);
  }
});
