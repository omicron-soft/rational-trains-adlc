// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CODEX_MODEL, SHELL_POLICY, USERNS_SYSCTL } from '../codex-train.mjs';
import { BWRAP_PROFILE, CURE_RISK, cureLine, cureOf, FALLBACK, probe, probeSeen, refusalOf, SANDBOX_FILE, sandboxRow, sandboxVerdict } from '../lib/codex-sandbox.mjs';
import { checkDeployment, MARK } from '../../train/deployment.mjs';

const FIXTURE = fs.readFileSync(fileURLToPath(new URL('fixtures/codex-bwrap-refused.jsonl', import.meta.url)), 'utf8');
const LINE = 'bwrap: loopback: Failed RTM_NEWADDR';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-sandbox-2099-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const restricted = (/** @type {string} */ value) => (/** @type {string} */ file) => (file === USERNS_SYSCTL ? `${value}\n` : null);
const say = (/** @type {object[]} */ ...events) => events.map((e) => JSON.stringify(e)).join('\n');
const command = (/** @type {string} */ cmd, /** @type {number} */ exit, /** @type {string} */ out) => ({ type: 'item.completed', item: { type: 'command_execution', command: cmd, aggregated_output: out, exit_code: exit } });
const answer = (/** @type {string} */ text) => ({ type: 'item.completed', item: { type: 'agent_message', text } });
const VERSION = { status: 0, stdout: 'codex-cli 0.166.0\n', stderr: '' };

// protects: [2099-edd9c3] the lab's refusal read as a plain "read nothing", or a run that read something read as refused
test('[2099-edd9c3] the recorded refused stream holds the lab\'s line in a failed command, and refusalOf returns that line', () => {
  const failed = FIXTURE.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'item.completed' && e.item.type === 'command_execution');
  assert.ok(failed.length && failed.every((e) => e.item.exit_code !== 0));
  assert.equal(failed[0].item.aggregated_output.split('\n')[0], LINE);
  assert.equal(refusalOf(FIXTURE), LINE);
  assert.equal(refusalOf(`${FIXTURE}\n${say(command("bash -lc 'cat a.js'", 0, 'x'))}`), null, 'one command that ran is no refusal');
  assert.equal(refusalOf(say(command('ls', 2, 'ls: cannot access'))), null, 'a failed command that names no bwrap');
  assert.equal(refusalOf(say(command('ls', 1, 'bwrap: setting up uid map: Permission denied\n'))), 'bwrap: setting up uid map: Permission denied');
});

