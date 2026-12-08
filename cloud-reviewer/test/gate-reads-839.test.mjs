import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_URL, readUsage, retryAfterS, usageUrl } from '../../train/usage.mjs';
import { accountDir, fakeUsage, gateEnv, gateHome, LIMITED, NO_FIVE, OK, writeReading } from './fake-usage-endpoint.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';

const root = productRoot();
const GATE = path.join(systemRoot(), 'train/gate.sh');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const lines = (r) => r.stdout.trim().split('\n');
const lastLine = (r) => lines(r).at(-1);
const usageLine = (r) => lines(r).find((l) => l.includes('5h window left:'));
const rowsOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const gate = (h, usage, { args = ['--check'], env = {} } = {}) => spawnSync('bash', [GATE, ...args], { env: gateEnv(h, usage, env), encoding: 'utf8', timeout: 60_000 });

async function withStandIns(plan, body) {
  const usage = await fakeUsage(plan);
  const h = gateHome();
  try {
    await body({ usage, h });
  } finally {
    usage.close();
    h.done();
  }
}

test('#839 a 429, then 200: the gate asks again and says GO', async () => {
  await withStandIns([LIMITED, OK()], async ({ usage, h }) => {
    const r = gate(h, usage);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(lastLine(r), 'GATE: GO');
    assert.equal(usage.requests(), 2);
    assert.match(usageLine(r), /5h window left: 45(\.0)?% \(resets 2026-10-12T20:00:00\+00:00\)$/, 'a read just now says nothing more');
    assert.match(lines(r).find((l) => l.startsWith('weekly window left:')), /^weekly window left: 48(\.0)?% \(resets 2026-10-16T07:00:00\+00:00\)$/);
    const kept = JSON.parse(fs.readFileSync(h.cache, 'utf8'));
    assert.deepEqual([kept.five_hour.left, kept.seven_day.left, kept.five_hour.resets_at], [45, 48, '2026-10-12T20:00:00+00:00']);
    assert.ok(Math.abs(kept.read_at - Date.now() / 1000) < 60, 'stamped when it was read');
    assert.deepEqual(fs.readdirSync(path.dirname(h.cache)), ['usage-cache.json'], 'written by a rename: no temp file left');
    assert.ok(usage.lines().every((l) => l.endsWith('Bearer stand-in-token-839')), 'the token reached only the stand-in');
  });

  await withStandIns([{ status: 429 }, OK()], async ({ usage, h }) => {
    const r = gate(h, usage);
    assert.deepEqual([r.status, lastLine(r), usage.requests()], [0, 'GATE: GO', 2]);
  });
  await withStandIns([{ status: 503, retryAfter: 0 }, OK()], async ({ usage, h }) => {
    assert.deepEqual([gate(h, usage).status, usage.requests()], [0, 2]);
  });

  await withStandIns([LIMITED], async ({ usage, h }) => {
    const r = gate(h, usage);
    assert.equal(r.status, 2);
    assert.equal(lastLine(r), 'GATE: WAIT (usage unreadable: HTTPError 429, 3 tries)');
    assert.equal(usage.requests(), 3, 'one request and at most two retries');
    assert.match(usageLine(r), /\(resets HTTPError 429, 3 tries\)$/);
    assert.doesNotMatch(r.stdout, /GATE: GO/, 'nothing in a WAIT reads as GO to a grep');
    assert.match(r.stdout, /run the gate again in 5 minutes or more/);
    assert.ok(!fs.existsSync(h.cache), 'no reading, nothing kept');
  });
});

