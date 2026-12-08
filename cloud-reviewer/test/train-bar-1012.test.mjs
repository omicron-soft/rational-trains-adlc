import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DOT, SHORT, barLines, carDot, fillLine, goDot, manualStage, stages, width } from '../../train/watch/train-bar.mjs';
import { briefLines, codexOf, goOf, noCarLeft, reviewsFor, snapshotBrief, snapshotHead, snapshotReviewers, statusLines, stepsOf, trainReviewsLine } from '../../train/watch/train-status-brief.mjs';
import { progressOf } from '../../train/status/progress.mjs';
import { reviewsFromInputs, reviewValues } from '../../train/status/closeout-reviews.mjs';
import { snapshotSchema, validate } from '../../lib/status-schema.mjs';
import { stepStates } from '../../train/watch/train-closeout.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const CLOSE_OUT = fs.readFileSync(path.join(root, '.github/ISSUE_TEMPLATE/train-close-out.md'), 'utf8');

const train = ({ state = 'running', version = '0.5.17.2', go = [true, true] } = {}) =>
  [`**Version:** ${version}. Reviewer Trial.`, `**State:** ${state}`, '', "## Before the start: the owner's go", '', ...go.map((t, i) => `- [${t ? 'x' : ' '}] box ${i + 1}`), '', '## Goal', ''].join('\n');
const HEAD = { state: 'running', version: '0.5.17.2' };
const cars = (...states) => states.map((state) => ({ state }));
const tick = (body, ids, how = 'x') => ids.reduce((b, id) => b.replace(new RegExp(`^- \\[ \\] \\*\\*${id}\\. `, 'm'), `- [${how}] **${id}. `), body);
const ALL = ['0', '0b', '0c', '1', '1b', '1c', '2', '2b', '3', '4', '5', '6', '7', '8'];

const said = (list) => list.map((s) => `${s.name}:${s.dots}${s.count ? ` ${s.count}` : ''}`);

test('#1012: at car 1 of 4 the bar is drawn, the close-out pending, never absent', () => {
  const list = stages({ cars: cars('open', 'todo', 'todo', 'todo'), trainBody: train(), closeOutBody: null, mainVersion: '0.5.17.1' });
  assert.deepEqual(said(list), ['go:●', 'cars:◐○○○ 0/4', 'checks:○○○', 'review:○○○', 'triage:○', 'release:○○', 'stats:○', 'retro:○', 'arrived:○', 'manual:○']);
  assert.deepEqual(barLines(list, 200), ['go ● ─ cars ◐○○○ 0/4 ─ checks ○○○ ─ review ○○○ ─ triage ○ ─ release ○○ ─ stats ○ ─ retro ○ ─ arrived ○ ─ manual ○']);
  assert.equal(goDot(train({ go: [true, false] })), DOT.doing);
  assert.equal(goDot(train({ go: [false, false] })), DOT.todo);
  assert.equal(goDot('**State:** ready\n'), DOT.unknown);
  assert.equal(goDot(null), DOT.unknown);
  assert.deepEqual(['merged', 'live', 'closed', 'open', 'running', 'running?', 'todo', ''].map(carDot), ['●', '●', '●', '◐', '◐', '◐', '○', '○']);
  const blind = stages({ cars: [], trainBody: null, closeOutBody: null, mainVersion: null });
  assert.deepEqual(said(blind).filter((s) => /^(go|cars|release|arrived):/.test(s)), ['go:?', 'cars:? 0/0', 'release:○?', 'arrived:?']);
  assert.equal(stages({ cars: [], trainBody: train(), closeOutBody: null, mainVersion: null }).find((s) => s.name === 'release').dots, '○?');
});

test('#1012: in the close-out the cars are all done and the close-out progresses', () => {
  const body = tick(tick(CLOSE_OUT, ['0', '0b', '0c', '1']), ['3'], 'x').replace(/^(- \[x\] \*\*3\. .*)$/m, '$1 not needed: no migration');
  const list = stages({ cars: cars('merged', 'merged', 'live', 'merged'), trainBody: train(), closeOutBody: body, mainVersion: '0.5.17.1' });
  assert.deepEqual(said(list), ['go:●', 'cars:●●●● 4/4', 'checks:●●●', 'review:●◐○', 'triage:○', 'release:○○', 'stats:○', 'retro:○', 'arrived:○', 'manual:⚡○📧○🔧○']);
  assert.equal(stages({ cars: [], trainBody: train(), closeOutBody: body, mainVersion: '0.5.17.2' }).find((s) => s.name === 'release').dots, '○●', '2b as its box says, main at the version');
  assert.equal(stages({ cars: [], trainBody: train({ version: '0.5.18' }), closeOutBody: tick(body, ['2b']), mainVersion: '0.5.18.0' }).find((s) => s.name === 'release').dots, '●●');
  assert.match(said(stages({ cars: [], trainBody: train(), closeOutBody: '', mainVersion: null }))[2], /^checks:\?\?\?$/);
  assert.equal(said(stages({ cars: [], trainBody: train(), closeOutBody: '', mainVersion: null })).at(-1), 'manual:?');
});

