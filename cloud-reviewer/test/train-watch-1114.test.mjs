// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { briefLines, closeOutCell, reviewerCell, reviewsFor, statusLines } from '../../train/watch/train-status-brief.mjs';
import { codexOf, reviewsFromInputs, reviewValues } from '../../train/status/closeout-reviews.mjs';
import { diffOf } from '../../train/watch/train-railgun.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const STATUS = [
  '<!-- train-status -->',
  '**Now:** car 2, #1101, in review.',
  '',
  '| # | car | PR | version | state | last tests | Sonnet k/r/f | Gemini k/r/f | DeepSeek agentic k/r/f | rounds | PR → live |',
  '|---|---|---|---|---|---|---|---|---|---|---|',
  '| 1 | [#1100](https://x/issues/1100) A | [#1110](https://x/pull/1110) | – | ✅ merged | PASSED | 2 / 1 / 1 | 0 / 0 / 0 | 3 / 2 / 1 | 1 | – |',
  '| 2 | [#1101](https://x/issues/1101) B | [#1111](https://x/pull/1111) | – | 🚃 open | PASSED | 1 / 1 / 0 | not started | 4 / 0 / 4 | 1 | – |',
].join('\n');

const cars = (lines) => lines.filter((l) => l.startsWith('CAR\t')).map((l) => l.split('\t').slice(1).join(''));

test('#1114: the DeepSeek column reads the `DeepSeek agentic k/r/f` cells', () => {
  const lines = briefLines({ status: STATUS, subs: [], readAt: '2026-10-16T08:00:00.000Z', cols: 200, carReviewers: ['sonnet', 'gemini', 'deepseek_agentic'] });
  const header = lines.find((l) => l.startsWith('HEADER\t'));
  assert.deepEqual(cols(header).slice(1, 4), ['Sonnet', 'Gemini', 'DeepSeek'], header);
  const [one, two] = cars(lines);
  assert.deepEqual(cols(one).slice(1, 5), ['2/1/1', '0/0/0', '3/2/1', '–'], one);
  assert.deepEqual(cols(two).slice(1, 5), ['1/1/0', 'not started', '4/0/4', '–'], two);
});

const cols = (l) => l.split('│').slice(1).map((c) => c.trim());
const headerOf = (opts) => cols(briefLines({ status: STATUS, subs: [], cols: 200, ...opts }).find((l) => l.startsWith('HEADER\t')));

// protects: the car columns are the setting's reviewers in its order, never a fixed list (#421)
test('#421: the reviewer columns come from the setting, then a reviewer the comment has figures for', () => {
  assert.deepEqual(headerOf({ carReviewers: ['sonnet', 'deepseek_agentic', 'kimi_agentic'] }).slice(1, 6), ['Sonnet', 'DeepSeek', 'Kimi', 'Gemini', 'close-out'], 'Gemini is drawn: car 1 has its figure');
  const noGemini = STATUS.replace('| 0 / 0 / 0 | 3 / 2 / 1 |', '| – | 3 / 2 / 1 |');
  assert.deepEqual(cols(briefLines({ status: noGemini, cols: 200, carReviewers: ['sonnet', 'kimi_agentic'] }).find((l) => l.startsWith('HEADER\t'))).slice(1, 5), ['Sonnet', 'Kimi', 'DeepSeek', 'close-out'], 'a column of no figures is left out');
  assert.deepEqual(headerOf({ carReviewers: null }).slice(1, 5), ['Sonnet', 'Gemini', 'DeepSeek', 'close-out'], "an unreadable setting: the comment's own columns");
  assert.deepEqual(headerOf({ carReviewers: ['sonnet', 'deepseek', 'deepseek_agentic'] }).slice(1, 4), ['Sonnet', 'DeepSeek', 'DeepSeek agentic'], 'two of one model keep their full names');
  const shadow = briefLines({ status: STATUS.replace('Gemini k/r/f', 'Gemini toolless k/r/f'), cols: 200, carReviewers: ['sonnet', 'gemini', 'deepseek_agentic'] });
  assert.deepEqual(cols(shadow.find((l) => l.startsWith('HEADER\t'))).slice(1, 5), ['Sonnet', 'Gemini', 'DeepSeek', 'Gemini toolless'], "a shadow's column is its own, never taken for the setting's reviewer");
  assert.deepEqual(cols(cars(shadow)[0]).slice(1, 5), ['2/1/1', '–', '3/2/1', '0/0/0']);
});