test('#839 429 every time: a reading 5 min old with room is GO from the cache; 12 min old or no room is WAIT', async () => {
  await withStandIns([LIMITED], async ({ usage, h }) => {
    writeReading(h.cache, { ageS: 5 * 60 + 5, five: 45, week: 48 });
    const go = gate(h, usage);
    assert.equal(go.status, 0, go.stdout);
    assert.equal(lastLine(go), 'GATE: GO');
    assert.match(usageLine(go), /5h window left: 45(\.0)?% \(resets 2026-10-12T20:00:00\+00:00; from the cache, 5 min old: the endpoint said HTTPError 429, 3 tries\)$/);
    assert.equal(usage.requests(), 3, 'asked first: the cache stands in only after the retries');

    for (const [why, reading, extra] of [
      ['12 min old', { ageS: 12 * 60, five: 45, week: 48 }, {}],
      ['the 5-hour window without room (19 < 10 + 10)', { ageS: 5 * 60, five: 19, week: 48 }, {}],
      ['the weekly window without room (19 < 10 + 10)', { ageS: 5 * 60, five: 45, week: 19 }, {}],
      ['a lane running raises the reserve (24 < 15 + 10)', { ageS: 5 * 60, five: 24, week: 48 }, { args: ['--check', '--lanes-running', '1'] }],
    ]) {
      writeReading(h.cache, reading);
      const r = gate(h, usage, extra);
      assert.deepEqual([r.status, lastLine(r)], [2, 'GATE: WAIT (usage unreadable: HTTPError 429, 3 tries)'], why);
      assert.doesNotMatch(r.stdout, /from the cache/, why);
    }
    writeReading(h.cache, { ageS: 5 * 60, five: 20, week: 20 });
    assert.equal(gate(h, usage).status, 0, '20 = 10 + 10 in both windows');
  });
});

test('#839 close-out: a train that ignores the weekly window is GO from a stale reading with 5% weekly left', async () => {
  await withStandIns([LIMITED], async ({ usage, h }) => {
    const trains = path.join(h.home, 'trains');
    fs.mkdirSync(trains);
    fs.writeFileSync(path.join(trains, '840.md'), '**Short name:** T\n**State:** running\n**Weekly window:** ignored (Owner: a business decision for this train)\n');
    fs.writeFileSync(path.join(trains, '841.md'), '**Short name:** T\n**State:** running\n');
    const car = (train) => {
      writeReading(h.cache, { ageS: 5 * 60, five: 45, week: 5 });
      return gate(h, usage, { args: ['--train', String(train), '--car', '839'], env: { GATE_TRAIN_BODY_DIR: trains } });
    };

    const ignored = car(840);
    assert.equal(ignored.status, 0, ignored.stdout);
    assert.deepEqual(lines(ignored).slice(-3), ['weekly window left: 5% (resets 2026-10-16T07:00:00+00:00)', "weekly window: ignored for train #840 (its issue says so: the owner's business decision)", 'GATE: GO']);
    assert.match(usageLine(ignored), /; from the cache, 5 min old: the endpoint said HTTPError 429, 3 tries\)$/);

    const held = car(841);
    assert.deepEqual([held.status, lastLine(held)], [2, 'GATE: WAIT (usage unreadable: HTTPError 429, 3 tries)']);
    assert.doesNotMatch(held.stdout, /from the cache|weekly window: /);
    writeReading(h.cache, { ageS: 5 * 60, five: 45, week: 5 });
    assert.equal(gate(h, usage, { env: { GATE_TRAIN_BODY_DIR: trains } }).status, 2);
  });
});

test('#839 close-out: a Retry-After date is waited, a past one is 0, garbage is 2 s', async () => {
  const NOW_MS = Date.UTC(2026, 9, 13, 9, 0, 0);
  const at = (s) => new Date(NOW_MS + s * 1000).toUTCString();
  for (const [given, ms] of [
    [at(3), 3000],
    [at(-30), 0],
    ['soon, probably', 2000],
  ]) {
    await withStandIns([{ status: 429, retryAfter: given }, OK()], async ({ usage, h }) => {
      const slept = [];
      const out = await readUsage({ env: { HOME: h.home, GATE_USAGE_URL: usage.url, GATE_USAGE_CACHE: h.cache }, now: () => NOW_MS, sleep: async (d) => slept.push(d) });
      assert.deepEqual(slept, [ms], `Retry-After: ${given}`);
      assert.equal(usage.requests(), 2);
      assert.match(out[0], /^45% left, resets /);
    });
  }
  for (const [given, s] of [[null, 2], ['', 2], ['0', 0], ['3', 3], ['9', 5], ['-4', 0], [at(60), 5], ['Tue, 13 Oct 2026 09:00:01 GMT', 1]]) assert.equal(retryAfterS(given, NOW_MS), s, String(given));
});