test('#1652: the phase under way is yellow for every stage', () => {
  const at = (opts) => said(stages({ cars: cars('merged', 'merged'), trainBody: train(), mainVersion: '0.5.17.1', ...opts }));
  const pick = (list, ...names) => list.filter((s) => names.some((n) => s.startsWith(`${n}:`)));
  assert.deepEqual(pick(at({ closeOutBody: null }), 'checks', 'review', 'release'), ['checks:◐○○', 'review:○○○', 'release:○○']);
  assert.deepEqual(pick(at({ closeOutBody: CLOSE_OUT }), 'checks'), ['checks:◐○○']);
  const swept = tick(CLOSE_OUT, ['0', '0b', '0c']);
  assert.deepEqual(pick(at({ closeOutBody: swept, reviewsPosted: true }), 'checks', 'review', 'triage'), ['checks:●●●', 'review:◐○○', 'triage:○']);
  const triaged = tick(CLOSE_OUT, ['0', '0b', '0c', '1', '1b', '1c', '2']);
  assert.deepEqual(pick(at({ closeOutBody: triaged }), 'triage', 'release', 'stats'), ['triage:●', 'release:◐○', 'stats:○']);
  assert.deepEqual(pick(at({ closeOutBody: tick(triaged, ['2b']) }), 'release', 'stats'), ['release:●◐', 'stats:○'], 'the release PR queued, main not there yet');
  assert.deepEqual(pick(at({ closeOutBody: tick(triaged, ['2b']), mainVersion: '0.5.17.2' }), 'release', 'stats'), ['release:●●', 'stats:◐']);
  const early = said(stages({ cars: cars('merged', 'open'), trainBody: train(), closeOutBody: tick(CLOSE_OUT, ['2']), mainVersion: '0.5.17.1', reviewsPosted: true }));
  assert.deepEqual(pick(early, 'cars', 'checks', 'review', 'release'), ['cars:●◐ 1/2', 'checks:○○○', 'review:◐○○', 'release:◐○']);
  assert.deepEqual(pick(at({ closeOutBody: tick(CLOSE_OUT, ['0']).replace(/^(- \[ \] \*\*0b\. .*)$/m, '$1 not needed') }), 'checks'), ['checks:●◐']);
  assert.deepEqual(pick(at({ closeOutBody: '', reviewsPosted: true }), 'checks', 'review'), ['checks:???', 'review:???']);
  assert.deepEqual(said(stages({ cars: cars('merged', 'todo'), trainBody: train(), closeOutBody: tick(triaged, ['2b']), mainVersion: null })).filter((s) => s.includes('◐')), []);
  for (const state of ['ready', 'draft']) {
    const idle = said(stages({ cars: cars('todo', 'todo'), trainBody: train({ state, go: [true, false] }), closeOutBody: null, mainVersion: '0.5.17.1', reviewsPosted: true }));
    assert.deepEqual(idle.filter((s) => s.includes('◐')), ['go:◐'], state);
  }
  const handed = tick(CLOSE_OUT, ALL.filter((id) => !['3', '7'].includes(id)));
  const arrived = said(stages({ cars: cars('live'), trainBody: train({ state: 'arrived' }), closeOutBody: handed, mainVersion: '0.5.17.2' }));
  assert.equal(arrived.at(-1), 'manual:🐘◐⚡●📧●🔧○');
  assert.deepEqual(arrived.slice(0, -1).filter((s) => s.includes('◐')), []);
  const gap = said(stages({ cars: cars('live'), trainBody: train({ state: 'arrived' }), closeOutBody: handed.replace(/^- \[ \] \*\*3\. .*$/m, ''), mainVersion: '0.5.17.2' }));
  assert.equal(gap.at(-1), 'manual:🐘?⚡●📧●🔧○');
  const done = said(stages({ cars: cars('live'), trainBody: train({ state: 'arrived' }), closeOutBody: tick(CLOSE_OUT, ALL), mainVersion: '0.5.17.2', reviewsPosted: true }));
  assert.deepEqual(done.filter((s) => s.includes('◐')), []);
  // The phone's widths: ◐ is one column, as ○ is, so the wrapping is the same.
  assert.equal(width('◐'), width('○'));
  const review = '### Codex train review (x): 1 PR, abc1234\n\nKept findings: 0 (critical: 0) · ~$0.10\n| #1 | x | 0 |\n';
  const brief = briefLines({ status: '', subs: [{ number: 5, title: 'A', state: 'CLOSED' }], codex: codexOf(review, 9), head: HEAD, closeOutSteps: stepStates(swept), mainVersion: '0.5.17.1', cols: 200 });
  assert.match(brief.find((l) => l.startsWith('BAR\t')), / review ◐○○ /);
  const claude = codexOf(review.replace('### Codex', '### Claude'), 9);
  const claudeOnly = briefLines({ status: '', subs: [{ number: 5, title: 'A', state: 'CLOSED' }], claude, head: HEAD, closeOutSteps: stepStates(swept), mainVersion: '0.5.17.1', cols: 200, closeoutReviewers: ['claude'] });
  assert.match(claudeOnly.find((l) => l.startsWith('BAR\t')), / review ◐○○ /, "a Claude-only close-out's posted review moves the bar (#185)");
});