// protects: the close-out column is every posted close-out review's kept findings on the car's PR, `–` before (#421)
test('#421: the close-out column', () => {
  const posted = (pairs) => ({ byPr: new Map(pairs) });
  assert.equal(closeOutCell({}, 1110), '–');
  assert.equal(closeOutCell({ codex: posted([[1110, '1']]), claude: posted([[1110, '0']]), deepseek: posted([[1110, '2']]) }, 1110), 'C1 A2 L0');
  assert.equal(closeOutCell({ claude: posted([[1111, '3']]) }, 1110), '–', 'a review that names another PR');
  assert.equal(closeOutCell({ claude: posted([[1110, '3']]) }, null), '–', 'a car with no PR');
  const [one, two] = cars(briefLines({ status: STATUS, subs: [], cols: 200, carReviewers: ['sonnet'], claude: { kept: '1', critical: '0', byPr: new Map([[1110, '1']]) } }));
  assert.equal(cols(one)[4], 'L1', one);
  assert.equal(cols(two)[4], '–', two);
});

test('#1114: a reviewer cell is its exact column first, else the first that starts with its name', () => {
  assert.equal(reviewerCell({ 'DeepSeek agentic': '3/2/1' }, 'DeepSeek'), '3/2/1');
  assert.equal(reviewerCell({ 'DeepSeek agentic': '3/2/1', DeepSeek: '1/1/0' }, 'DeepSeek'), '1/1/0');
  assert.equal(reviewerCell({ 'Gemini toolless': '0/0/0', 'Gemini agentic': '5/5/0' }, 'Gemini'), '0/0/0');
  assert.equal(reviewerCell({ Sonnetx: '9/9/9' }, 'Sonnet'), undefined);
  assert.equal(reviewerCell({}, 'Sonnet'), undefined);
  assert.equal(reviewerCell(undefined, 'Sonnet'), undefined);
});

const T = (hm) => `2026-11-18T${hm}:00.000Z`;
const CODEX = '### Codex train review: 2 PRs, abc1234\n\nKept findings: 3 (critical: 1) · 9s · ~$0.42\n\n| PR | gate | kept | dropped |\n|---|---|---|---|\n| #1110 | `PASS` | 2 | 0 |\n| #1111 | empty answer | 0 | 0 |\n';
const DIFF = diffOf({ number: 1110, state: 'MERGED', createdAt: T('09:00'), mergedAt: T('11:00'), files: { totalCount: 2, nodes: [{ path: 'train/a.mjs', additions: 120, deletions: 4 }, { path: 'ci/test/a.test.mjs', additions: 30, deletions: 0 }] }, commits: { totalCount: 1, nodes: [{ commit: { oid: 'c'.repeat(40) } }] } }, []);
const car = (n, o) => ({ car: n, place: n - 1099, title: `car ${n}`, depends: [], lane: null, pr: null, opened_at: null, review: null, tests: null, test_runs: [], events: [], moments: [], diff: null, ...o });
const SNAP_CARS = [
  car(1100, { state: 'merged', pr: 1110, opened_at: T('09:00'), diff: DIFF, review: { rounds: 1, verdicts: [{ round: 1, reviewer: 'sonnet', gate: 'PASS', kept: 2, real: 1, false: 1, failed: null }] }, events: [{ id: 'm', stage: 'merged', at: T('11:00'), reviewer: null, head: null, detail: null }], moments: [{ stage: 'status_in_progress', at: T('08:30') }, { stage: 'status_ready', at: T('10:30') }] }),
  car(1101, { state: 'merged', pr: 1111, opened_at: T('10:00'), moments: [{ stage: 'status_in_progress', at: T('09:30') }] }),
  car(1102, { state: 'closed' }),
];
const values = new Map(reviewValues(978, [CODEX]));
const RIDE = { closed_sub_issues: [1100, 1101, 1102], closeout_reviews: reviewsFromInputs((i) => values.get(i) ?? null, [...values.keys()]) };
const CLOSEOUT = { state: 'filed', issue: 978, steps: null };
const TRAIN = { train: 972, state: 'arrived', version: '0.7.32', go: 'x', lanes: [], heartbeat: null, cars: SNAP_CARS, closeout: CLOSEOUT, ride: RIDE };
const journal = { ok: true, read_at: T('12:00'), age_s: 0, error: null };
const SNAP = { schema: 2, closeout_reviewers: [{ name: 'codex', on: true }], status: { generated_at: T('12:00'), deployment: { versions: { main: { version: '0.7.31' } } }, trains: [TRAIN], sources: { journal } } };
const tableOf = (lines) => lines.filter((l) => /^(HEADER|CAR|CLOSED|CODEX|RAILGUN)\t/.test(l));