test('#839 two runs 10 seconds apart make one request', async () => {
  await withStandIns([OK(45, 48)], async ({ usage, h }) => {
    assert.equal(gate(h, usage).status, 0);
    assert.equal(usage.requests(), 1);
    const age = (s) => {
      const kept = JSON.parse(fs.readFileSync(h.cache, 'utf8'));
      kept.read_at = Date.now() / 1000 - s;
      fs.writeFileSync(h.cache, JSON.stringify(kept));
    };
    age(10);
    const second = gate(h, usage);
    assert.deepEqual([second.status, lastLine(second), usage.requests()], [0, 'GATE: GO', 1]);
    assert.match(usageLine(second), /; read 1\d s ago\)$/);
    writeReading(h.cache, { ageS: 10, five: 5, week: 48 });
    const low = gate(h, usage);
    assert.deepEqual([low.status, lastLine(low), usage.requests()], [2, 'GATE: WAIT (<10% of the 5-hour window left)', 1]);
    age(61);
    assert.equal(gate(h, usage).status, 0);
    assert.equal(usage.requests(), 2, 'older than a minute: asked again');
  });
  await withStandIns([LIMITED], async ({ usage, h }) => {
    writeReading(h.cache, { ageS: 20, five: 12, week: 11 });
    const r = gate(h, usage);
    assert.deepEqual([r.status, usage.requests()], [0, 0], 'under a minute: not asked at all, and 12% is room enough for a fresh reading');
  });
  await withStandIns([OK()], async ({ usage, h }) => {
    fs.mkdirSync(path.dirname(h.cache), { recursive: true });
    fs.writeFileSync(h.cache, '{ not json');
    assert.deepEqual([gate(h, usage).status, usage.requests()], [0, 1]);
    assert.equal(JSON.parse(fs.readFileSync(h.cache, 'utf8')).five_hour.left, 45);
  });
});

test('#839 the exit status: 2 on WAIT, 0 on GO, in both modes', async () => {
  const modes = [['--check'], ['--train', '840', '--car', '839']];
  await withStandIns([OK(45, 48)], async ({ usage, h }) => {
    for (const args of modes) assert.deepEqual([gate(h, usage, { args }).status, lastLine(gate(h, usage, { args }))], [0, 'GATE: GO'], args.join(' '));
  });
  await withStandIns([OK(5, 48)], async ({ usage, h }) => {
    for (const args of modes) assert.equal(gate(h, usage, { args }).status, 2, args.join(' '));
  });
  await withStandIns([LIMITED], async ({ usage, h }) => {
    for (const args of modes) {
      assert.equal(gate(h, usage, { args }).status, 2, `unreadable, ${args.join(' ')}`);
      writeReading(h.cache, { ageS: 5 * 60, five: 45, week: 48 });
      assert.equal(gate(h, usage, { args }).status, 0, `from the cache, ${args.join(' ')}`);
      fs.rmSync(h.cache);
    }
  });
  // And how a loop must not read it: a pipe's status is its last command's.
  await withStandIns([OK(5, 48)], async ({ usage, h }) => {
    const piped = spawnSync('bash', ['-c', `bash ${JSON.stringify(GATE)} --check | tail -1`], { env: gateEnv(h, usage), encoding: 'utf8' });
    assert.deepEqual([piped.status, piped.stdout.trim()], [0, 'GATE: WAIT (<10% of the 5-hour window left)'], 'exit 0 at WAIT: why the templates say to read the line');
  });
});

test('#839 the stand-in URL is local only, and GATE_LEFT_PCT leaves the shared reading alone', async () => {
  await withStandIns([OK()], async ({ usage, h }) => {
    fs.rmSync(path.join(h.home, '.claude'), { recursive: true });
    const elsewhere = gate(h, { url: `http://example.invalid:${new URL(usage.url).port}/api/oauth/usage` });
    assert.equal(elsewhere.status, 2);
    assert.match(usageLine(elsewhere), /\(resets FileNotFoundError\)$/, 'no token to send, and no request to the stand-in either');
    assert.equal(usage.requests(), 0);
    const local = gate(h, { url: usage.url.replace('127.0.0.1', 'localhost') });
    assert.equal(local.status, 2, 'a local stand-in is taken, but there is no token to send');
    for (const [given, taken] of [
      [undefined, DEFAULT_URL],
      ['http://127.0.0.1:4000/api/oauth/usage', 'http://127.0.0.1:4000/api/oauth/usage'],
      ['http://localhost/u', 'http://localhost/u'],
      ['https://127.0.0.1:4000/u', DEFAULT_URL],
      ['http://127.0.0.1.example.com/u', DEFAULT_URL],
      ['http://localhost.example.com/u', DEFAULT_URL],
      ['http://example.com/?http://127.0.0.1:1/', DEFAULT_URL],
    ]) assert.equal(usageUrl({ GATE_USAGE_URL: given }), taken, String(given));
    const stood = gate(h, usage, { env: { GATE_LEFT_PCT: '50' } });
    assert.equal(stood.status, 0);
    assert.ok(!fs.existsSync(h.cache));
    assert.equal(usage.requests(), 0);
  });
});