test('#1012: on an arrived train every stage is done or not needed', () => {
  const body = tick(tick(CLOSE_OUT, ALL.filter((id) => id !== '5')), ['5']).replace(/^(- \[x\] \*\*5\. .*)$/m, '$1 Not needed: no template changed.');
  const list = stages({ cars: cars('live', 'live', 'live', 'live'), trainBody: train({ state: 'arrived' }), closeOutBody: body, mainVersion: '0.5.17.2' });
  for (const s of list) assert.match(s.dots.replace(/[🐘⚡📧🔧]/gu, ''), /^[●—]+$/, `${s.name}: ${s.dots}`);
  assert.equal(list.at(-1).dots, '🐘●⚡●🔧●');
  const closed = stages({ cars: [], trainBody: train({ state: 'closed' }), closeOutBody: body, mainVersion: '0.5.17.1' });
  assert.deepEqual([closed.find((s) => s.name === 'release').dots, closed.find((s) => s.name === 'arrived').dots], ['●●', '●']);
  const none = stages({ cars: [], trainBody: train({ state: 'arrived' }), closeOutBody: tick(CLOSE_OUT, ALL).replace(/^(- \[x\] \*\*(3|4|5|7)\. .*)$/gm, '$1 not needed'), mainVersion: '0.5.17.2' });
  assert.equal(none.at(-1).name, 'arrived');
});

// protects: a step the close-out says is not needed is not drawn, nor a group left empty; unknown is still drawn (#421)
test('#421: skipped steps are left out of the bar', () => {
  const skip = (body, ids) => ids.reduce((b, id) => b.replace(new RegExp(`^(- \\[ \\] \\*\\*${id}\\. .*)$`, 'm'), '$1 not needed'), body);
  const body = tick(skip(CLOSE_OUT, ['0', '1b', '1c', '6', '3', '4', '5']), ['0b', '0c', '1', '2']);
  const list = stages({ cars: cars('merged'), trainBody: train(), closeOutBody: body, mainVersion: '0.5.17.1' });
  assert.deepEqual(said(list), ['go:●', 'cars:● 1/1', 'checks:●●', 'review:●', 'triage:●', 'release:◐○', 'retro:○', 'arrived:○', 'manual:🔧○']);
  assert.ok(!said(list).join(' ').includes('—'));
  assert.deepEqual(said(stages({ cars: cars('merged'), trainBody: train(), closeOutBody: null, mainVersion: '0.5.17.1' })).slice(2, 7), ['checks:◐○○', 'review:○○○', 'triage:○', 'release:○○', 'stats:○'], 'no close-out yet: every step drawn');
});

// protects: the fill bar counts the stage line's own dots, ● 1 and ◐ a half, and fits the width (#421)
test('#421: the fill bar agrees with the dots', () => {
  const list = [{ name: 'go', dots: '●' }, { name: 'cars', dots: '●◐○?' }, { name: 'manual', dots: '🐘●⚡○' }];
  assert.equal(fillLine(list, 40), `${'█'.repeat(9)}▌${'░'.repeat(9)} 50% · 3.5 of 7 steps`);
  for (const cols of [30, 40, 120]) assert.equal(width(fillLine(list, cols)), cols);
  assert.match(fillLine([{ name: 'go', dots: '●' }], 20), /^█+ 100% · 1 of 1 steps$/);
  assert.match(fillLine([{ name: 'go', dots: '○' }], 20), /^░+ 0% · 0 of 1 steps$/);
});

