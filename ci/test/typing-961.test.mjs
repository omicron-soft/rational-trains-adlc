// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { productRoot, SYSTEM_FOLDER, systemPrefix } from '../../lib/system-root.mjs';

import {
  ALLOWLIST_FILE,
  brief,
  buildContext,
  checkDirective,
  CONTEXT_FILE,
  filesAt,
  isSourcePath,
  isTypeChecked,
  judge,
  parseAllowlist,
  parseBatch,
  readAllowlist,
  readContext,
  shareOf,
  sourceFiles,
  SUMMARY_FILES,
  typingLines,
} from '../typing.mjs';
import { renderReport, summarise, summaryLines } from '../report.mjs';
import { product, REPO_ROOT } from '../../lib/product.mjs';
import { notHeld, readProduct } from './fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const TYPING = path.join(here, '..', 'typing.mjs');
const REPORT = path.join(here, '..', 'report.mjs');

const made = [];
function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}

const CHECKED = '// @ts-check\nexport const a = 1;\n';
const PLAIN = 'export const a = 1;\n';

const filesOf = (map) => Object.entries(map).map(([file, checked]) => ({ file, checked })).sort((a, b) => (a.file < b.file ? -1 : 1));
const contextOf = ({ checked, total, changed = [], ref = 'origin/train/0.5.22' }) => ({
  version: 1,
  base: { ref, mergeBase: 'abc1234def' },
  share: shareOf(Array.from({ length: total }, (_, i) => ({ checked: i < checked.length }))),
  checked,
  changed,
});

test('the directive, read as tsc reads the leading comments', () => {
  const directive = (text) => checkDirective(text);
  assert.equal(directive('/* a */ // @ts-check\nexport {};\n'), true);
  assert.equal(directive('/*\n * notes\n */ // @ts-check\nexport {};\n'), true);
  assert.equal(directive('/* a */ /* b */\n// @ts-nocheck\n'), false);
  assert.equal(directive('// @TS-CHECK\nexport {};\n'), true);
  assert.equal(directive('// @ts-check: on\nexport {};\n'), true);
  assert.equal(directive('// @ts-check-x\nexport {};\n'), null);
  assert.equal(directive('/* a */ export const a = 1; // @ts-check\n'), null);
  assert.equal(directive('/* never closed\n// @ts-check\n'), null);
  assert.equal(directive('#!/usr/bin/env node\r\n// @ts-check\r\nexport {};\r\n'), true);
  assert.equal(directive(''), null);
  assert.equal(isTypeChecked('a.js', '/* a */ // @ts-check\n'), true);
});

test('a source file is the same one walked and named', () => {
  const dir = scratch('typing-walk-');
  write(dir, {
    'src/a.js': CHECKED,
    'src/b.jsx': PLAIN,
    'src/c.ts': PLAIN,
    'src/d.tsx': '// @ts-nocheck\nexport {};\n',
    'src/types.d.ts': PLAIN,
    'src/test/x.js': PLAIN,
    'src/pages/test/kept.js': PLAIN,
    'src/pages/a.test.js': PLAIN,
    'src/pages/a.spec.jsx': PLAIN,
    'src/node_modules/m.js': PLAIN,
    'src/content/notes.json': '{}',
    'src/styles.css': '',
  });
  const files = sourceFiles(path.join(dir, 'src'));
  assert.deepEqual(files, [
    { file: 'src/a.js', checked: true },
    { file: 'src/b.jsx', checked: false },
    { file: 'src/c.ts', checked: true },
    { file: 'src/d.tsx', checked: false },
    { file: 'src/pages/test/kept.js', checked: false },
  ]);
  for (const rel of ['a.js', 'b.jsx', 'c.ts', 'd.tsx', 'pages/test/kept.js']) assert.equal(isSourcePath(rel), true, rel);
  for (const rel of ['types.d.ts', 'test/x.js', 'pages/a.test.js', 'pages/a.spec.jsx', 'node_modules/m.js', 'content/notes.json', 'styles.css']) assert.equal(isSourcePath(rel), false, rel);
  assert.deepEqual(shareOf(files), { checked: 2, total: 5, pct: 40 });
  assert.equal(shareOf([]), null);
  assert.equal(sourceFiles(path.join(dir, 'missing')), null);
});