test('[1843-fa8b05] #839 the templates and the pages say how to poll and how to wait', () => {
  for (const file of ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md']) {
    const text = read(file);
    const gateSection = text.slice(text.indexOf('## The gate before every car'), text.indexOf('## The mobile sweep before close-out'));
    for (const words of ['`GATE: GO`', 'exit status of a pipe', '5 minutes', '`~/.rational-trains/usage-cache.json`', 'node rational-trains/train/wait-for.mjs', '--pid <n>', '--file <path>', '--line <text> --in <log>', '--pr <n> --check <name>', '--timeout <duration>', '`pgrep -f`', '`pkill -f`', "'[c]i/cloud-sweep.sh'"]) {
      assert.ok(gateSection.includes(words), `${file}: the gate section says ${words}`);
    }
    assert.doesNotMatch(gateSection, /until ! kill -0|wait <pid>/, file);
    const closeOut = text.slice(text.indexOf('## Close-out'));
    assert.match(closeOut, /`pgrep -f`/, `${file}: the close-out says how to wait`);
  }
  const dispatcher = read('docs/designs/train-dispatcher.md');
  for (const words of ['~/.rational-trains/usage-cache.json', 'GATE_USAGE_CACHE', 'GATE_USAGE_URL', 'read N s ago', 'from the cache, N min old', '`GATE: GO`', '`pgrep -f`', 'gate-reads-839.test.mjs']) assert.ok(dispatcher.includes(words), `train-dispatcher.md: ${words}`);
  const lanes = read('docs/designs/train-lanes.md');
  const seven = lanes.slice(lanes.indexOf('## 7. Heartbeat and watchdog'), lanes.indexOf('## 8. '));
  for (const words of ['node rational-trains/train/wait-for.mjs', '--pid <n>', '--timeout <duration>', '`pgrep -f`', "'[c]i/cloud-sweep.sh'", '`developer effort`']) assert.ok(seven.includes(words), `train-lanes.md §7: ${words}`);
  assert.doesNotMatch(seven, /until ! kill -0|wait <pid>/);
  assert.match(read(`${systemPrefix()}train/gate.sh`), /node "\$here\/train\/usage\.mjs"/);
});

