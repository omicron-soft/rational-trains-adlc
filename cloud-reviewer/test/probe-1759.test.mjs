import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { decide, parseTargets, probeTarget, pushText, run, STATE_SQL } from '../../quality/probe.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';

const RT = systemRoot();
const FILE = '.rational/probes.json';
const settingsOf = (value) => ({ get: (key) => (key === 'probeTargets' ? value : null) });

/** A stand-in server: /up answers 200 with a text, /down 503, /slow after 2 s, /moved 301, /toggle as `state.healthy` says. */
async function standIn() {
  const state = { healthy: true };
  const server = http.createServer((req, res) => {
    if (req.url === '/up') return res.end('service ok');
    if (req.url === '/down') return res.writeHead(503).end('unavailable');
    if (req.url === '/slow') return void setTimeout(() => res.end('late'), 2000);
    if (req.url === '/moved') return res.writeHead(301, { Location: '/up' }).end();
    if (req.url === '/toggle') return state.healthy ? res.end('service ok') : res.writeHead(502).end();
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  return { base, state, close: () => new Promise((resolve) => server.close(resolve)) };
}

// The state query is answered from the kept rows as STATE_SQL reads them; `fail` makes it refuse.
function journal({ fail = false } = {}) {
  const rows = [];
  const queries = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (init.method === 'POST' && u.endsWith('/insertAll')) {
      rows.push(...JSON.parse(String(init.body)).rows.map((r) => r.json));
      return new Response('{}', { status: 200 });
    }
    if (init.method === 'POST' && u.endsWith('/queries')) {
      queries.push(JSON.parse(String(init.body)).query);
      if (fail) return new Response('{"error":{"message":"Access Denied: User does not have bigquery.jobs.create permission"}}', { status: 403 });
      const out = [];
      const ms = (r) => Date.parse(r.recorded_at);
      for (const target of new Set(rows.map((r) => r.target))) {
        const mine = rows.filter((r) => r.target === target);
        const okAt = Math.max(-Infinity, ...mine.filter((r) => r.ok).map(ms));
        const streak = [...new Set(mine.filter((r) => !r.ok && ms(r) > okAt).map(ms))];
        const last = mine.filter((r) => r.pushed != null).sort((a, b) => ms(b) - ms(a))[0];
        if (!streak.length && !last) continue;
        const upAt = last?.pushed === 'down' ? Math.min(...mine.filter((r) => r.ok && ms(r) > ms(last)).map(ms)) : Infinity;
        const v = (x) => ({ v: x == null ? null : String(x) });
        out.push({ f: [v(target), v(streak.length), v(streak.length ? Math.min(...streak) : null), v(last?.pushed), v(last ? Date.parse(last.since) : null), v(Number.isFinite(upAt) ? upAt : null), v(false), v(Math.max(...mine.map(ms)))] });
      }
      return new Response(JSON.stringify({ jobComplete: true, schema: { fields: ['target', 'fails', 'since', 'pushed', 'down_since', 'up_at', 'gapped', 'last_at'].map((name) => ({ name })) }, rows: out }), { status: 200 });
    }
    if (u.endsWith('/tables/probe_runs')) return new Response(fs.readFileSync(path.join(RT, 'quality/schema/probe_runs.json'), 'utf8').replace(/^/, '{"schema":{"fields":').concat('}}'), { status: 200 });
    throw new Error(`unexpected request ${init.method ?? 'GET'} ${u}`);
  };
  return { rows, queries, fetchImpl };
}

/** A checkout holding only the targets file. @param {unknown} targets */
function targetsDir(targets) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-1759-'));
  fs.mkdirSync(path.join(root, '.rational'));
  fs.writeFileSync(path.join(root, FILE), JSON.stringify(targets));
  return root;
}

test('the targets file: defaults filled in, every wrong shape refused with the target named', () => {
  assert.deepEqual(parseTargets('[{"name":"app","url":"https://example.org/"}]', FILE), [{ name: 'app', url: 'https://example.org/', method: 'GET', status: 200, body: null }]);
  const refused = {
    'not a list of targets': '{}',
    'unknown fields boddy': '[{"name":"app","url":"https://example.org/","boddy":"x"}]',
    'without credentials': '[{"name":"app","url":"https://user@example.org/"}]',
    'method is not one of': '[{"name":"app","url":"https://example.org/","method":"DELETE"}]',
    'named twice': '[{"name":"app","url":"https://example.org/"},{"name":"app","url":"https://example.org/b"}]',
    'status is not': '[{"name":"app","url":"https://example.org/","status":"200"}]',
    'name is not': '[{"name":"App Main","url":"https://example.org/"}]',
  };
  for (const [why, text] of Object.entries(refused)) assert.throws(() => parseTargets(text, FILE), new RegExp(why), why);
});