// protects: tw asking GitHub again, or its car table, close-out cells and railgun reading otherwise from the snapshot's ride (#1280)
test('#1280: tw makes no GitHub call, and draws from the snapshot what it drew from its own read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-1280-'));
  try {
    const log = path.join(dir, 'gh.log');
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin', 'gh'), `#!/bin/sh\necho "$*" >> '${log}'\nexit 1\n`, { mode: 0o755 });
    const file = path.join(dir, 'snapshot.json');
    fs.writeFileSync(file, JSON.stringify(SNAP));
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'train/watch/train-status-brief.mjs'), '972', '--cols', '200', '--snapshot', file], { encoding: 'utf8', env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}` } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(log), false, fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
    assert.doesNotMatch(r.stdout, /^GITHUB\t/m);

    const closed = new Set(RIDE.closed_sub_issues);
    const { table, said, failing, subs, beat } = statusLines(TRAIN, { now: T('12:00'), closed });
    const moments = { rows: SNAP_CARS.flatMap((c) => c.moments.map((m) => ({ stage: m.stage, detail: `#${c.car}`, ts: m.at }))) };
    const head = { state: 'arrived', version: '0.7.32', go: 'x' };
    const before = briefLines({ table, said, failing, subs, codex: codexOf(CODEX, 978), readAt: T('12:00'), beat, head, closeOutSteps: null, mainVersion: '0.7.31', cols: 200, diffs: new Map([[1110, DIFF]]), moments, closeoutReviewers: ['codex'] });
    assert.deepEqual(tableOf(r.stdout.trim().split('\n')), tableOf(before));
    assert.match(r.stdout, /^CLOSED\t1100 1101 1102$/m);
    assert.match(r.stdout, /^CAR\tmerged\t#1100.*│ C2 +│.*│ RG 60 l\/h +│/m);
    assert.match(r.stdout, /^CODEX\tCodex over the whole train: kept 3, of them critical 1 · \$0\.42 · incomplete: 1 of 2 briefs read; unread: #1111 · triage on #978$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a close-out review the station has not read, or could not, drawn as none posted (#1280)
test("#1280: the close-out reviews from the ride: another close-out's or an unreadable one is unread", () => {
  assert.deepEqual(reviewsFor(CLOSEOUT, RIDE.closeout_reviews).posted.codex, codexOf(CODEX, 978));
  assert.equal(reviewsFor(CLOSEOUT, RIDE.closeout_reviews).read, true);
  assert.deepEqual(reviewsFor({ ...CLOSEOUT, issue: 979 }, RIDE.closeout_reviews), { posted: { codex: null, deepseek: null, claude: null }, read: false });
  assert.equal(reviewsFor(CLOSEOUT, undefined).read, false, 'a snapshot from before #1266');
  const odd = new Map(reviewValues(978, ['### DeepSeek train review\n\nit stopped']));
  assert.equal(reviewsFor(CLOSEOUT, reviewsFromInputs((i) => odd.get(i) ?? null, [...odd.keys()])).read, false);
  assert.deepEqual([reviewsFor({ state: 'unread' }, null).read, reviewsFor({ state: 'unread' }, null, false).read, reviewsFor({ state: 'none' }, null).read], [false, true, true], 'unread is unread only once a close-out can exist');
});