test('#1777 the gate reads the conductor\'s account; its WAIT names it; family is never held by main', async () => {
  const tokens = (usage) => usage.lines().map((l) => l.split(' ').at(-1));
  await withStandIns([OK(70, 40)], async ({ usage, h }) => {
    const family = accountDir(h, 'family');
    const runs = path.join(h.home, 'gate-runs.jsonl');
    const two = { RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family', GATE_RUNS_FILE: runs };
    writeReading(h.cache, { ageS: 10, five: 5, week: 48 });

    const held = gate(h, usage, { env: two });
    assert.deepEqual([held.status, lastLine(held)], [2, 'GATE: WAIT (<10% of the 5-hour window left, account main)']);
    assert.ok(lines(held).includes('usage account: main (the default; accounts: main, family)'), held.stdout);
    assert.equal(usage.requests(), 0, "main's reading of the last minute");

    const onFamily = gate(h, usage, { env: { ...two, CLAUDE_CONFIG_DIR: family } });
    assert.deepEqual([onFamily.status, lastLine(onFamily)], [0, 'GATE: GO'], onFamily.stdout);
    assert.match(usageLine(onFamily), /5h window left: 70% /);
    assert.ok(lines(onFamily).includes('usage account: family (CLAUDE_CONFIG_DIR; accounts: main, family)'));
    assert.deepEqual(tokens(usage), ['stand-in-token-family']);

    const asked = gate(h, usage, { args: ['--check', '--account', 'main'], env: { ...two, CLAUDE_CONFIG_DIR: family } });
    assert.equal(lastLine(asked), 'GATE: WAIT (<10% of the 5-hour window left, account main)');
    const typo = gate(h, usage, { args: ['--check', '--account', 'work'], env: two });
    assert.equal(typo.status, 3);
    assert.equal(lastLine(typo), 'GATE: STOP (usage account: no account "work" in RT_CLAUDE_ACCOUNTS (main, family); fix RT_CLAUDE_ACCOUNTS or --account, then run the gate again)');
    assert.equal(gate(h, usage, { args: ['--check', '--account', 'Not A Name'], env: two }).status, 64);
    assert.equal(usage.requests(), 1);
    assert.deepEqual(rowsOf(runs).map((r) => [r.verdict, r.account]), [['WAIT', 'main'], ['GO', 'family'], ['WAIT', 'main'], ['STOP', null]]);
  });

  await withStandIns([OK(5, 48)], async ({ usage, h }) => {
    const r = gate(h, usage, { env: { CLAUDE_CONFIG_DIR: accountDir(h, 'family') } });
    assert.equal(lastLine(r), 'GATE: WAIT (<10% of the 5-hour window left)');
    assert.doesNotMatch(r.stdout, /usage account/);
    assert.deepEqual(tokens(usage), ['stand-in-token-839'], 'one account: ~/.claude, as before #1777');
  });
});

test('#1737 an unreadable gate says why, and a car\'s 31-minute run of them pushes once', async () => {
  await withStandIns([LIMITED], async ({ usage, h }) => {
    const runs = path.join(h.home, 'gate-runs.jsonl');
    const waits = path.join(h.home, 'waits');
    const pushes = path.join(h.home, 'pushes');
    const trains = path.join(h.home, 'trains');
    fs.mkdirSync(trains);
    writeUi({ notifications: 'all' }, h.home);
    fs.writeFileSync(path.join(trains, '1742.md'), '**Short name:** T\n**State:** running\n');
    const env = { GATE_RUNS_FILE: runs, GATE_WAITS_DIR: waits, GATE_TRAIN_BODY_DIR: trains, WATCHDOG_NOTIFY_CMD: `cat >> '${pushes}'` };
    const said = 'GATE: WAIT (usage unreadable: HTTPError 429, 3 tries)';

    assert.equal(lastLine(gate(h, usage, { env })), said);
    assert.equal(rowsOf(runs)[0].reason, 'usage unreadable: HTTPError 429, 3 tries');
    const car = () => gate(h, usage, { args: ['--train', '1742', '--car', '1737'], env });
    assert.deepEqual([car().status, fs.existsSync(pushes)], [2, false]);
    const file = path.join(waits, '1742-1737.unreadable');
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const run of Object.values(kept)) run.since = new Date(Date.now() - 31 * 60_000).toISOString();
    fs.writeFileSync(file, JSON.stringify(kept));
    const late = car();
    assert.deepEqual([late.status, lastLine(late)], [2, said]);
    const pushed = fs.readFileSync(pushes, 'utf8');
    assert.equal(pushed, '⚠️ #1742 waiting: the usage window has been unreadable for 31 min (last: HTTPError 429, 3 tries); the gate keeps asking every 5 minutes.');
    assert.equal(car().status, 2);
    assert.equal(fs.readFileSync(pushes, 'utf8'), pushed, 'once a run');

    const two = gate(h, usage, { env: { ...env, RT_CLAUDE_ACCOUNTS: 'main=~/.claude,family=~/.claude-family' } });
    assert.equal(lastLine(two), 'GATE: WAIT (usage unreadable: HTTPError 429, 3 tries, account main)');
  });
});