test('#1012: the bar fits a narrow terminal, the names shortened before it wraps', () => {
  const list = stages({ cars: cars('merged', 'open', 'todo', 'todo'), trainBody: train(), closeOutBody: null, mainVersion: '0.5.17.1' });
  const full = barLines(list, 500)[0];
  const spaced = full.replaceAll(' ─ ', ' ');
  const short = list.map((s) => `${SHORT[s.name]} ${s.dots}${s.count ? ` ${s.count}` : ''}`).join(' ');
  const w = width;
  assert.deepEqual(barLines(list, w(full)), [full]);
  assert.deepEqual(barLines(list, w(full) - 1), [spaced], 'the long separators go first');
  assert.deepEqual(barLines(list, w(spaced) - 1), [short], 'then the names');
  assert.match(short, /^go ● car ●◐○○ 1\/4 chk ○○○ rev ○○○ tri ○ rel ○○ sts ○ ret ○ arr ○ man ○$/);
  // The phone: 40 columns, the view's indent taken off.
  for (const cols of [w(short) - 1, 50, 39, 30, 20]) {
    const lines = barLines(list, cols);
    assert.ok(lines.length > 1, `${cols}: wrapped`);
    for (const l of lines) assert.ok(w(l) <= cols, `${cols}: "${l}" is ${w(l)} wide`);
    assert.equal(lines.join(' '), short, `${cols}: the short bar, split between stages`);
  }
  assert.deepEqual(barLines(list, 39), ['go ● car ●◐○○ 1/4 chk ○○○ rev ○○○ tri ○', 'rel ○○ sts ○ ret ○ arr ○ man ○']);
  // An icon is counted two columns wide, as a terminal draws it.
  assert.equal(width('🐘○⚡○'), 6);
  const nine = stages({ cars: cars('merged', 'merged', 'merged', 'merged', 'merged', 'merged', 'open', 'todo', 'todo'), trainBody: train(), closeOutBody: null, mainVersion: '0.5.17.1' });
  assert.deepEqual(barLines(nine, 39), ['go ● car ●●●●●●◐○○ 6/9 chk ○○○ rev ○○○', 'tri ○ rel ○○ sts ○ ret ○ arr ○ man ○']);
  // The hand steps are two columns each, so a full `manual` is what pushes a narrow bar onto its own line.
  const hands = [{ name: 'manual', dots: '🐘○⚡○📧○🔧○' }];
  assert.equal(width(barLines(hands, 39)[0]), 19);
  assert.deepEqual(barLines([{ name: 'cars', dots: '●'.repeat(30), count: '30/30' }, { name: 'go', dots: '●' }], 10), [`car ${'●'.repeat(30)} 30/30`, 'go ●']);
});