// protects: [2099-ad2e3e] a cure that is not the lab's profile line for line, loses its risk, or is run by the factory
test('[2099-ad2e3e] with the sysctl at 1 the cure is the AppArmor profile line for line, the reload, the check and the risk; at 0 the generic line', () => {
  const cure = cureOf(LINE, { read: restricted('1') }).split('\n');
  assert.deepEqual(BWRAP_PROFILE, ['abi <abi/4.0>,', 'include <tunables/global>', 'profile bwrap /usr/bin/bwrap flags=(unconfined) {', '  userns,', '  include if exists <local/bwrap>', '}']);
  assert.match(cure[0], /kernel\.apparmor_restrict_unprivileged_userns=1.*\/etc\/apparmor\.d\/bwrap:$/);
  assert.deepEqual(cure.slice(1, 7), BWRAP_PROFILE);
  assert.match(cure[7], /^then run sudo apparmor_parser -r \/etc\/apparmor\.d\/bwrap, then check that codex exec -s read-only reads a file again/);
  assert.equal(cure.at(-1), CURE_RISK);
  assert.equal(CURE_RISK, 'The risk: with this profile, bwrap can make user namespaces for every local user of this machine, not only for Codex.');
  assert.equal(cureLine({ read: restricted('1') }), 'give /usr/bin/bwrap an AppArmor userns profile (doctor.mjs prints it), then sudo apparmor_parser -r /etc/apparmor.d/bwrap');
  for (const value of ['0', null]) {
    const read = value == null ? () => null : restricted(value);
    assert.equal(cureOf(LINE, { read }), `bubblewrap must be able to make a user and a network namespace on this host, and here it is refused: ${LINE}`);
    assert.equal(cureLine({ read }), 'bubblewrap must be able to make a user and a network namespace on this host');
  }
  const ran = /** @type {string[][]} */ ([]);
  sandboxVerdict({ run: (cmd, args) => (ran.push([cmd, ...args]), cmd === 'codex' ? VERSION : { status: 0, stdout: FIXTURE, stderr: '' }), read: restricted('1'), write: false, cache: path.join(dir, 'none.json') });
  assert.ok(ran.flat().every((a) => !/sudo|apparmor_parser|\/etc\//.test(a)), 'the cure is printed, never run');
});

// protects: [2099-c1d214] a probe that passes without reading the file, or reads a limit, a timeout or a missing login as ok
test('[2099-c1d214] a read of probe.txt that echoes the nonce is ok; the limit, a timeout, a missing login or no read is unknown, never ok', () => {
  const at = '/tmp/rt-codex-probe-x';
  const read = say(command("/bin/bash -lc 'cat probe.txt'", 0, 'n0nce\n'), answer('n0nce'));
  assert.deepEqual(probeSeen({ status: 0, stdout: read, stderr: '' }, at, 'n0nce'), { state: 'ok' });
  assert.deepEqual(probeSeen({ status: 0, stdout: FIXTURE, stderr: '' }, at, 'n0nce'), { state: 'refused', refusal: LINE });
  const limit = say({ type: 'turn.failed', error: { message: 'limit', codex_error_info: 'usage_limit_reached' } });
  const timedOut = Object.assign(new Error('spawnSync env ETIMEDOUT'), { code: 'ETIMEDOUT' });
  const cases = /** @type {[import('../lib/codex-sandbox.mjs').Ran, RegExp][]} */ ([
    [{ status: 1, stdout: limit, stderr: '' }, /plan's usage limit/],
    [{ status: null, stdout: '', stderr: '', error: timedOut }, /no answer in 120 s/],
    [{ status: 1, stdout: '', stderr: 'Error: Not logged in\n' }, /codex exec exit 1 \(is it signed in\? codex login\)/],
    [{ status: 0, stdout: say(command('pwd', 0, at), command('ls', 0, 'probe.txt'), answer('n0nce')), stderr: '' }, /without reading probe\.txt/],
    [{ status: 0, stdout: say(command('cat probe.txt', 0, 'n0nce'), answer('done')), stderr: '' }, /lacks the file's text/],
  ]);
  for (const [r, why] of cases) {
    const seen = probeSeen(r, at, 'n0nce');
    assert.equal(seen.state, 'unknown', JSON.stringify(r));
    assert.match('why' in seen ? seen.why : '', why);
  }

  const calls = /** @type {{ cmd: string, args: string[], timeoutMs?: number }[]} */ ([]);
  let folder = '';
  const seen = probe({
    nonce: 'n0nce',
    tmp: dir,
    env: { PATH: '/usr/bin', HOME: '/home/u', OPENAI_API_KEY: 'sk-never-passed', GH_TOKEN: 'never-passed' },
    run: (cmd, args, o = {}) => {
      calls.push({ cmd, args, timeoutMs: o.timeoutMs });
      if (cmd === 'env') folder = args[args.indexOf('-C') + 1];
      return cmd === 'env' ? { status: 0, stdout: say(command(`bash -lc 'cat ${path.join(folder, 'probe.txt')}'`, 0, 'n0nce'), answer('n0nce')), stderr: '' } : { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.deepEqual(seen, { state: 'ok' });
  const exec = calls.find((c) => c.cmd === 'env');
  assert.deepEqual(exec?.args.slice(0, 3), ['-i', 'PATH=/usr/bin', 'HOME=/home/u']);
  assert.deepEqual(exec?.args.slice(3), ['codex', 'exec', '-s', 'read-only', '-C', folder, '--json', '-c', `model="${CODEX_MODEL}"`, '-c', 'model_reasoning_effort="low"', '-c', SHELL_POLICY, 'Run `cat probe.txt` and answer with its contents alone.']);
  assert.equal(exec?.timeoutMs, 120_000);
  assert.deepEqual(calls[0].args, ['init', '-q', folder]);
  assert.ok(!fs.existsSync(folder), 'the folder is removed');
});

// protects: [2099-edaf6e] a Codex call spent on every check, a stale ok kept past its week, or a cured host held refused
test('[2099-edaf6e] one probe per codex version, kernel and sysctl: ok kept 7 days, refused 60 seconds; a new version or --fresh probes again', () => {
  const cache = path.join(dir, SANDBOX_FILE);
  let probes = 0;
  /** @type {import('../lib/codex-sandbox.mjs').Seen} */
  let next = { state: 'ok' };
  let words = 'codex-cli 0.166.0\n';
  const check = (/** @type {number} */ now, o = {}) => sandboxVerdict({ cache, now, kernel: '6.8.0-49-generic', read: restricted('1'), run: () => ({ status: 0, stdout: words, stderr: '' }), probe: () => (probes++, next), ...o });
  const day = 86_400_000;
  const t0 = Date.parse('2026-12-05T10:00:00Z');
  assert.deepEqual([check(t0).cached, probes], [false, 1]);
  assert.deepEqual(JSON.parse(fs.readFileSync(cache, 'utf8')).key, { codex: 'codex-cli 0.166.0', kernel: '6.8.0-49-generic', userns: '1' });
  const again = check(t0 + 6 * day);
  assert.deepEqual([again.state, again.cached, again.checkedAt, probes], ['ok', true, '2026-12-05T10:00:00.000Z', 1], 'a second check within 7 days spends no Codex call');
  assert.deepEqual([check(t0 + 7 * day + 1).cached, probes], [false, 2], 'a week on, it probes again');
  words = 'codex-cli 0.167.0\n';
  assert.deepEqual([check(t0 + 7 * day + 2).cached, probes], [false, 3], 'a new codex version probes again');

  next = { state: 'refused', refusal: LINE };
  const t1 = t0 + 8 * day;
  const refused = check(t1, { fresh: true });
  assert.deepEqual([refused.state, refused.cached, probes], ['refused', false, 4]);
  assert.equal(refused.cure, cureOf(LINE, { read: restricted('1') }));
  assert.equal(check(t1 + 59_000).cached, true, 'refused is kept a minute');
  next = { state: 'ok' };
  assert.deepEqual([check(t1 + 61_000).state, probes], ['ok', 5], 'the cure applied, same version, kernel and sysctl: ok once the refusal expires');
  next = { state: 'refused', refusal: LINE };
  check(t1 + 62_000, { fresh: true });
  next = { state: 'ok' };
  assert.deepEqual([check(t1 + 63_000, { fresh: true }).state, probes], ['ok', 7], 'and at once through the explicit bypass');
  assert.deepEqual([check(t1 + 64_000).cached, probes], [true, 7]);

  const before = fs.readFileSync(cache, 'utf8');
  const unwritten = check(t1 + 65_000, { fresh: true, write: false });
  assert.deepEqual([unwritten.cached, fs.readFileSync(cache, 'utf8')], [false, before], "the doctor's write: false keeps nothing");
  const none = sandboxVerdict({ cache, run: () => ({ status: 1, stdout: '', stderr: 'not found' }), probe: () => assert.fail('no probe without a version') });
  assert.deepEqual([none.state, 'why' in none && none.why], ['unknown', 'codex --version named no version (not installed, or not on this PATH)']);
});

/** The deployment check's lines with Codex's sandbox standing in; `reviewers` its settings line. @param {string} reviewers @param {import('../lib/codex-sandbox.mjs').Verdict} verdict */
async function deploymentLines(reviewers, verdict) {
  const checkout = fs.mkdtempSync(path.join(dir, 'checkout-'));
  fs.mkdirSync(path.join(checkout, '.git'));
  fs.writeFileSync(path.join(checkout, 'rational-trains.env'), `RT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-repo\nRT_GCP_PROJECT=none\nRT_BOARD_NUMBER=none\n${reviewers}\n`);
  fs.writeFileSync(path.join(checkout, 'rational-trains.product.conf'), 'RT_APP_DIR=app\nRT_VERSION_LINE=1.0\n');
  const refused = () => assert.fail('not asked here');
  const io = { env: { HOME: path.join(dir, 'home') }, root: checkout, home: path.join(dir, 'home'), codeRoot: dir, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null }, logins: { gh: () => null, gcloud: () => null }, gh: refused, query: refused, secret: refused, httpStatus: async () => 0, run: () => null, codexSandbox: () => verdict };
  return (await checkDeployment(/** @type {any} */ (io))).lines;
}

// protects: [2099-bdb34b] a host whose Codex reads nothing passing the deployment check on codex --version alone
test("[2099-bdb34b] the deployment check shows ❌ Codex's sandbox with the refusal, the AppArmor cure and the fallback; ✅ with the version and day; ⚠️ unknown", async () => {
  const ITEM = "Codex's sandbox (codex exec -s read-only reads a file)";
  const cure = cureOf(LINE, { read: restricted('1') });
  const base = { version: '0.166.0', checkedAt: '2026-12-05T10:00:00.000Z', cached: false };
  const at = async (/** @type {any} */ v) => (await deploymentLines('RT_CAR_REVIEWERS=sonnet,codex', v)).join('\n');
  const bad = await at({ state: 'refused', refusal: LINE, cure, ...base });
  assert.ok(bad.includes(`  ${MARK.bad} ${ITEM}: refused: ${LINE}. ${cure}\nuntil then: ${FALLBACK}`), bad);
  assert.ok(bad.includes(BWRAP_PROFILE.join('\n')) && bad.includes('sudo apparmor_parser -r /etc/apparmor.d/bwrap') && bad.includes(CURE_RISK));
  assert.match(await at({ state: 'ok', ...base }), new RegExp(`^ {2}${MARK.ok} ${ITEM.replace(/[()]/g, '\\$&')}: reads a file \\(codex-cli 0\\.166\\.0, checked 2026-12-05\\)$`, 'm'));
  assert.ok((await at({ state: 'unknown', why: "the plan's usage limit is reached", ...base })).includes(`  ${MARK.warn} ${ITEM}: unknown: the plan's usage limit is reached`));
  assert.deepEqual(sandboxRow({ state: 'refused', refusal: LINE, cure, ...base }).ok, false);
});