test('a target probed: up, down, slow and the wrong status, each with its reason', async () => {
  const s = await standIn();
  try {
    const t = (name, p, more = {}) => ({ name, url: `${s.base}${p}`, method: 'GET', status: 200, body: null, ...more });
    const up = await probeTarget(t('up', '/up', { body: 'service ok' }));
    assert.deepEqual([up.ok, up.status, up.reason], [true, 200, null]);
    const down = await probeTarget(t('down', '/down'));
    assert.deepEqual([down.ok, down.status, down.reason], [false, 503, 'status 503, expected 200']);
    const slow = await probeTarget(t('slow', '/slow'), { timeoutMs: 300 });
    assert.deepEqual([slow.ok, slow.status, slow.reason], [false, null, 'no answer within 300 ms']);
    assert.ok(slow.latency_ms >= 250 && slow.latency_ms < 1500, String(slow.latency_ms));
    const moved = await probeTarget(t('moved', '/moved'));
    assert.deepEqual([moved.ok, moved.status], [false, 301]);
    assert.equal((await probeTarget(t('moved', '/moved', { status: 301 }))).ok, true);
    const text = await probeTarget(t('text', '/up', { body: 'all green' }));
    assert.deepEqual([text.ok, text.reason], [false, 'the body lacks the expected text']);
    const shut = http.createServer();
    await new Promise((resolve) => shut.listen(0, '127.0.0.1', resolve));
    const port = /** @type {import('node:net').AddressInfo} */ (shut.address()).port;
    await new Promise((resolve) => shut.close(resolve));
    const closed = await probeTarget({ ...t('closed', '/'), url: `http://127.0.0.1:${port}/` });
    assert.match(closed.reason, /^no answer: ECONNREFUSED/);
  } finally {
    await s.close();
  }
});