test('the context: the base at the merge base, and the source files this branch changed', () => {
  const repo = scratch('typing-git-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const catFile = (shas) => parseBatch(execFileSync('git', ['cat-file', '--batch'], { cwd: repo, input: shas.length ? `${shas.join('\n')}\n` : '' }));
  git(['init', '-q', '-b', 'main']);
  write(repo, {
    'app/src/checked.js': CHECKED,
    'app/src/plain.js': PLAIN,
    'app/src/gone.js': CHECKED,
    'app/src/typed.ts': PLAIN,
    'app/src/test/t.js': PLAIN,
    'app/src/a.test.js': PLAIN,
    'app/vite.config.mjs': PLAIN,
    'other/src/x.js': PLAIN,
    'app/src/émoji ü.js': '// @ts-check\nexport const s = "ü✓";\n',
  });
  fs.symlinkSync('plain.js', path.join(repo, 'app/src/link.js'));
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
  const mergeBase = git(['rev-parse', 'HEAD']);
  write(repo, { 'app/src/new.js': PLAIN, 'app/src/test/t2.js': PLAIN, 'app/vite.config.mjs': '// changed\n' });
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'car']);
  write(repo, { 'app/src/plain.js': `${PLAIN}// edited\n`, 'app/src/untracked.jsx': CHECKED, 'other/src/y.js': PLAIN });
  fs.rmSync(path.join(repo, 'app/src/gone.js'));

  assert.deepEqual(filesAt({ commit: mergeBase, appDir: 'app', git, catFile }), [
    { file: 'src/checked.js', checked: true },
    { file: 'src/gone.js', checked: true },
    { file: 'src/plain.js', checked: false },
    { file: 'src/typed.ts', checked: true },
    { file: 'src/émoji ü.js', checked: true },
  ]);
  const context = buildContext({ flagContext: { base: { ref: 'origin/main', mergeBase } }, appDir: 'app', git, catFile });
  assert.deepEqual(context, {
    version: 1,
    base: { ref: 'origin/main', mergeBase },
    share: { checked: 4, total: 5, pct: 80 },
    checked: ['src/checked.js', 'src/gone.js', 'src/typed.ts', 'src/émoji ü.js'],
    changed: ['src/new.js', 'src/plain.js', 'src/untracked.jsx'],
  });
  assert.deepEqual(buildContext({ flagContext: { base: { error: 'no PR' } }, appDir: 'app', git, catFile }), { version: 1, error: 'no merge base to compare with (no PR)' });
  assert.deepEqual(buildContext({ flagContext: null, appDir: 'app', git, catFile }), { version: 1, error: 'no merge base to compare with' });
  assert.match(buildContext({ flagContext: { base: { mergeBase: 'not-a-commit' } }, appDir: 'app', git, catFile }).error, /\S/);
  assert.throws(() => parseBatch(Buffer.from('0123abc missing\n')), /git cat-file: 0123abc missing/);

  // Judged against this tree: plain.js and new.js changed unchecked; the share fell (4/5 → 4/6 with gone.js out).
  const t = judge({ files: sourceFiles(path.join(repo, 'app/src')), context, allowlist: { files: {} } });
  assert.deepEqual([t.state, t.failed, t.fell, t.unchecked, t.lost], ['judged', true, true, ['src/new.js', 'src/plain.js'], ['src/gone.js']]);
});

