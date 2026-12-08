import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { carSide, copyEdits, holdsCopy, sideOf, SYSTEM_DOCS, TOP } from '../../lib/boundary.mjs';
import { COPY_FILE } from '../../ci/copy-integrity.mjs';
import { EXIT, sidesReport } from '../../train/touches.mjs';
import { lintMakeUp } from '../../train/plan-lint.mjs';
import { NO_LINE } from '../../train/versions.mjs';
import { planOf } from '../../train/dispatch.mjs';
import { carNoteRefusal, noteRefusal, noteWhere } from '../../train/queue-notes.mjs';
import { tagRelease } from '../../train/release-tag.mjs';
import { loadReleaseFiles } from '../../train/release-files.mjs';
import { trainRelease, writeSystemRelease } from '../../train/train-release.mjs';
import { productLabel } from '../../lib/product.mjs';

process.env.RT_VERSION_LINE = 'none';

const TREE = ['rational-trains/train/signal.mjs', 'rational-trains/VERSION', 'apps/web/src/x.js', 'docs/designs/train-lanes.md', 'docs/README.md'];
const COPY_TREE = [...TREE, COPY_FILE];
const T = 'train/0.6.5';
const LABEL = productLabel();

test('a product holding the copy has no system side: what the lists call the system is its own there', () => {
  assert.equal(COPY_FILE, 'rational-trains.copy');
  assert.deepEqual([holdsCopy(COPY_TREE), holdsCopy(TREE)], [true, false]);
  assert.deepEqual([TOP[COPY_FILE].side, TOP[COPY_FILE].planned], ['product', true]);
  for (const t of ['rational-trains/train/signal.mjs', 'rational-trains/', 'rational-trains/**', 'docs/designs/train-lanes.md', '.github/ISSUE_TEMPLATE/autopilot-train.md', 'signal.mjs']) {
    assert.equal(sideOf(t, TREE).side, 'system', t);
    const own = sideOf(t, COPY_TREE);
    assert.equal(own.side, 'product', t);
    assert.match(own.why, /, and here the product's own: the tree holds rational-trains\.copy$/, t);
  }
  assert.equal(sideOf(COPY_FILE, COPY_TREE).side, 'product');
  assert.equal(sideOf('docs/README.md', COPY_TREE).side, 'shared', 'what both sides write into still decides nothing');
  assert.equal(sideOf('no-such-file.mjs', COPY_TREE).side, null);
  assert.equal(carSide(['rational-trains/train/signal.mjs', 'apps/web/src/x.js'], TREE).side, 'both');
  assert.equal(carSide(['rational-trains/train/signal.mjs', 'apps/web/src/x.js'], COPY_TREE).side, 'product');
});

test('an edit of the copy is a touch inside it without the record; a refresh rewrites the record', () => {
  assert.deepEqual(copyEdits(['rational-trains/train/signal.mjs', 'rational-trains/ci/**', 'apps/web/src/x.js'], COPY_TREE), ['rational-trains/train/signal.mjs', 'rational-trains/ci/**']);
  assert.deepEqual(copyEdits(['rational-trains/', COPY_FILE], COPY_TREE), []);
  assert.deepEqual(copyEdits(['rational-trains/train/signal.mjs'], TREE), [], 'no copy, no edit of one');
});

test("a product's static-analysis pages are its own; the system keeps its own checks' pages", () => {
  assert.deepEqual(SYSTEM_DOCS.filter((p) => p.includes('static-analysis')), ['docs/designs/static-analysis/rt-jscpd.md', 'docs/designs/static-analysis/rt-max-lines.md']);
  for (const tool of ['', '/depcruise', '/deps', '/eslint', '/gitleaks', '/jscpd', '/knip', '/osv', '/semgrep']) assert.equal(sideOf(`docs/designs/static-analysis${tool}.md`).side, 'shared', tool);
  assert.equal(sideOf('docs/designs/static-analysis/rt-max-lines.md').side, 'system');
});

const PLAN = [
  '| # | car | depends on | touches | developer effort | status |',
  '|---|---|---|---|---|---|',
  '| 1 | #901: refresh the copy | — | `rational-trains/`, `rational-trains.copy` | high (issue) | ⏳ |',
  '| 2 | #902: a tool in the copy | — | `rational-trains/train/signal.mjs`, `docs/README.md` | high (issue) | ⏳ |',
  '| 3 | #903: a page | — | `docs/designs/release-process.md` | high (issue) | ⏳ |',
].join('\n');

test("the side check where the product holds the copy: every car takes the product's label, an edit of the copy is named", () => {
  const product = () => [LABEL, 'P2'];
  const clear = sidesReport({ plan: PLAN, files: COPY_TREE, labelsOf: product });
  assert.equal(clear.code, EXIT.clear, clear.lines.join('\n'));
  assert.ok(clear.lines.includes(`sides: #901 product: rational-trains/ (product), rational-trains.copy (product); label ${LABEL}`), clear.lines.join('\n'));
  assert.deepEqual(
    clear.lines.filter((l) => l.includes('copy-integrity')),
    ["== #902: `rational-trains/train/signal.mjs` in the product's copy of the system without `rational-trains.copy`: an edit in place, which the cloud run's copy-integrity gate fails; a refresh from the system's repository rewrites `rational-trains.copy` too"],
  );
  assert.equal(sidesReport({ plan: PLAN, files: TREE, labelsOf: product }).code, EXIT.held, 'without the record the folder is the system side');

  const system = sidesReport({ plan: PLAN, files: COPY_TREE, labelsOf: (c) => (c === 903 ? ['rational-trains'] : product()) });
  assert.equal(system.code, EXIT.held);
  assert.deepEqual(system.lines.filter((l) => l.startsWith('!!')), [`!! #903: labelled rational-trains, and this product holds the system as a copy (rational-trains.copy): there is no system side here, so it takes ${LABEL}; the system's own changes are made in its repository`]);
  const none = sidesReport({ plan: PLAN, files: COPY_TREE, labelsOf: (c) => (c === 903 ? ['P2'] : product()) });
  assert.ok(none.lines.includes(`!! #903: no side label: it takes exactly one, ${LABEL}`), none.lines.join('\n'));
  assert.equal(sidesReport({ plan: PLAN.replace('| 1 | #901', '| 0 | #900: a hole | — | `.github/ISSUE_TEMPLATE/train-close-out.md` | high | ⏳ |\n| 1 | #901'), files: COPY_TREE, labelsOf: product }).code, EXIT.clear, "a host's system file is the product's there too");
});

function makeUp(labels, files, more = {}) {
  const plan = planOf('| # | car | depends on | touches | developer effort | status |\n|---|---|---|---|---|---|\n| 1 | #901: a tool | — | `rational-trains/train/signal.mjs` | high | ⏳ |\n', 900);
  const car = { title: 'a tool', open: true, effort: 'high', size: { lines: 50 }, refused: [], labels: ['P2', ...labels], milestone: 'Phase 5', onBoard: true, status: 'Todo' };
  const head = { state: 'draft', stateWord: 'draft', kind: 'standard', kindWord: 'standard', version: '0.6.5', kindRefusal: null, shortName: 'Copy', manual: 'none', ...more.head };
  const r = lintMakeUp({ train: 900, head, whatsNew: { found: true, text: 'x' }, lanes: 3, milestone: 'Phase 5', plan, subIssues: [{ number: 901, open: true }], cars: { 901: car }, outside: {}, vehicles: [], prs: [], check: { head: 'abc', stale: [], unplaced: [], version: { main: more.main ?? '0.6.4' } }, files, ...more.f });
  return r.sections.find((s) => s.name === (more.section ?? 'The cars')).items;
}

test('a cart under RT_VERSION_LINE=none takes the next free third part, never a fourth digit (#88)', () => {
  const version = (said, line, vehicles = []) => makeUp([LABEL], COPY_TREE, { head: { kind: 'cart', kindWord: 'cart', version: said }, main: '0.7.16', f: { line, vehicles }, section: 'The train' }).find((i) => i.text.startsWith('**Version:**'));
  const held = [{ number: 902, state: 'ready', kind: 'standard', version: '0.7.17' }];
  const free = version('0.7.18', NO_LINE, held);
  assert.equal(free.level, 'ok', free.text);
  assert.doesNotMatch(free.text, /0\.7\.17\.1|fourth digit/);
  assert.equal(version('0.7.17', NO_LINE).level, 'ok');
  assert.match(version('0.7.17', NO_LINE, held).text, /is #902's too/);
  assert.equal(version('0.7.17', [0, 5]).level, 'error', 'on a train line a cart still takes a fourth digit');
});

test('the make-up where the product holds the copy: rational-trains is a label it does not take', () => {
  const held = makeUp(['rational-trains'], COPY_TREE);
  assert.deepEqual(held.map((i) => i.level), ['error']);
  assert.equal(held[0].text, `#901 (a tool): labelled \`rational-trains\`, and this product holds the system as a copy (\`rational-trains.copy\`): no system side here, it takes \`${LABEL}\``);
  assert.deepEqual(makeUp([LABEL], COPY_TREE).map((i) => i.level), ['ok']);
  assert.deepEqual(makeUp([LABEL], TREE).map((i) => i.level), ['ok', 'warn']);
  assert.deepEqual(makeUp(['rational-trains'], TREE).map((i) => i.level), ['ok']);
});

test("the queue where the product holds the copy: every car's note is the product's, none in the copy", () => {
  const refusal = (side, brought) => noteRefusal({ target: T, issue: 9, side, brought, textOf: () => '**Change:** fix\n- x\n', copy: true });
  for (const side of ['system', 'product', null]) {
    assert.equal(refusal(side, ['changelog.d/9.md']), null, String(side));
    assert.equal(refusal(side, ['rational-trains/changelog.d/9.md', 'changelog.d/9.md']), null, `${side}: a refresh's same-numbered system fragment`);
    for (const brought of [['rational-trains/changelog.d/9.md'], ['changelog.d/7.md', 'rational-trains/changelog.d/9.md']]) assert.equal(refusal(side, brought), "rational-trains/changelog.d/9.md is in the product's copy of the system (rational-trains.copy), which makes no system release here: a car's note is the product's, changelog.d/9.md, with no `**Change:**` line");
    assert.equal(refusal(side, ['changelog.d/7.md', 'rational-trains/changelog.d/8.md']), "a car into train/0.6.5 brings its note as changelog.d/9.md, and this one does not (#605); this product holds the system as a copy (rational-trains.copy), so every car's note is the product's");
  }
  const sh = (cmd) => (cmd === 'gh' ? 'rational-trains\nP2\n' : '**Change:** fix\n- x\n');
  assert.match(carNoteRefusal({ sh, target: T, issue: 9, status: [['A', 'rational-trains/changelog.d/9.md']], head: 'abc', copy: true }), /^rational-trains\/changelog\.d\/9\.md is in the product's copy/);
  assert.equal(carNoteRefusal({ sh, target: T, issue: 9, status: [['A', 'changelog.d/9.md']], head: 'abc', copy: true }), null);
  const refresh = [['M', COPY_FILE], ['A', 'rational-trains/changelog.d/9.md'], ['A', 'changelog.d/9.md']];
  assert.equal(carNoteRefusal({ sh, target: T, issue: 9, status: refresh, head: 'abc', copy: true }), null, "a refresh carrying the system's own #9 holds no product car #9 with its note");
  assert.equal(noteWhere(true), 'changelog.d/<issue>.md (#605)', "the queue's refusal of a car carrying the release files names no folder of the copy");
  assert.match(noteWhere(false), /^changelog\.d\/<issue>\.md \(#605\), a system car's in (?:rational-trains\/)?changelog\.d\/<issue>\.md \(#1747\)$/);
});

test('the queue tags no refresh of the copy, and says so once', () => {
  const at = { 'm:rational-trains/VERSION': '0.7.6\n', 'm^1:rational-trains/VERSION': '0.7.5\n' };
  const sh = (_, args) => {
    if (!(args[1] in at)) throw new Error('fatal: no such path');
    return at[args[1]];
  };
  const said = [];
  const gits = [];
  const tag = (o) => tagRelease({ sh, sha: 'm', log: (l) => said.push(l), git: (a) => (gits.push(a), ''), prefix: 'rational-trains/', ...o });
  assert.equal(tag({ copy: true }), null);
  assert.equal(tag({ copy: true, exact: false }), null);
  assert.deepEqual(gits, []);
  assert.deepEqual(said, ["== rational-trains/VERSION moves to 0.7.6 here, a refresh of the product's copy of the system (rational-trains.copy): no tag, the system's releases are tagged in its own repository"]);
  at['m^1:rational-trains/VERSION'] = '0.7.6\n';
  assert.equal(tag({ copy: true }), null);
  assert.equal(said.length, 1, 'a merge that leaves the copy as it was says nothing');
  at['m^1:rational-trains/VERSION'] = '0.7.5\n';
  assert.equal(tag({ copy: false }), 'rt-v0.7.6');
  assert.deepEqual(gits.map((a) => a[0]), ['rev-parse', 'tag', 'push']);
});

const PLUGIN = (v) => `{\n  "name": "rational-trains",\n  "version": "${v}"\n}\n`;
const RT_CHANGELOG = '# Rational Trains changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.7.5 — 2026-11-01\n\n- before\n';
const RELEASE = loadReleaseFiles({ fact: (key) => ({ versionFile: 'VERSION', versionManifest: 'none', notesChangelog: 'CHANGELOG.md', notesClient: 'none', notesGenerate: 'none' })[key] ?? null });

function copyRepo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'copy-86-')));
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  w('VERSION', '0.6.4\n');
  w('CHANGELOG.md', '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.6.4 — 2026-11-01\n\n- before\n');
  w('changelog.d/README.md', 'fragments\n');
  w(COPY_FILE, 'source o/r\ncommit abcdef1\n');
  w('rational-trains/VERSION', '0.7.5\n');
  w('rational-trains/.claude-plugin/plugin.json', PLUGIN('0.7.5'));
  w('rational-trains/CHANGELOG.md', RT_CHANGELOG);
  w('rational-trains/changelog.d/README.md', 'fragments\n');
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  g('checkout', '-qb', T);
  w('changelog.d/901.md', '- **The copy refreshed** (#901).\n');
  w('rational-trains/changelog.d/86.md', '**Change:** fix\n\n- **Copied from a train branch** (#86).\n');
  g('add', '-A');
  g('commit', '-qm', 'cars');
  g('push', '-q', 'origin', T);
  return { dir, work, g, read: (f) => fs.readFileSync(path.join(work, f), 'utf8') };
}

function release(r, extra) {
  const calls = [];
  const lines = [];
  const lowered = [];
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'gh') return 'https://github.com/o/r/pull/905\n';
    return execFileSync(cmd, args, { cwd: r.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
  const body = '**Short name:** Copy\n**Version:** 0.6.5\n\n| # | car |\n|---|---|\n| 1 | #901: x |\n';
  const cwd = process.cwd();
  process.chdir(r.work);
  try {
    const lowerImpl = (o) => (lowered.push(o), { run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] });
    const out = trainRelease({ train: 900, sh, lowerImpl, readTrainImpl: () => ({ title: 'Autopilot train: Copy', body, cars: [901] }), today: () => '2026-11-02', log: (l) => lines.push(l), release: RELEASE, prefix: 'rational-trains/', ...extra });
    return { out, calls, lines, lowered };
  } finally {
    process.chdir(cwd);
  }
}

test("the train's release where the product holds the copy makes no system release and leaves the copy as it is", () => {
  const r = copyRepo();
  try {
    const { out, calls, lines, lowered } = release(r, { copy: true });
    assert.equal(out.system, null);
    assert.deepEqual(lowered.map((o) => o.copy), [true]);
    assert.ok(lines.includes("== the system here is the product's copy (rational-trains.copy): no system release, and rational-trains/changelog.d/ is left as it is (86.md: the copy's, never this release's)"), lines.join('\n'));
    assert.deepEqual(r.g('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort(), ['CHANGELOG.md', 'VERSION', 'changelog.d/901.md']);
    assert.equal(r.read('rational-trains/VERSION'), '0.7.5\n');
    assert.equal(r.read('rational-trains/.claude-plugin/plugin.json'), PLUGIN('0.7.5'));
    assert.equal(r.read('rational-trains/CHANGELOG.md'), RT_CHANGELOG);
    assert.match(r.read('rational-trains/changelog.d/86.md'), /Copied from a train branch/);
    assert.match(r.read('CHANGELOG.md'), /## 0\.6\.5 — 2026-11-02\n\n- \*\*The copy refreshed\*\* \(#901\)\./);
    const body = calls.find((c) => c[0] === 'gh').at(-1);
    assert.doesNotMatch(body, /Rational Trains is released|tags the merge/);
    assert.equal(calls.some((c) => c[0] === 'git' && c[1] === 'tag'), false);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
  const beside = copyRepo();
  try {
    assert.equal(release(beside, { copy: false }).out.system.version, '0.7.6', 'the same tree read as the system beside a product releases it');
    assert.equal(beside.read('rational-trains/VERSION'), '0.7.6\n');
  } finally {
    fs.rmSync(beside.dir, { recursive: true, force: true });
  }
});

test('a system release asked for where the product holds the copy is refused before anything runs', () => {
  const calls = [];
  const sh = (cmd, args) => (calls.push([cmd, ...args]), '');
  for (const bump of ['minor', 'major']) {
    assert.throws(() => trainRelease({ train: 900, sh, systemBump: bump, prefix: 'rational-trains/', copy: true }), new RegExp(`^Error: --system-bump ${bump} asks for a system release, and this product holds the system as a copy \\(rational-trains\\.copy\\): the system is released in its own repository, never from the copy$`));
  }
  assert.deepEqual(calls, []);
  const touched = [];
  assert.throws(() => writeSystemRelease({ copy: true, listDir: (d) => (touched.push(d), []), writeFile: (f) => touched.push(f) }), /^Error: --system asks for a system release, and this product holds the system as a copy/);
  assert.deepEqual(touched, []);
});