test('#1012: the brief carries the bar, aligned columns and DeepSeek over the train', () => {
  const STATUS = [
    '<!-- train-status -->',
    '**Now:** car 1, #986, in review.',
    '',
    '| # | car | PR | version | state | last tests | Sonnet k/r/f | Gemini k/r/f | DeepSeek k/r/f | rounds | PR → live |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    '| 1 | [#986](https://x/issues/986) A | [#1021](https://x/pull/1021) | – | 🚃 open | PASSED | 1 / 1 / 0 | not started | 0 / 0 / 0 | 1 | – |',
    '| 2 | [#987](https://x/issues/987) B | – | – | ⏳ | – | – | – | – | – | – |',
  ].join('\n');
  const lines = briefLines({ status: STATUS, subs: [], readAt: '2026-10-15T08:00:00.000Z', head: HEAD, closeOutSteps: null, mainVersion: '0.5.17.1', cols: 39, carReviewers: ['sonnet', 'gemini', 'deepseek'] });
  const rows = lines.filter((l) => /^(HEADER|CAR)\t/.test(l)).map((l) => l.split('\t').slice(1).join(''));
  const bars = (l) => [...l].map((c, i) => (c === '│' ? i : -1)).filter((i) => i >= 0);
  assert.equal(new Set(rows.map((r) => JSON.stringify(bars(r.replace(/^(open|todo|running\??)/, ''))))).size, 1, rows.join('\n'));
  assert.match(rows[1], /│not started│0\/0\/0 {3}│/, 'a narrow pane closes up the padding (#774)');
  const bar = lines.filter((l) => l.startsWith('BAR\t')).map((l) => l.slice(4));
  assert.deepEqual(bar, ['go ● car ◐○ 0/2 chk ○○○ rev ○○○ tri ○', 'rel ○○ sts ○ ret ○ arr ○ man ○', '█▊░░░░░░░░░░░░░░░░ 9% · 1.5 of 16 steps']);
  assert.ok(lines.indexOf(`BAR\t${bar[0]}`) > lines.findIndex((l) => l.startsWith('CODEX\t')), 'after the table it is drawn from');
  const closed = briefLines({ status: STATUS, subs: [{ number: 986, title: 'A', state: 'CLOSED' }], head: HEAD, cols: 200 });
  assert.match(closed.find((l) => l.startsWith('BAR\t')), / cars ●○ 1\/2 /);
  const TWO = { on: ['codex', 'deepseek'] };
  assert.equal(trainReviewsLine({}, TWO), 'Codex over the whole train: – (it reads the train once, at the close-out) · DeepSeek over the whole train: – (it reads the train once, at the close-out)');
  const review = (who, kept, cost) => `### ${who} train review (x): 4 PRs, abc1234\n\nKept findings: ${kept} (critical: 1) · dropped by the quote gate: 0 · 9s · tokens 1 in (0 cached), 1 out · ~$${cost}\n| #1021 | x | 2 |\n`;
  const codex = codexOf(review('Codex', 3, '2.10'), 1030);
  const deepseek = codexOf(review('DeepSeek', 2, '0.31'), 1030);
  assert.equal(trainReviewsLine({ codex, deepseek }, TWO),'Codex over the whole train: kept 3, of them critical 1 · $2.10 · DeepSeek over the whole train: kept 2, of them critical 1 · $0.31 · triage on #1030');
  assert.equal(trainReviewsLine({ codex }, TWO),'Codex over the whole train: kept 3, of them critical 1 · $2.10 · DeepSeek over the whole train: – (it reads the train once, at the close-out) · triage on #1030');
  assert.equal(trainReviewsLine({ deepseek }, TWO),'Codex over the whole train: – (it reads the train once, at the close-out) · DeepSeek over the whole train: kept 2, of them critical 1 · $0.31 · triage on #1030');
  assert.match(briefLines({ status: STATUS, codex, deepseek }).find((l) => l.startsWith('CODEX\t')), /DeepSeek over the whole train: kept 2/);
});

test("#1012: train-watch's width falls back to 80", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-1012-'));
  try {
    const text = fs.readFileSync(path.join(systemRoot(), 'train/watch/train-watch'), 'utf8');
    const src = text.split('\n');
    const fn = [/^term_dim\(\) \{\n[\s\S]*?\n\}$/m.exec(text)?.[0], src.find((l) => l.startsWith('term_cols()'))];
    assert.ok(fn.every(Boolean), 'train-watch defines term_dim and term_cols');
    assert.equal(src.filter((l) => /\$\(tput cols\)/.test(l) && !/seq 1/.test(l)).length, 0, 'every width for the bar goes through term_cols');
    const { COLUMNS, LINES, ...env } = process.env;
    // detached: no terminal of its own, so tput's answer is the one left
    const said = (out) => {
      fs.writeFileSync(path.join(dir, 'tput'), `#!/bin/sh\nprintf '%s' '${out}'\n`, { mode: 0o755 });
      const child = spawn('bash', ['-c', `${fn.join('\n')}\nterm_cols`], { detached: true, env: { ...env, PATH: `${dir}:${process.env.PATH}` } });
      let got = '';
      child.stdout.on('data', (d) => (got += d));
      return new Promise((resolve) => child.on('close', () => resolve(got.trim())));
    };
    const answers = [];
    for (const out of ['40', '', 'x', '0', '1']) answers.push(await said(out));
    assert.deepEqual(answers, ['40', '80', '80', '80', '80']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1012: manual is one stage, under the tokens, in the table’s colours', () => {
  const steps = (o) => ({ 3: 'open', 4: 'skipped', 5: 'skipped', 7: 'done', ...o });
  assert.equal(manualStage(null).dots, DOT.todo, 'no close-out issue yet: nothing is known');
  assert.equal(manualStage(steps()).dots, '🐘○🔧●');
  assert.equal(manualStage(steps({ 3: 'skipped', 7: 'skipped' })), null, 'a train that needs none has no stage');
  assert.equal(manualStage(Object.fromEntries(['3', '4', '5', '7'].map((id) => [id, 'missing']))).dots, DOT.unknown);

  const src = fs.readFileSync(path.join(systemRoot(), 'train/watch/train-watch'), 'utf8');
  const lines = src.split('\n');
  const at = (re) => lines.findIndex((l) => re.test(l));
  const bar = at(/for ROW in "\$\{BAR_ROWS\[@\]\}"/);
  const drawn = lines.slice(at(/^compose\(\) \{/), bar).filter((l) => /printf 'LINE\\t/.test(l));
  assert.match(drawn.at(-1), /tokens/, 'the bar is drawn right under the tokens (#730)');
  assert.ok(bar < at(/for ROW in "\$\{CAR_ROWS\[@\]\}"/) && bar < at(/\$\{CODEXLINE\}/), 'above the car table and the reviews');
  assert.equal(lines.filter((l) => /for ROW in "\$\{BAR_ROWS\[@\]\}"/.test(l)).length, 1, 'drawn once');

  const fn = lines.find((l) => l.startsWith('paint_bar()'));
  assert.ok(fn, 'train-watch defines paint_bar');
  const run = (line) =>
    spawnSync('bash', ['-c', `E=$'\\e'; RST="$E[0m"; DIM="$E[2m"; GRN="$E[32m"; YEL="$E[33m"; RED="$E[31m"\n${fn}\npaint_bar <<<${JSON.stringify(line)}`], { encoding: 'utf8' }).stdout;
  const painted = run('go ● car ●◐○ 1/3 man 🐘— arr ?');
  assert.match(painted, /\x1b\[32m●\x1b\[0m/, '● is green');
  assert.match(painted, /\x1b\[33m◐\x1b\[0m/, '◐ is yellow');
  assert.match(painted, /\x1b\[2m○\x1b\[0m/, '○ is dim');
  assert.match(painted, /\x1b\[2m—\x1b\[0m/, '— is dim');
  assert.match(painted, /\x1b\[31m\?\x1b\[0m/, '? is red');
  assert.equal(painted.replace(/\x1b\[[0-9;]*m/g, '').trim(), 'go ● car ●◐○ 1/3 man 🐘— arr ?');
});

test('#1857: the bar and the reviewers from the snapshot', () => {
  const snap = { trains: [{ train: 7, state: 'running', version: '0.5.17.2' }, { train: 8, state: 'draft', version: null }], closeout_reviewers: [{ name: 'codex', on: true }, { name: 'deepseek', on: false }] };
  assert.deepEqual(snapshotHead(snap, 7), HEAD);
  assert.equal(snapshotHead(snap, 9), null);
  assert.deepEqual([goOf(HEAD), goOf(snapshotHead(snap, 8)), goOf({ state: 'arrived' }), goOf(null)], [DOT.done, DOT.todo, DOT.done, DOT.unknown]);
  const fromBody = said(stages({ cars: cars('merged', 'open'), trainBody: train(), closeOutBody: CLOSE_OUT, mainVersion: '0.5.17.1' }));
  const fromSnapshot = said(stages({ cars: cars('merged', 'open'), head: HEAD, go: goOf(HEAD), steps: stepStates(CLOSE_OUT), mainVersion: '0.5.17.1' }));
  assert.deepEqual(fromSnapshot, fromBody, 'the same road');
  assert.deepEqual(snapshotReviewers(snap), ['codex']);
  assert.deepEqual(snapshotReviewers({ closeout_reviewers: null }), ['codex', 'deepseek', 'claude'], 'unreadable: every one on, as before #1705');
  assert.deepEqual(snapshotReviewers(null), ['codex', 'deepseek', 'claude']);
});

test('#2060: the go from the snapshot\'s boxes, not from ready', () => {
  const snap = { trains: [{ train: 9, state: 'ready', version: '0.5.41', go: 'x-' }] };
  assert.deepEqual(snapshotHead(snap, 9), { state: 'ready', version: '0.5.41', go: 'x-' });
  const ready = (go) => goOf({ state: 'ready', go });
  assert.deepEqual([ready('x-'), ready('xx'), ready('--'), ready('no box'), ready('no section'), ready(undefined)], [DOT.doing, DOT.done, DOT.todo, DOT.unknown, DOT.unknown, DOT.unknown]);
  assert.deepEqual([goOf({ state: 'draft' }), goOf({ state: 'running' })], [DOT.todo, DOT.done], 'no value: as before for a draft and a started train');
});

const NOW_1323 = '2026-11-18T12:00:00.000Z';
const BEFORE = (min) => new Date(Date.parse(NOW_1323) - min * 60_000).toISOString();
const snapCar = (car, state, { pr = null, opened = null } = {}) => ({ car, place: car, title: `Car ${car}`, depends: [], state, lane: null, pr, opened_at: opened, review: null, tests: null, test_runs: [], events: [], moments: [], size: { said: null, max_code_lines: null }, hand_back: null });
const beatHolding = (cars, order = []) => ({ at: BEFORE(1), line: 'x', account: null, load: null, order, in_progress: cars.map((car) => ({ car, lane: '1', status: null, since: BEFORE(5) })) });
const notNeeded = (body, ids) => ids.reduce((b, id) => b.replace(new RegExp(`^(- \\[x\\] \\*\\*${id}\\. .*)$`, 'm'), '$1 not needed'), body);
const filed = (issue, ids, skipped = []) => ({ state: 'filed', issue, steps: stepStates(notNeeded(tick(tick(CLOSE_OUT, ids), skipped), skipped)) });
const posted = (issue) => {
  const values = new Map(reviewValues(issue, ['### Codex train review: 1 PR, abc1234\n\nKept findings: 1 (critical: 0) · ~$0.10\n| #1 | x | 1 |\n']));
  return reviewsFromInputs((i) => values.get(i) ?? null, [...values.keys()]);
};
const snapTrain = (train, { state = 'running', version = '0.7.32', go = 'xx', cars: list, heartbeat = null, closeout = null, closed = [], reviews = null }) => ({ train, state, version, kind: null, short_name: 'T', go, lanes: [], heartbeat, critical_path: [], cars: list, manual: null, closeout, gate: null, ride: { closed_sub_issues: closed, closeout_reviews: reviews } });
const snapOf = (t, main) => ({ closeout_reviewers: [{ name: 'codex', on: true }], status: { generated_at: NOW_1323, deployment: { versions: { main: { version: main } } }, sources: { journal: { ok: true, read_at: NOW_1323 } }, trains: [{ ...t, progress: progressOf(t, { mainVersion: main, now: NOW_1323 }) }] } });
const barOf = (lines) => lines.filter((l) => l.startsWith('BAR\t')).map((l) => l.slice(4));

/** tw's bar as it was drawn before #1323: its own car rows through stages(), from what its main read. */
function ownBar(snap) {
  const t = snap.status.trains[0];
  const closed = new Set(t.ride.closed_sub_issues);
  const carsDone = noCarLeft(t.cars, closed);
  const { posted: reviews } = reviewsFor(t.closeout, t.ride.closeout_reviews, carsDone);
  const { table, said, failing, subs, beat } = statusLines(t, { now: NOW_1323, closed });
  const head = { state: t.state, version: t.version, go: t.go };
  return barOf(briefLines({ table, said, failing, subs, ...reviews, readAt: NOW_1323, beat, head, closeOutSteps: stepsOf(t.closeout, carsDone), mainVersion: snap.status.deployment.versions.main.version, cols: 200 }));
}

const STATES_1323 = {
  forming: snapOf(snapTrain(1, { state: 'draft', go: 'x-', cars: [snapCar(11, 'planned'), snapCar(12, 'planned')] }), '0.7.31'),
  // The conductor's order (13 before 12), the PR openings after it, a PR under review, a car only the beat holds, a car closed by hand.
  running: snapOf(snapTrain(2, { cars: [snapCar(11, 'merged', { pr: 101, opened: BEFORE(90) }), snapCar(12, 'review', { pr: 102, opened: BEFORE(30) }), snapCar(13, 'working'), snapCar(14, 'closed'), snapCar(15, 'ready', { pr: 105, opened: BEFORE(60) })], heartbeat: beatHolding([13], [13, 12]), closeout: { state: 'none', issue: null, steps: null }, closed: [14] }), '0.7.31'),
  reviewed: snapOf(snapTrain(3, { cars: [snapCar(11, 'merged', { pr: 101, opened: BEFORE(90) })], closeout: filed(990, ['0', '0b', '0c', '1', '1c', '2']), reviews: posted(990) }), '0.7.31'),
  arrived: snapOf(snapTrain(4, { state: 'arrived', cars: [snapCar(11, 'merged', { pr: 101, opened: BEFORE(90) })], closeout: filed(990, ['0', '0b', '0c', '1', '1b', '1c', '2', '2b', '6', '8'], ['4', '5']) }), '0.7.32'),
  unread: snapOf(snapTrain(5, { cars: [snapCar(11, 'merged', { pr: 101, opened: BEFORE(90) }), snapCar(12, 'planned')], closeout: { state: 'unread', issue: null, steps: null }, closed: [12] }), '0.7.31'),
};

// protects: tw's bar and the snapshot's progress (which the Factory Center draws) disagreeing on any train state (#1323)
test("#1323 parity: on every state the snapshot's progress draws the bar tw counted from its own rows", () => {
  for (const [name, snap] of Object.entries(STATES_1323)) {
    const p = snap.status.trains[0].progress;
    const drawn = barOf(snapshotBrief(snap, snap.status.trains[0].train, { readAt: NOW_1323, cols: 200 }));
    assert.deepEqual(drawn, ownBar(snap), name);
    assert.match(drawn.at(-1), new RegExp(` ${p.pct}% · ${p.done} of ${p.of} steps$`), name);
    assert.deepEqual(validate(p, snapshotSchema().$defs.progress, snapshotSchema()), [], name);
  }
  const of = (name) => Object.fromEntries(STATES_1323[name].status.trains[0].progress.stages.map((s) => [s.name, s]));
  assert.deepEqual([of('forming').go.dots, of('forming').cars.dots, STATES_1323.forming.status.trains[0].progress.current], ['◐', '○○', 'go']);
  assert.deepEqual([of('running').cars.dots, of('running').cars.count], ['◐◐●◐●', '2/5'], "13 and 12 in the conductor's order, then 11 and 15 by PR opening; 13 held by the beat, 14 closed by hand");
  assert.equal(of('running').checks.dots, '○○○', 'no close-out filed: its steps to come');
  assert.deepEqual([of('reviewed').review.dots, of('reviewed').release.dots], ['●◐●', '◐○'], 'a posted review, and triage complete: release under way');
  assert.deepEqual([of('arrived').release.dots, of('arrived').manual.dots, of('arrived').manual.icons], ['●●', '◐○', ['🐘', '🔧']]);
  assert.equal(of('unread').checks.dots, '???', 'the last car closed by hand: the close-out may be filed, unread is ?');
  const before = snapTrain(5, { cars: [snapCar(11, 'merged'), snapCar(12, 'review', { pr: 102, opened: BEFORE(5) })], closeout: { state: 'unread', issue: null, steps: null } });
  assert.equal(progressOf(before, { mainVersion: null, now: NOW_1323 }).stages.find((s) => s.name === 'checks').dots, '○○○', 'a car left: no close-out yet');
  const done = progressOf(snapTrain(6, { state: 'arrived', cars: [snapCar(11, 'merged', { pr: 101, opened: BEFORE(90) })], closeout: filed(990, ALL) }), { mainVersion: '0.7.32', now: NOW_1323 });
  assert.deepEqual([done.pct, done.current, done.stages.at(-1).icons.length], [100, null, 4], 'every stage done, the manual icons no step: none under way');
  const unversioned = progressOf(snapTrain(7, { version: 'next', cars: [] }), { mainVersion: '0.7.31', now: NOW_1323 });
  assert.equal(unversioned.stages.find((s) => s.name === 'release').dots, '○?', "a version that is none: main's dot not read, never a throw that loses the write");
});

// protects: train #1196 on 2026-11-18, 30 of 37 in tw and 28.5 in the Dispatcher (#1323)
test('#1323 #1196: main at the version, a Codex review posted, checks under way: 30 of 37, 81%, in both', () => {
  const list = Array.from({ length: 23 }, (_, i) => snapCar(100 + i, 'merged', { pr: 200 + i, opened: BEFORE(300 - i) }));
  const snap = snapOf(snapTrain(1196, { version: '0.7.31', go: 'xxx', cars: list, closeout: filed(1300, ['0', '0b', '1', '1b'], ['3', '4', '5']), reviews: posted(1300) }), '0.7.31');
  const p = snap.status.trains[0].progress;
  assert.deepEqual([p.done, p.of, p.pct, p.current], [30, 37, 81, 'checks']);
  const drawn = barOf(snapshotBrief(snap, 1196, { readAt: NOW_1323, cols: 200 }));
  assert.deepEqual(drawn, ownBar(snap));
  assert.match(drawn.at(-1), / 81% · 30 of 37 steps$/);
  assert.match(drawn[0], / checks ●●◐ ─ review ●●◐ ─ triage ○ ─ release ○● /);
});
