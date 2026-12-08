import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { copyInto, evidenceFolder, upload } from '../upload-report.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const dir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'up-'));
  for (const n of ['report.html', 'vitest.txt', 'summary.json']) fs.writeFileSync(path.join(d, n), n);
  return d;
};
const fake = (failOn) => {
  const sent = [];
  const fetchImpl = async (url) => {
    if (url.includes('metadata')) return { ok: true, json: async () => ({ access_token: 't' }) };
    const name = decodeURIComponent(url.split('name=')[1]).split('/').pop();
    if (name === failOn) return { ok: false, status: 503, text: async () => 'down' };
    sent.push(name);
    return { ok: true };
  };
  return { sent, fetchImpl };
};

test('the summary goes up last, and not at all when a file failed', async () => {
  const ok = fake(null);
  await upload(dir(), 'b', 'run', { fetchImpl: ok.fetchImpl });
  assert.equal(ok.sent.at(-1), 'summary.json');
  const bad = fake('report.html');
  await assert.rejects(upload(dir(), 'b', 'run', { fetchImpl: bad.fetchImpl }), /report\.html: 503/);
  assert.ok(!bad.sent.includes('summary.json'));
});

test('a nested folder goes up too, and the summary still last', async () => {
  const d = dir();
  fs.mkdirSync(path.join(d, 'coverage', 'src'), { recursive: true });
  fs.writeFileSync(path.join(d, 'coverage', 'index.html'), 'x');
  fs.writeFileSync(path.join(d, 'coverage', 'src', 'base.css'), 'x');
  const types = {};
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (url.includes('metadata')) return { ok: true, json: async () => ({ access_token: 't' }) };
    const name = decodeURIComponent(url.split('name=')[1]);
    sent.push(name);
    types[name] = init.headers['Content-Type'];
    return { ok: true };
  };
  await upload(d, 'b', 'run', { fetchImpl });
  assert.ok(sent.includes('run/coverage/index.html'));
  assert.ok(sent.includes('run/coverage/src/base.css'));
  assert.equal(types['run/coverage/src/base.css'], 'text/css; charset=utf-8');
  assert.equal(sent.at(-1), 'run/summary.json');
});

test('a folder: target copies every file under each folder, the summary last, and links it as file://', () => {
  const d = dir();
  fs.mkdirSync(path.join(d, 'coverage'));
  fs.writeFileSync(path.join(d, 'coverage', 'index.html'), 'x');
  const to = fs.mkdtempSync(path.join(os.tmpdir(), 'up-to-'));
  const order = [];
  const copy = (from, file) => {
    order.push(path.relative(to, file));
    fs.copyFileSync(from, file);
  };
  copyInto(d, to, ['run', 'evidence/1/2/run'], { copy });
  assert.deepEqual(order.slice(-2), ['run/summary.json', 'evidence/1/2/run/summary.json']);
  for (const folder of ['run', 'evidence/1/2/run']) {
    for (const n of ['report.html', 'vitest.txt', 'summary.json', 'coverage/index.html']) assert.equal(fs.readFileSync(path.join(to, folder, n), 'utf8'), fs.readFileSync(path.join(d, n), 'utf8'), `${folder}/${n}`);
  }

  const cli = fs.mkdtempSync(path.join(os.tmpdir(), 'up-cli-'));
  const r = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/upload-report.mjs'), d, `folder:${cli}`, 'r1'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `REPORT file://${path.join(cli, 'r1/report.html')} (4 files)\n`);
  assert.ok(fs.existsSync(path.join(cli, 'r1/summary.json')));
});

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('a car\'s run goes up under evidence/ too, and only a car\'s', async () => {
  assert.equal(evidenceFolder({ label: 'car-1831', run: 'r1', train: 1837 }), 'evidence/1837/1831/r1');
  for (const [label, train] of [['close-out', 1837], ['car-1831', null], ['car-x', 1837], [undefined, 1837], ['car-1831~_URL=x', 1837]]) assert.equal(evidenceFolder({ label, run: 'r1', train }), null, String(label));
  const sent = [];
  const fetchImpl = async (url) => {
    if (url.includes('metadata')) return { ok: true, json: async () => ({ access_token: 't' }) };
    sent.push(decodeURIComponent(url.split('name=')[1]));
    return { ok: true };
  };
  await upload(dir(), 'b', ['run', 'evidence/1837/1831/run'], { fetchImpl });
  for (const folder of ['run', 'evidence/1837/1831/run']) assert.deepEqual(sent.filter((n) => n.startsWith(`${folder}/`)).sort(), ['report.html', 'summary.json', 'vitest.txt'].map((n) => `${folder}/${n}`));
  assert.deepEqual(sent.slice(-2).map((n) => n.split('/').pop()), ['summary.json', 'summary.json']);
});

test('the reports bucket\'s rule deletes the runs and keeps evidence/', () => {
  const [rule, ...rest] = JSON.parse(read(`${systemPrefix()}ci/reports-lifecycle.json`)).rule;
  assert.deepEqual(rest, []);
  assert.deepEqual([rule.action, rule.condition.age], [{ type: 'Delete' }, 30]);
  const deleted = (name) => rule.condition.matchesPrefix.some((p) => name.startsWith(p));
  for (const name of ['2026-10-30T10-00-00Z_feat-1831-x_abc1234_e2e_a1b2c3/report.html', 'vitest-cache/x', 'Other/x', '_x', '9']) assert.ok(deleted(name), name);
  assert.ok(!deleted('evidence/1837/1831/2026-10-30T10-00-00Z_x/report.html'));
});

test('the evidence folder goes from the launcher to both uploads and to the report link', () => {
  const wrapper = read(`${systemPrefix()}ci/cloud-e2e.sh`);
  assert.match(wrapper, /\nevidence=\$\(node rational-trains\/ci\/upload-report\.mjs --evidence "\$label" "\$run" \|\| true\)\n/);
  assert.match(wrapper, /~_EVIDENCE=\$evidence~/);
  assert.match(wrapper, /\nreport="https:\/\/storage\.cloud\.google\.com\/\$BUCKET\/\$\{evidence:-\$run\}\/report\.html"\n/);
  const build = read(`${systemPrefix()}ci/cloudbuild-e2e.yaml`);
  assert.match(build, /- 'RUN_EVIDENCE=\$\{_EVIDENCE\}'/);
  assert.match(build, /\n {2}_EVIDENCE: ''\n/);
  assert.equal(read(`${systemPrefix()}ci/e2e-run.sh`).match(/upload-report\.mjs "\$(out|last)" [^\n]*"\$RUN_DIR" \$\{RUN_EVIDENCE:\+"\$RUN_EVIDENCE"\};/g)?.length, 2);
});
