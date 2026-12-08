import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseTaboo, scanned } from '../../lib/taboo.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { INSTALL_FILES } from '../../move/paths.mjs';
import { dryRun, EXCLUDE_FILE, main, parseExclude, planExport, report, STALE } from '../../move/publish.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const scratch = (prefix) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
};

function release(files) {
  const dir = scratch('rt-2085-repo-');
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('add', '-A', '-f');
  git('commit', '-q', '--no-verify', '-m', 'release');
  git('tag', 'v1.2.3');
  return dir;
}

const INSTALL = { ...Object.fromEntries(Object.keys(INSTALL_FILES).map((f) => [f, `${f}\n`])), 'lib/boundary.mjs': 'export {};\n' };
const LINE = "export const OLD_NAME = 'zorblax';";
const KEPT = { pattern: 'name', file: 'lib/old.mjs', why: 'OLD_NAME: the made-up legacy value (#1)', lines: [LINE] };
const none = () => [];
/** @param {object[]} exceptions */
const fence = (exceptions) => parseTaboo(JSON.stringify({ patterns: [{ id: 'name', regex: '\\bzorblax\\b' }, { id: 'quote', regex: "'zorblax'" }], exceptions }), 'made-up fence');

function dry(repo, taboo) {
  const file = path.join(scratch('rt-2085-list-'), 'exclude.json');
  fs.writeFileSync(file, JSON.stringify({ exclude: [] }));
  const lines = [];
  const code = main(['--dry-run', '--tag', 'v1.2.3', '--repo', repo, '--exclude', file], { log: (l) => lines.push(l), error: (l) => lines.push(l), gitleaks: none, taboo });
  return { code, lines, text: lines.join('\n') };
}

// protects: [2085-799a24] an exception that lets through its line's twin in another file, or another pattern on its own line
test('[2085-799a24] an exception passes exactly its file, pattern and line, and says so; the same line elsewhere or another pattern on it is a finding', () => {
  const repo = release({ ...INSTALL, 'lib/old.mjs': `${LINE}\n`, 'lib/copy.mjs': `${LINE}\n` });
  const r = dryRun({ repo, tag: 'v1.2.3', exclude: [], taboo: fence([KEPT]), gitleaks: none });
  assert.deepEqual(
    r.findings.map((f) => `${f.file}:${f.line} ${f.rule}`).sort(),
    ['lib/copy.mjs:1 name', 'lib/copy.mjs:1 quote', 'lib/old.mjs:1 quote'],
  );
  assert.equal(r.passed, 1);
  const files = [{ file: 'lib/old.mjs', rel: 'lib/old.mjs' }];
  assert.deepEqual(scanned(files, () => `${LINE}\n  ${LINE}\n`, fence([KEPT])).passed, [
    { file: 'lib/old.mjs', at: 1, pattern: 'name', line: LINE },
    { file: 'lib/old.mjs', at: 2, pattern: 'name', line: LINE },
  ]);
  assert.equal(fence([KEPT]).exceptions[0].why, KEPT.why, 'the reason is kept');
});

// protects: [2085-142e87] an exception with no reason published, or one whose constant is gone kept on the list unseen
test('[2085-142e87] the dry run refuses an exception without a reason, naming it, and reports each of its lines that matches nothing', () => {
  const repo = release({ ...INSTALL, 'lib/old.mjs': `${LINE}\n` });
  for (const why of [undefined, '  ']) {
    const r = dry(repo, fence([{ ...KEPT, why }]));
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /^!! publish: the fence's exception 1, name in lib\/old\.mjs, has no reason: give it its "why"$/m);
  }
  const stale = fence([{ ...KEPT, lines: [LINE, 'export const OTHER = 1;'] }, { pattern: 'quote', file: 'lib/gone.mjs', why: 'OLD_GONE: removed (#2)', lines: ['gone'] }]);
  const r = dryRun({ repo, tag: 'v1.2.3', exclude: [], taboo: stale, gitleaks: none });
  assert.deepEqual(r.findings, [
    { scan: 'taboo', rule: 'quote', file: 'lib/old.mjs', line: 1 },
    { scan: 'taboo', rule: `name, exception 1 line 2: ${STALE}`, file: 'lib/old.mjs' },
    { scan: 'taboo', rule: `quote, exception 2 line 1: ${STALE}`, file: 'lib/gone.mjs' },
  ]);
  assert.ok(report(r).includes(`!! lib/gone.mjs: taboo quote, exception 2 line 1: ${STALE}`));
  const shown = dry(repo, stale);
  assert.equal(shown.code, 1, shown.text);
  assert.match(shown.text, /^!! red: 0 install file\(s\) missing, 3 finding\(s\)/m);
});

// protects: [2085-246a81] the exceptions' reach hidden from the person who runs the dry run
test('[2085-246a81] the dry run prints how many lines the exceptions passed', () => {
  const one = dry(release({ ...INSTALL, 'lib/old.mjs': `${LINE.replace("'zorblax'", 'zorblax')}\n` }), fence([{ ...KEPT, lines: [LINE.replace("'zorblax'", 'zorblax')] }]));
  assert.equal(one.code, 0, one.text);
  assert.ok(one.lines.includes("== the fence's exceptions passed 1 line, each by its file, pattern and exact text"), one.text);
  const bare = "export const OLD_NAMES = ['zorblax'];";
  const both = fence([{ ...KEPT, lines: [bare] }, { pattern: 'quote', file: 'lib/old.mjs', why: 'OLD_NAMES: the same line (#1)', lines: [bare] }, { pattern: 'name', file: 'lib/two.mjs', why: 'OLD_TWO: another (#1)', lines: [bare] }]);
  const two = dry(release({ ...INSTALL, 'lib/old.mjs': `${bare}\n`, 'lib/two.mjs': `${bare.replace("'zorblax'", 'zorblax')}\n${bare}\n` }), both);
  assert.equal(two.code, 1, two.text);
  assert.ok(two.lines.includes("== the fence's exceptions passed 2 lines, each by its file, pattern and exact text"), two.text);
});

// protects: [2085-919b5d] the first product's hot files published with the system
test('[2085-919b5d] train/hot-files.json is left out of the export with its reason', () => {
  const exclude = parseExclude(fs.readFileSync(path.join(systemRoot(), EXCLUDE_FILE), 'utf8'), EXCLUDE_FILE);
  const entries = [...Object.keys(INSTALL), 'train/hot-files.json', 'train/gate.mjs'].map((file) => ({ mode: '100644', type: 'blob', id: file, file }));
  const plan = planExport(entries, exclude);
  assert.match(String(plan.leftOut.find((l) => l.path === 'train/hot-files.json')?.why), /^the first product's data: its hot files/);
  assert.ok(plan.published.some((p) => p.path === 'train/gate.mjs'), 'its folder is published');
});