test('one push per change of state, read from the journal', async () => {
  const s = await standIn();
  const root = targetsDir([{ name: 'app', url: `${s.base}/toggle`, body: 'service ok' }, { name: 'site', url: `${s.base}/up` }]);
  const j = journal();
  const pushes = [];
  let delivered = true;
  let minute = 0;
  const notify = (text) => {
    const stamp = new Date(Date.UTC(2026, 9, 30, 12, minute)).toISOString();
    assert.ok(j.rows.some((r) => r.target === 'app' && r.recorded_at === stamp && r.pushed == null), "the run's row is written before its push");
    pushes.push(text);
    return delivered;
  };
  const once = () => run({ settings: settingsOf(FILE), root, journalFetch: j.fetchImpl, token: () => 't', notify, now: () => new Date(Date.UTC(2026, 9, 30, 12, (minute += 5))), log: () => {}, warn: () => {} });
  try {
    const runs = [
      [true, true],
      [false, true],
      [false, false],
      [false, true],
      [false, true],
      [true, false],
      [true, true],
      [true, true],
    ];
    for (const [i, [healthy, takes]] of runs.entries()) {
      s.state.healthy = healthy;
      delivered = takes;
      assert.equal(await once(), 0, `run ${i + 1}`);
    }
    const down = 'probe: app is down (status 502, expected 200), failing since 2026-10-30 12:10 UTC';
    const up = (m) => `probe: app is up again after ${m} min down (since 2026-10-30 12:10 UTC)`;
    assert.deepEqual(pushes, [down, down, up(20), up(20)], 'the retried up is timed to the first success, not to its delivery (#2095)');
    assert.deepEqual(
      j.rows.filter((r) => r.target === 'app').map((r) => [r.ok, r.pushed]),
      [[true, null], [false, null], [false, null], [false, null], [false, 'down'], [false, null], [true, null], [true, null], [true, 'up'], [true, null]],
    );
    assert.deepEqual(j.rows.filter((r) => r.pushed).map((r) => r.since), ['2026-10-30T12:10:00.000Z', '2026-10-30T12:10:00.000Z']);
    assert.equal(j.rows.filter((r) => r.target === 'site').length, 8, 'one row per target per run');
    assert.ok(j.rows.every((r) => Number.isInteger(r.latency_ms) && r.rt_version !== undefined));
    assert.match(j.queries[0], /`example-project\.example_dataset\.probe_runs`/);
    assert.match(j.queries[0], /\(repo = 'example-owner\/example-repo' OR \(repo IS NULL AND '' = ''\)\)/, 'the first deployment reads its NULL rows (#1638)');
    assert.match(STATE_SQL, /ARRAY_AGG\(STRUCT\(pushed, since, recorded_at\) ORDER BY recorded_at DESC LIMIT 1\)/);
  } finally {
    await s.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the state unread: rows kept, no push, exit 1; no targets: exit 0 and nothing probed', async () => {
  const s = await standIn();
  const root = targetsDir([{ name: 'app', url: `${s.base}/down` }]);
  const j = journal({ fail: true });
  const warned = [];
  const pushes = [];
  try {
    const opts = { settings: settingsOf(FILE), root, journalFetch: j.fetchImpl, token: () => 't', notify: (text) => (pushes.push(text), true), log: () => {}, warn: (l) => warned.push(l) };
    assert.equal(await run(opts), 1);
    assert.equal(await run(opts), 1);
    assert.deepEqual([j.rows.length, pushes.length], [2, 0]);
    assert.match(warned[0], /the state could not be read from the journal \(query: 403 .*jobs\.create.*\): no push this run/);
    const said = [];
    for (const settings of [settingsOf(null), settingsOf('none'), settingsOf('.rational/missing.json')]) {
      assert.equal(await run({ settings, root, journalFetch: () => assert.fail('no request'), fetchImpl: () => assert.fail('no probe'), log: (l) => said.push(l) }), 0);
    }
    assert.deepEqual(said, ['== probe: no targets file (RT_PROBE_TARGETS unset or none): nothing probed', '== probe: no targets file (RT_PROBE_TARGETS unset or none): nothing probed', '== probe: no targets file at .rational/missing.json: nothing probed']);
  } finally {
    await s.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('decide, and the up push says how long', () => {
  const fail = { target: 'a', ok: false, status: 503, latency_ms: 1, reason: 'x' };
  const ok = { ...fail, ok: true, reason: null };
  const state = (fails, pushed = null) => ({ fails, since: 5, pushed, downSince: pushed ? 4 : null });
  assert.equal(decide(fail, undefined, 0), null);
  assert.deepEqual(decide(fail, state(1), 9), { push: 'down', since: 5 });
  assert.deepEqual(decide(fail, state(1, 'up'), 9), { push: 'down', since: 5 }, 'a new outage after an announced up');
  assert.equal(decide(fail, state(2, 'down'), 9), null);
  assert.equal(decide(ok, state(1), 9), null);
  assert.equal(decide(ok, state(3), 9), null, 'no up for a down that was never delivered');
  assert.deepEqual(decide(ok, state(0, 'down'), 9), { push: 'up', since: 4, restoredAt: 9 });
  assert.equal(pushText('up', ok, 0, 125 * 60_000), 'probe: a is up again after 2 h 05 min down (since 1970-01-01 00:00 UTC)');
  assert.match(pushText('up', ok, 0, 20_000), /after 1 min down/);
});

function deploy({ targets = [{ name: 'app', url: 'https://example.org/' }], env = {}, schedulerExists = false, executeFails = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-deploy-1759-'));
  copySystem(path.join(dir, 'rational-trains'));
  fs.mkdirSync(path.join(dir, '.git'));
  if (targets) {
    fs.mkdirSync(path.join(dir, '.rational'));
    fs.writeFileSync(path.join(dir, FILE), JSON.stringify(targets));
  }
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'calls.log');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/usr/bin/env bash\ncase "$3" in rev-parse) echo abc1234 ;; esac\n`, { mode: 0o755 });
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['RT_DEPLOYMENT', 'RT_PROBE_TARGETS'].includes(k)));
  const mark = () => execFileSync(process.execPath, [path.join(dir, 'rational-trains/lib/config.mjs'), 'jobMark'], { env: { ...base, ...env }, encoding: 'utf8' }).trim();
  const held = schedulerExists === true ? `The availability probe ${mark()}` : schedulerExists;
  fs.writeFileSync(
    path.join(bin, 'gcloud'),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${log}"
case "$1 $2 $3" in
  "builds submit "*) printf 'context: %s\\n' "$(cd "$3" && node rational-trains/quality/probe.mjs --check && ls Dockerfile)" >> "${log}" ;;
  "scheduler jobs describe") ${schedulerExists === false ? 'exit 1' : `echo '${held}'; exit 0`} ;;
  "run jobs execute") exit ${executeFails ? 1 : 0} ;;
esac
exit 0
`,
    { mode: 0o755 },
  );
  const r = spawnSync('bash', [path.join(dir, 'rational-trains/quality/probe.sh'), 'deploy'], { env: { ...base, RT_PROBE_TARGETS: FILE, ...env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 60_000 });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: r.status, out: r.stdout, err: r.stderr, calls, of: (re) => calls.find((c) => re.test(c)) };
}

test('probe.sh deploy: the job and its trigger by the deployment, as ci-tester, no role', () => {
  const first = deploy();
  assert.equal(first.status, 0, first.err);
  assert.equal(first.of(/^context: /), `context: ${FILE}`, 'the probe reads its targets from the image\'s files alone');
  assert.ok(first.calls.includes('Dockerfile'), 'the context carries the Dockerfile');
  assert.match(first.of(/^builds submit /), /--substitutions _IMAGE=europe-central2-docker\.pkg\.dev\/example-project\/rt-tools\/probe:abc1234/);
  const job = first.of(/^run jobs deploy /);
  assert.match(job, /^run jobs deploy rt-probe .*--service-account ci-tester@example-project\.iam\.gserviceaccount\.com /);
  assert.match(job, /--set-env-vars RT_GCP_PROJECT=example-project,RT_DATASET=example_dataset,RT_REPO_OWNER=example-owner,RT_REPO_NAME=example-repo,RT_PROBE_TARGETS=\.rational\/probes\.json /);
  assert.match(job, /--set-secrets NTFY_TOPIC=ci-ntfy-topic:latest/);
  assert.match(first.of(/^scheduler jobs (create|update) /), /^scheduler jobs create http rt-probe .*--schedule \*\/5 \* \* \* \* .*--uri https:\/\/run\.googleapis\.com\/v2\/projects\/example-project\/locations\/europe-central2\/jobs\/rt-probe:run /);
  assert.ok(first.calls.findIndex((c) => /^run jobs execute rt-probe/.test(c)) < first.calls.findIndex((c) => /^scheduler jobs create/.test(c)));
  assert.ok(!first.calls.some((c) => /iam-policy|add-iam|roles\//.test(c)), 'no role is granted');

  const named = deploy({ env: { RT_DEPLOYMENT: 'rational-delivery' }, schedulerExists: true });
  assert.equal(named.status, 0, named.err);
  assert.match(named.of(/^run jobs deploy /), /^run jobs deploy rt-rational-delivery-probe .*,RT_DEPLOYMENT=rational-delivery /);
  assert.match(named.of(/^scheduler jobs (create|update) /), /^scheduler jobs update http rt-rational-delivery-probe .*jobs\/rt-rational-delivery-probe:run .*\[rt-deployment: rational-delivery\] --quiet$/);

  const broken = deploy({ executeFails: true });
  assert.equal(broken.status, 1);
  assert.match(broken.err, /its first run failed: nothing is scheduled/);
  assert.equal(broken.of(/^scheduler jobs (create|update)/), undefined);

  const none = deploy({ targets: null });
  assert.deepEqual([none.status, none.calls], [0, []]);
  assert.match(none.out, /no targets file \(RT_PROBE_TARGETS\): nothing deployed/);
});

// protects: a fresh deployment's default name redeploying the probe another deployment kept from before 0.7.18 (#644)
test("#644 probe.sh deploy builds and deploys nothing over another deployment's probe", () => {
  const taken = deploy({ env: { RT_DEPLOYMENT: 'shop' }, schedulerExists: 'The availability probe (#1759): rational-trains/quality/probe.sh' });
  assert.equal(taken.status, 1);
  assert.match(taken.err, /^config: rt-shop-probe is already in the project, made by no deployment of this release .*\(RT_PROBE_JOB\)$/m);
  assert.deepEqual(taken.calls.filter((c) => /^(builds submit|run jobs|scheduler jobs (create|update))/.test(c)), []);
});