test('the verdict: the share against the base, and the changed files', () => {
  const ok = judge({ files: filesOf({ 'src/a.js': true, 'src/b.js': false, 'src/c.js': true }), context: contextOf({ checked: ['src/a.js', 'src/c.js'], total: 3, changed: ['src/a.js'] }), allowlist: { files: {} } });
  assert.deepEqual([ok.state, ok.failed, ok.fell, ok.unchecked, ok.changed], ['judged', false, false, [], 1]);
  assert.deepEqual(typingLines(ok), ['== typing ratchet passed: 2 of 3 (66.7%) type-checked, origin/train/0.5.22 2 of 3 (66.7%); 1 changed source file']);

  const unchecked = judge({ files: filesOf({ 'src/a.js': true, 'src/b.js': false }), context: contextOf({ checked: ['src/a.js'], total: 2, changed: ['src/b.js'] }), allowlist: { files: {} } });
  assert.deepEqual([unchecked.failed, unchecked.fell, unchecked.unchecked], [true, false, ['src/b.js']]);
  assert.match(typingLines(unchecked, { appDir: 'apps/web' }).join('\n'), /!! typing: src\/b\.js changed and is not type-checked: add `\/\/ @ts-check` as its first line, or name it in apps\/web\/typecheck-allowlist\.json with the reason/);

  const reason = 'reads the holding as data.js extends it (#1075)';
  const allowed = judge({ files: filesOf({ 'src/a.js': true, 'src/b.js': false }), context: contextOf({ checked: ['src/a.js'], total: 2, changed: ['src/b.js'] }), allowlist: { files: { 'src/b.js': reason } } });
  assert.deepEqual([allowed.failed, allowed.unchecked, allowed.allowed], [false, [], [{ file: 'src/b.js', reason }]]);
  assert.ok(typingLines(allowed).includes(`   allowed, not type-checked: src/b.js (${reason})`));

  // A fall that the rounded figures hide: 91 of 470 against 90 of 464, both 19.4%.
  const many = (checked, total) => Array.from({ length: total }, (_, i) => ({ file: `src/f${String(i).padStart(3, '0')}.js`, checked: i < checked }));
  const base = { version: 1, base: { ref: 'origin/main', mergeBase: 'abc' }, share: { checked: 90, total: 464, pct: 19.4 }, checked: many(90, 464).filter((f) => f.checked).map((f) => f.file), changed: [] };
  const fell = judge({ files: many(91, 470), context: base, allowlist: { files: {} } });
  assert.deepEqual([fell.share.pct, fell.failed, fell.fell], [19.4, true, true]);
  assert.match(typingLines(fell).join('\n'), /the share fell below origin\/main's \(91\/470 against 90\/464\)/);
  assert.equal(judge({ files: many(92, 470), context: base, allowlist: { files: {} } }).failed, false);

  const removed = judge({ files: filesOf({ 'src/a.js': true, 'src/b.js': false }), context: contextOf({ checked: ['src/a.js', 'src/gone.js'], total: 3 }), allowlist: { files: {} } });
  assert.deepEqual([removed.failed, removed.fell, removed.lost], [true, true, ['src/gone.js']]);
  assert.ok(typingLines(removed).some((l) => l.includes('type-checked on origin/train/0.5.22, not here: src/gone.js')));

  const untouched = judge({ files: filesOf({ 'src/a.js': true, 'src/b.js': false, 'src/c.js': true }), context: contextOf({ checked: ['src/a.js'], total: 3, changed: ['src/c.js'] }), allowlist: { files: {} } });
  assert.deepEqual([untouched.failed, untouched.fell], [false, false]);

  const stale = judge({ files: filesOf({ 'src/a.js': true }), context: contextOf({ checked: ['src/a.js'], total: 1 }), allowlist: { files: { 'src/a.js': reason, 'src/old.js': reason } } });
  assert.deepEqual([stale.failed, stale.stale], [false, [{ file: 'src/a.js', why: 'type-checked now' }, { file: 'src/old.js', why: 'no such source file' }]]);
  assert.ok(typingLines(stale).includes('   the allowlist can lose: src/a.js (type-checked now), src/old.js (no such source file)'));
});

test('a failed judgement always has its reason', () => {
  const fell = judge({ files: filesOf({ 'src/a.js': true, 'src/b.js': false }), context: contextOf({ checked: ['src/a.js', 'src/gone.js'], total: 3 }), allowlist: { files: {} } });
  assert.equal(fell.reason, 'the share fell from 2 of 3 (66.7%) on origin/train/0.5.22 to 1 of 2 (50%)');
  const unchecked = judge({ files: filesOf({ 'src/a.js': true, 'src/b.js': false, 'src/c.js': false }), context: contextOf({ checked: ['src/a.js'], total: 3, changed: ['src/c.js', 'src/b.js'] }), allowlist: { files: {} } });
  assert.equal(unchecked.reason, 'changed and not type-checked: src/b.js, src/c.js');
  const both = judge({ files: filesOf({ 'src/b.js': false }), context: contextOf({ checked: ['src/a.js'], total: 2, changed: ['src/b.js'] }), allowlist: { files: {} } });
  assert.match(both.reason, /^the share fell from .+; changed and not type-checked: src\/b\.js$/);
  const many = Array.from({ length: SUMMARY_FILES + 2 }, (_, i) => `src/u${String(i).padStart(2, '0')}.js`);
  const long = judge({ files: filesOf(Object.fromEntries(many.map((f) => [f, false]))), context: contextOf({ checked: [], total: many.length, changed: many }), allowlist: { files: {} } });
  assert.match(long.reason, / and 2 more$/);
  for (const t of [fell, unchecked, both, long]) assert.ok(t.failed && t.reason.length > 0);
  const passed = judge({ files: filesOf({ 'src/a.js': true }), context: contextOf({ checked: ['src/a.js'], total: 1, changed: ['src/a.js'] }), allowlist: { files: {} } });
  assert.deepEqual([passed.failed, passed.reason], [false, null]);
});

test('not judged, and an unreadable allowlist', () => {
  const files = filesOf({ 'src/a.js': false });
  for (const [context, why] of [
    [null, new RegExp(`no base to compare with \\(no ${CONTEXT_FILE.replace(/[./]/g, '\\$&')}`)],
    [{ version: 1, error: 'no merge base to compare with' }, /the base could not be worked out: no merge base/],
    [{ version: 1, changed: 'x' }, /is not a context this run can read/],
    [{ version: 1, changed: [], checked: [], share: { checked: 3, total: 2 } }, /is not a context this run can read/],
  ]) {
    const t = judge({ files, context, allowlist: { files: {} } });
    assert.deepEqual([t.state, t.failed], ['not judged', false]);
    assert.match(t.reason, why);
    assert.match(typingLines(t)[0], /^!! typing ratchet: not judged, which fails nothing: /);
  }
  assert.equal(judge({ files: null, context: contextOf({ checked: [], total: 1 }), allowlist: { files: {} } }).state, 'not judged');
  assert.deepEqual(judge({ files, context: { ...contextOf({ checked: [], total: 0 }), changed: ['src/a.js'] }, allowlist: { files: {} } }).unchecked, ['src/a.js']);

  const invalid = judge({ files, context: contextOf({ checked: [], total: 1, changed: ['src/a.js'] }), allowlist: { error: 'typecheck-allowlist.json: not JSON' } });
  assert.deepEqual([invalid.state, invalid.failed], ['invalid', true]);
  assert.match(typingLines(invalid)[0], /^!! typing ratchet: the allowlist cannot be read, which fails the run: /);

  assert.deepEqual(parseAllowlist('{"files":{}}'), { files: {} });
  assert.deepEqual(parseAllowlist('{"$comment":"x","files":{"src/a.js":"cannot pass without a behaviour change (#1)"}}').files, { 'src/a.js': 'cannot pass without a behaviour change (#1)' });
  for (const [text, why] of [
    ['nope', /not JSON/],
    ['[]', /not an object/],
    ['{}', /"files" is not an object/],
    ['{"files":[]}', /"files" is not an object/],
    ['{"files":{"apps/web/src/a.js":"cannot pass without a behaviour change"}}', /not a source file named from the app's folder/],
    ['{"files":{"src/test/a.js":"cannot pass without a behaviour change"}}', /not a source file/],
    ['{"files":{"src/a.js":"later"}}', /has no reason/],
    ['{"files":{"src/a.js":7}}', /has no reason/],
  ]) {
    assert.throws(() => parseAllowlist(text), why, text);
  }
  const dir = scratch('typing-allow-');
  assert.deepEqual(readAllowlist(dir), { files: {}, missing: true });
  fs.writeFileSync(path.join(dir, ALLOWLIST_FILE), '{"files":{"src/a.js":"x"}}');
  assert.match(readAllowlist(dir).error, /^typecheck-allowlist\.json: "src\/a\.js" has no reason/);
  assert.equal(readContext(path.join(dir, 'none.json')), null);
  fs.writeFileSync(path.join(dir, 'ctx.json'), '{');
  assert.deepEqual(readContext(path.join(dir, 'ctx.json')), { version: 1, error: 'ctx.json is not JSON' });
});

test('the run: the verdict, the report page, summary.json and the wrapper lines', () => {
  const run = scratch('typing-run-');
  fs.writeFileSync(path.join(run, 'vitest.json'), JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, startTime: 1000, testResults: [] }));
  const app = scratch('typing-app-');
  write(app, { 'src/a.js': CHECKED, 'src/b.js': PLAIN, 'src/c.js': PLAIN });
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', APP_SRC: path.join(app, 'src') };
  const opts = { baselineDir: scratch('typing-baselines-'), changed: null };

  const notJudged = summarise(run, env, opts);
  assert.deepEqual([notJudged.verdict, notJudged.typing.state], ['PASSED', 'not judged']);
  assert.match(renderReport(notJudged), /<h2>Typing ratchet<\/h2><p class="bad">Not judged, which fails nothing: /);
  assert.equal(summarise(run, { ...env, APP_SRC: undefined }, opts).typing, null);

  const context = contextOf({ checked: ['src/a.js'], total: 3, changed: ['src/b.js', 'src/a.js'] });
  const failed = summarise(run, env, { ...opts, typingContext: context });
  assert.deepEqual([failed.verdict, failed.typing.failed, failed.typing.unchecked], ['FAILED', true, ['src/b.js']]);
  const page = renderReport(failed);
  assert.match(page, /<div class="v">1 file unchecked<\/div><div class="l">typing ratchet<\/div>/);
  assert.match(page, /Changed and not type-checked, which fails the run<\/b> \(add `\/\/ @ts-check` as its first line, or name it in typecheck-allowlist\.json/);
  assert.match(page, /<pre>src\/b\.js<\/pre>/);
  assert.ok(summaryLines({ ...failed, failures: [], brokenFiles: [] }).some((l) => l.startsWith('   TYPING typing: src/b.js changed and is not type-checked')));

  fs.writeFileSync(path.join(app, ALLOWLIST_FILE), JSON.stringify({ files: { 'src/b.js': 'draws Wrappers that no checked file types (#1075)' } }));
  const passed = summarise(run, env, { ...opts, typingContext: context });
  assert.deepEqual([passed.verdict, passed.typing.allowed.map((a) => a.file)], ['PASSED', ['src/b.js']]);
  assert.match(renderReport(passed), /<td><code>src\/b\.js<\/code><\/td><td>draws Wrappers that no checked file types \(#1075\)<\/td>/);
  fs.writeFileSync(path.join(app, ALLOWLIST_FILE), '{ broken');
  assert.equal(summarise(run, env, { ...opts, typingContext: context }).verdict, 'FAILED');
  fs.rmSync(path.join(app, ALLOWLIST_FILE));

  const ctxFile = path.join(run, 'typing-context.json');
  fs.writeFileSync(ctxFile, JSON.stringify(context));
  const cli = spawnSync(process.execPath, [REPORT, run], { encoding: 'utf8', env: { ...process.env, ...env, TYPING_CONTEXT: ctxFile } });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(fs.readFileSync(path.join(run, 'status'), 'utf8').trim(), '1');
  const short = JSON.parse(fs.readFileSync(path.join(run, 'summary.json'), 'utf8'));
  assert.deepEqual([short.verdict, short.typing.unchecked, short.typing.counts.unchecked], ['FAILED', ['src/b.js'], 1]);
  const printed = execFileSync(process.execPath, [REPORT, '--print'], { encoding: 'utf8', input: JSON.stringify(short) });
  assert.match(printed, /\n {3}TYPING typing ratchet FAILED: 1 of 3 \(33\.3%\) type-checked, origin\/train\/0\.5\.22 1 of 3 \(33\.3%\); 2 changed source files\n {3}TYPING typing: src\/b\.js changed/);
  const bare = spawnSync(process.execPath, [REPORT, run], { encoding: 'utf8', env: { ...process.env, ...env, TYPING_CONTEXT: '' } });
  assert.equal(bare.status, 0, bare.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(run, 'summary.json'), 'utf8')).typing.state, 'not judged');

  const long = Array.from({ length: SUMMARY_FILES + 3 }, (_, i) => `src/u${i}.js`);
  const cut = brief({ state: 'judged', failed: true, reason: null, share: { checked: 0, total: 23, pct: 0 }, base: { ref: 'origin/main', share: { checked: 0, total: 23, pct: 0 } }, fell: false, unchecked: long, allowed: [], lost: [], stale: [], changed: long.length });
  assert.deepEqual([cut.unchecked.length, cut.counts.unchecked], [SUMMARY_FILES, SUMMARY_FILES + 3]);
  assert.ok(typingLines(cut).includes('   … and 3 more (the report has them all)'));
});

test('the wiring: cloud-test.sh, run-tests.sh, .gitignore, the allowlist and the command', () => {
  const wrapper = read(`${systemPrefix()}ci/cloud-test.sh`);
  assert.match(wrapper, /node \$rt\/ci\/typing\.mjs --context --flag-context "\$tmp\/extra\/\$rt\/ci\/flag-context\.json" --out "\$tmp\/extra\/\$rt\/ci\/typing-context\.json" \|\|\n\s+echo "== WARNING/);
  assert.ok(wrapper.indexOf('$rt/ci/flag-context.mjs --out') < wrapper.indexOf('typing.mjs --context'), 'after the flag context it reads');
  assert.ok(wrapper.indexOf('typing.mjs --context') < wrapper.indexOf('pack_source "$tmp"'), 'before the upload is packed');
  assert.match(read(`${systemPrefix()}ci/run-tests.sh`), new RegExp(`APP_SRC=\\$app_src TYPING_CONTEXT=\\$rt/${CONTEXT_FILE.slice(systemPrefix().length).replace(/[./]/g, '\\$&')} `));
  assert.ok(readProduct('.gitignore').split('\n').includes(`${SYSTEM_FOLDER}/${CONTEXT_FILE.slice(systemPrefix().length)}`));

  const out = path.join(scratch('typing-cli-'), 'ctx.json');
  const noBase = spawnSync(process.execPath, [TYPING, '--context', '--flag-context', path.join(out, '..', 'none.json'), '--out', out], { encoding: 'utf8' });
  assert.equal(noBase.status, 0, noBase.stderr);
  assert.match(noBase.stdout, /== typing context: the base is not known \(no merge base to compare with\): the typing ratchet will not judge this run/);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { version: 1, error: 'no merge base to compare with' });
  assert.equal(spawnSync(process.execPath, [TYPING, '--context'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [TYPING, '--nope'], { encoding: 'utf8' }).status, 2);
});

// protects: the checkout's app allowlist exists, and every entry is a source file there that is not type-checked
test("the app's allowlist: every entry a file that is not type-checked", { skip: notHeld(path.join(product().appDir, 'typecheck-allowlist.json')) }, () => {
  const appRoot = path.join(REPO_ROOT, product().appDir);
  const allowlist = readAllowlist(appRoot);
  assert.ok(!allowlist.error && !allowlist.missing, JSON.stringify(allowlist));
  const now = new Map(sourceFiles(path.join(appRoot, 'src')).map((f) => [f.file, f.checked]));
  for (const file of Object.keys(allowlist.files)) assert.equal(now.get(file), false, `${file}: in the allowlist, and ${now.has(file) ? 'type-checked now' : 'no such source file'}`);
});