test('#2197 a plan with no 5-hour window: GO on the weekly one, named as none, journaled as null', async () => {
  const fiveLine = (r) => lines(r).find((l) => l.startsWith('load '));
  await withStandIns([NO_FIVE(48)], async ({ usage, h }) => {
    const runs = path.join(h.home, 'gate-runs.jsonl');
    const reads = path.join(h.home, 'usage-rows.jsonl');
    const env = { GATE_RUNS_FILE: runs, GATE_USAGE_ROWS_FILE: reads };
    const go = gate(h, usage, { env });
    assert.deepEqual([go.status, lastLine(go)], [0, 'GATE: GO'], go.stdout);
    assert.match(fiveLine(go), /; 5h window: none on this plan$/);
    assert.doesNotMatch(go.stdout, /5h window left/);
    assert.ok(lines(go).includes('weekly window left: 48% (resets 2026-10-16T07:00:00+00:00)'));
    const again = gate(h, usage, { env });
    assert.deepEqual([again.status, usage.requests()], [0, 1], 'the reading is kept for the minute like any other');
    assert.match(fiveLine(again), /; 5h window: none on this plan \(read \d+ s ago\)$/);
    assert.deepEqual(rowsOf(runs).map((r) => [r.five_hour_left_pct, r.five_hour_resets_at, r.weekly_left_pct, r.usage_from]), [[null, null, 48, 'live'], [null, null, 48, 'shared']]);
    assert.deepEqual(rowsOf(reads).map((r) => [r.five_hour_left_pct, r.five_hour_resets_at, r.weekly_left_pct, r.usage_from]), [[null, null, 48, 'live']]);
  });
  await withStandIns([NO_FIVE(5)], async ({ usage, h }) => {
    const r = gate(h, usage);
    assert.deepEqual([r.status, lastLine(r)], [2, 'GATE: WAIT (<10% of the weekly window left, resets 2026-10-16T07:00:00+00:00)'], 'the weekly window still holds');
  });
  await withStandIns([{ status: 200, body: { five_hour: OK(45).body.five_hour } }], async ({ usage, h }) => {
    const r = gate(h, usage);
    assert.deepEqual([r.status, lastLine(r)], [0, 'GATE: GO'], r.stdout);
    assert.ok(lines(r).includes('weekly window: none on this plan'), r.stdout);
  });
  for (const body of [{}, { five_hour: null, seven_day: null }]) {
    await withStandIns([{ status: 200, body }], async ({ usage, h }) => {
      const r = gate(h, usage);
      assert.deepEqual([r.status, lastLine(r)], [2, 'GATE: WAIT (usage unreadable: HTTP 200 with no reading (no window))'], JSON.stringify(body));
    });
  }
  await withStandIns([LIMITED], async ({ usage, h }) => {
    writeReading(h.cache, { ageS: 5 * 60, five: null, week: 48 });
    const stale = gate(h, usage);
    assert.deepEqual([stale.status, lastLine(stale)], [0, 'GATE: GO'], stale.stdout);
    assert.match(fiveLine(stale), /; 5h window: none on this plan \(from the cache, 5 min old: the endpoint said HTTPError 429, 3 tries\)$/);
    writeReading(h.cache, { ageS: 5 * 60, five: null, week: 15 });
    assert.equal(gate(h, usage).status, 2, 'no 5-hour window is no room on the weekly one');
  });
});

test('#2197 a 5-hour window that is there and spent still holds the car; a key left out reads as none', async () => {
  for (const five of [{ utilization: 100, resets_at: '2026-10-12T20:00:00+00:00' }, { resets_at: '2026-10-12T20:00:00+00:00' }]) {
    await withStandIns([{ status: 200, body: { five_hour: five, seven_day: OK().body.seven_day } }], async ({ usage, h }) => {
      const r = gate(h, usage);
      assert.deepEqual([r.status, lastLine(r)], [2, 'GATE: WAIT (<10% of the 5-hour window left)'], JSON.stringify(five));
      assert.match(usageLine(r), /5h window left: 0% \(resets 2026-10-12T20:00:00\+00:00\)$/);
    });
  }
  await withStandIns([{ status: 200, body: { seven_day: OK().body.seven_day } }], async ({ usage, h }) => {
    const out = await readUsage({ env: { HOME: h.home, GATE_USAGE_URL: usage.url, GATE_USAGE_CACHE: h.cache } });
    assert.deepEqual(out.slice(0, 2), ['none on this plan', '48% left, resets 2026-10-16T07:00:00+00:00']);
  });
});

test('#2197 train-watch shows a window the plan lacks as none, never as a read still to come', () => {
  const src = fs.readFileSync(path.join(systemRoot(), 'train/watch/train-watch'), 'utf8').split('\n');
  const said = src.find((l) => l.startsWith('window_said()'));
  assert.ok(said, 'train-watch says a window');
  const run = (call) => spawnSync('bash', ['-c', `NOW=0; DIM=; RST=; col() { :; }; bar() { :; }; span() { printf 1d; }\n${said}\n${call}`], { encoding: 'utf8' });
  assert.equal(run('echo "[$(window_said "" "" 1)][$(window_said 4 x "")]"').stdout.trim(), '[none on this plan][ 4% resets in 1d]');
  const quiet = run('window_said "" "" ""');
  assert.deepEqual([quiet.stdout, quiet.stderr], ['not read', ''], 'a window the snapshot did not carry is no bash error on the view');
});
