import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HOSTED, SYSTEM_DOCS, TOP } from '../../lib/boundary.mjs';
import { breaks, breaksByTarget, commitMap, filed, filedAs, leakRows, leaksOf, rewrittenIgnores, sortLeaks } from '../../move/checks.mjs';
import { boundaryPaths, foldersOf, keptBy, NAMED_BY_1428, pastNames, pastNamesInUse, pathsFile } from '../../move/paths.mjs';
import { OWN_GITLEAKS, parseArgs, rehearse, RehearsalError, reportOf, scratchGuard, sourceOf, verdictOf } from '../../move/rehearse.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../move/rehearse.mjs');
const REPO = productRoot();
const SHA = (c) => c.repeat(40);

const tmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const sh = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

function fixtureRepo() {
  const root = tmp('move-src-');
  sh(root, 'init', '-q');
  write(root, 'tools/train/gate.mjs', "export const gate = 'one';\n");
  write(root, 'apps/web/page.js', 'export default 1;\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'first');
  write(root, 'tools/train/gate.mjs', "export const gate = 'two';\n");
  sh(root, 'commit', '-q', '-am', 'second');
  fs.mkdirSync(path.join(root, 'rational-trains'));
  sh(root, 'mv', 'tools/train', 'rational-trains/train');
  write(root, 'rational-trains/README.md', 'See [the app](../apps/web/page.js) and [lanes](../docs/designs/train-lanes.md).\n');
  write(root, 'docs/designs/train-lanes.md', '# Lanes\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'the move into rational-trains/');
  sh(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return root;
}

const has = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' }).status === 0;
const TOOLS = has('git-filter-repo', ['--version']) && has('gitleaks', ['version']);

test('#1600 the paths that move come from the boundary', () => {
  const made = boundaryPaths({
    top: { 'sys/': { side: 'system', why: 's' }, 'app/': { side: 'product', why: 'p' }, '.github/': { side: 'host', why: 'h' } },
    hosted: { '.github/t.md': { side: 'system', why: 't' }, '.github/p.md': { side: 'product', why: 'p' } },
    systemDocs: ['docs/x.md'],
  });
  assert.deepEqual(
    made.map((p) => [p.path, p.from]),
    [
      ['.github/t.md', 'HOSTED'],
      ['docs/x.md', 'SYSTEM_DOCS'],
      ['sys/', 'TOP'],
    ],
  );

  const real = boundaryPaths().map((p) => p.path);
  assert.ok(real.includes('rational-trains/'));
  for (const page of SYSTEM_DOCS) assert.ok(real.includes(page), page);
  for (const [file, e] of Object.entries(HOSTED)) assert.equal(real.includes(file), e.side === 'system', file);
  for (const [entry, e] of Object.entries(TOP)) if (e.side !== 'system') assert.ok(!real.includes(entry), `${entry} is not the system's`);

  const lists = new Set(['TOP', 'HOSTED', 'SYSTEM_DOCS']);
  for (const n of NAMED_BY_1428) assert.ok(n.carriedBy ? lists.has(n.carriedBy) : n.note && n.note.length > 40, n.phrase);
  assert.ok(NAMED_BY_1428.some((n) => n.carriedBy === null), "release process' system half is accounted for");
});

test('#1600 past names, the paths file, and what a path keeps', () => {
  const log = ['commit ' + SHA('c'), '', 'R100\tmid/a.mjs\tnew/a.mjs', 'R090\tother/z.mjs\tother/y.mjs', 'commit ' + SHA('b'), '', 'R100\told/a.mjs\tmid/a.mjs', 'M\told/a.mjs', 'commit ' + SHA('a'), '', 'A\told/a.mjs'].join('\n');
  assert.deepEqual(pastNames(log, ['new/a.mjs', 'new/b.mjs']), [
    { old: 'mid/a.mjs', now: 'new/a.mjs', commit: SHA('c') },
    { old: 'old/a.mjs', now: 'new/a.mjs', commit: SHA('b') },
  ]);
  assert.deepEqual(pastNamesInUse([{ old: 'apps/x.js', now: 'sys/x.js' }, { old: 'gone.js', now: 'sys/y.js' }], new Set(['apps/x.js']), ['sys/']), [{ old: 'apps/x.js', now: 'sys/x.js' }]);
  assert.equal(pathsFile(['sys/', '#odd.md'], ['old/a.mjs', 'sys/']), 'literal:sys/\nliteral:#odd.md\nliteral:old/a.mjs\n');
  assert.ok(keptBy('sys/a/b.mjs', ['sys/']) && keptBy('docs/x.md', ['docs/x.md']) && !keptBy('sysx/a', ['sys/']) && !keptBy('docs/x.mdx', ['docs/x.md']));
  assert.deepEqual([...foldersOf(['a/b/c.md', 'd.md'])], ['a/', 'a/b/']);
});

test('#1600 what would break, and what is already filed', () => {
  const files = {
    'sys/tool.mjs': "import x from '../apps/web/x.mjs';\nconst dir = 'apps/web';\n// apps/web is named in a comment\nconst url = 'https://example.com/apps/web';\nconst t = 1; // apps/web/x.mjs, a trailing comment\n",
    'sys/test/t.test.mjs': "const sample = 'apps/web/page.js';\n",
    'sys/README.md': 'Read [the doctrine](../docs/designs/doctrine.md) and [lanes](../docs/designs/lanes.md), and see apps/web.\n',
    'docs/designs/lanes.md': 'See [the doctrine](doctrine.md).\n',
  };
  const tree = [...Object.keys(files), 'apps/web/x.mjs', 'apps/web/page.js', 'docs/designs/doctrine.md'];
  const list = breaks({ kept: Object.keys(files), tree, read: (f) => files[f] });
  const seen = list.map((b) => `${b.file}:${b.line} ${b.kind} ${b.target}`).sort();
  assert.deepEqual(seen, [
    'docs/designs/lanes.md:1 link docs/designs/doctrine.md',
    'sys/README.md:1 link docs/designs/doctrine.md',
    'sys/README.md:1 text apps/web',
    'sys/test/t.test.mjs:1 fixture apps/web/page.js',
    'sys/tool.mjs:1 import apps/web/x.mjs',
    'sys/tool.mjs:2 code apps/web',
    'sys/tool.mjs:3 text apps/web',
    'sys/tool.mjs:5 text apps/web/x.mjs',
  ]);

  const allowed = [
    { path: 'sys/', kind: 'fixture', imports: /** @type {false} */ (false) },
    { path: 'sys/tool.mjs', phrase: "const dir = '", kind: 'old-path', followUp: 1581 },
  ];
  const accounted = Object.fromEntries(filed(list, allowed).map((b) => [`${b.file}:${b.line}`, filedAs(b)]));
  assert.equal(accounted['sys/tool.mjs:2'], '#1581 (old-path)', "an issue's entry before a folder's");
  assert.equal(accounted['sys/tool.mjs:1'], 'not filed', 'an entry that excludes imports never covers one');
  assert.equal(accounted['sys/test/t.test.mjs:1'], 'fixture (dry check)');
  assert.equal(accounted['docs/designs/lanes.md:1'], 'not filed');

  const rows = breaksByTarget(list);
  assert.equal(rows[0].kind, 'import', 'the worst kind first');
  assert.deepEqual(rows.find((r) => r.target === 'docs/designs/doctrine.md')?.files, ['docs/designs/lanes.md', 'sys/README.md']);
  assert.deepEqual(
    breaksByTarget(filed(list, allowed))
      .filter((r) => r.target === 'docs/designs/doctrine.md')
      .map((r) => [r.filed, r.files]),
    [
      ['not filed', ['docs/designs/lanes.md']],
      ['fixture (dry check)', ['sys/README.md']],
    ],
    'one row per target and account, the unfiled first',
  );
});

test('#1633 an import across a line break is an import, and the verdict is red on it', () => {
  const files = {
    'rational-trains/train/tool.mjs': [
      "const one = await import('../../apps/web/one.mjs');",
      'const two = await import(',
      "  '../../apps/web/two.mjs'",
      ');',
      'const three = require(',
      '  "../../apps/web/three.cjs",',
      ');',
      'import {',
      '  four,',
      '} from',
      "  '../../apps/web/four.mjs';",
      'import',
      "  '../../apps/web/five.mjs';",
      'const list = [',
      "  '../../apps/web/six.mjs',",
      '];',
      'export { one, two, three, four, list };',
      '',
    ].join('\n'),
  };
  const tree = [...Object.keys(files), ...['one.mjs', 'two.mjs', 'three.cjs', 'four.mjs', 'five.mjs', 'six.mjs'].map((f) => `apps/web/${f}`)];
  const list = breaks({ kept: Object.keys(files), tree, read: (f) => files[f] });
  assert.deepEqual(
    list.map((b) => `${b.line} ${b.kind} ${b.target}`),
    ['1 import apps/web/one.mjs', '3 import apps/web/two.mjs', '6 import apps/web/three.cjs', '11 import apps/web/four.mjs', '13 import apps/web/five.mjs', '15 code apps/web/six.mjs'],
  );
  const only = { 'rational-trains/train/tool.mjs': "export const load = async () => {\n  const m = await import(\n    '../../apps/web/module.mjs'\n  );\n  return m;\n};\n" };
  const broken = breaks({ kept: Object.keys(only), tree: [...Object.keys(only), 'apps/web/module.mjs'], read: (f) => only[f] });
  assert.deepEqual(broken.map((b) => b.kind), ['import']);
  const r = { leaks: { new: [] }, follow: { short: [] }, files: { missing: [] }, breaks: broken };
  assert.equal(verdictOf(r).green, false);
  assert.match(verdictOf(r).reasons.join(' '), /1 import\(s\) of a path left behind/);
});

test('#1600 gitleaks is read by rule and file, never a value', () => {
  const finding = (rule, file, commit, extra = {}) => ({ RuleID: rule, File: file, Commit: commit, StartLine: 3, Fingerprint: `${commit}:${file}:${rule}:3`, Secret: 'REDACTED', Match: 'REDACTED', ...extra });
  assert.throws(() => leaksOf(JSON.stringify([finding('jwt', 'a', SHA('1'), { Secret: 'eyJ-not-redacted' })])), /not redacted/);
  const one = leaksOf(JSON.stringify([finding('jwt', 'sys/a.mjs', SHA('1'))]));
  assert.deepEqual(Object.keys(one[0]).sort(), ['commit', 'file', 'fingerprint', 'line', 'rule']);

  const map = commitMap(`old new\n${SHA('a')} ${SHA('1')}\n${SHA('b')} ${SHA('0')}\n`);
  assert.deepEqual([...map], [[SHA('a'), SHA('1')]], 'a pruned commit maps to nothing');
  const ignores = rewrittenIgnores(`# #1265\n${SHA('a')}:sys/a.mjs:jwt:3\n${SHA('b')}:apps/x.js:gcp-api-key:9\n`, map);
  assert.deepEqual([...ignores], [`${SHA('1')}:sys/a.mjs:jwt:3`]);

  const plain = leaksOf(JSON.stringify([finding('jwt', 'sys/a.mjs', SHA('1')), finding('curl-auth-header', 'sys/test/d.test.mjs', SHA('2')), finding('generic-api-key', 'sys/b.mjs', SHA('2'))]));
  const configured = plain.filter((f) => f.rule !== 'curl-auth-header');
  const sorted = sortLeaks(plain, configured, ignores);
  assert.deepEqual(
    [sorted.new, sorted.known, sorted.letGo].map((l) => l.map((f) => f.rule)),
    [['generic-api-key'], ['jwt'], ['curl-auth-header']],
  );
  const rows = leakRows([...plain, ...leaksOf(JSON.stringify([finding('jwt', 'sys/a.mjs', SHA('3'))]))]);
  assert.deepEqual(rows.find((r) => r.rule === 'jwt'), { rule: 'jwt', file: 'sys/a.mjs', commits: 2, findings: 2 });
});

const allowlistsOf = (text) =>
  text
    .split(/^\[\[allowlists\]\]\s*$/m)
    .slice(1)
    .map((block) => ({
      description: /^description = "(.*)"$/m.exec(block)?.[1] ?? '',
      rules: [.../^targetRules = \[(.*)\]$/m.exec(block)?.[1].matchAll(/"([^"]+)"/g) ?? []].map((m) => m[1]).sort(),
      paths: [...block.matchAll(/'''([^']+)'''/g)].filter((m) => /^paths/m.test(block.slice(0, m.index).split('\n').pop() ?? '')).map((m) => new RegExp(m[1])),
    }));

test("#1612 the new repository's .gitleaks.toml carries the system's allowlists and only those", { skip: notHeld('.gitleaks.toml') }, () => {
  const own = allowlistsOf(fs.readFileSync(path.join(REPO, OWN_GITLEAKS), 'utf8'));
  const source = allowlistsOf(fs.readFileSync(path.join(REPO, '.gitleaks.toml'), 'utf8'));
  assert.ok(own.length > 0 && own.every((a) => a.description.length > 40), 'every allowlist gives its reason');
  const moved = ['rational-trains/ci/test/e2e.test.mjs', 'ci/test/e2e.test.mjs', 'rational-trains/cloud-reviewer/test/train-dispatch.test.mjs', 'tools/cloud-reviewer/test/train-dispatch.test.mjs'];
  for (const file of moved) {
    const theirs = source.filter((a) => a.paths.some((p) => p.test(file)));
    const ours = own.filter((a) => a.paths.some((p) => p.test(file)));
    assert.ok(theirs.length > 0, `ACME's file lets ${file} go`);
    assert.deepEqual(ours.map((a) => a.rules), theirs.map((a) => a.rules), `${file}: the same rules let go`);
  }
  for (const file of ['tools/qa/test/e2e.test.mjs', 'apps/web/src/test/utils/redact.test.js', 'apps/agent/wrangler.toml', 'functions/api/notify.js', 'script.js']) {
    assert.equal(own.some((a) => a.paths.some((p) => p.test(file))), false, `the product's ${file} is not the new repository's`);
  }
  const r = {
    ref: 'origin/main',
    sha: SHA('1'),
    at: '2026-10-25T00:00:00Z',
    plan: { paths: [], past: [], inUse: [], kept: [], tree: [] },
    tools: { filterRepo: 'x', gitleaks: 'y' },
    commits: { source: 1, moved: 1 },
    files: { source: 1, moved: 1, extra: [], missing: [] },
    sizeKiB: 1,
    follow: { checked: 0, short: [] },
    breaks: [],
  };
  assert.ok(reportOf({ ...r, leaks: { new: [], known: [], letGo: [], own: true } }).includes(`not by the new repository's own** (\`${OWN_GITLEAKS}\`, which the plain scan read): 0`));
  assert.ok(reportOf({ ...r, leaks: { new: [], known: [], letGo: [], own: false } }).includes(`needs these reasons in a file of its own (\`${OWN_GITLEAKS}\`): 0`));
});

test('#1600 it refuses to run against the checkout it is called from', () => {
  const root = fixtureRepo();
  const linked = path.join(tmp('move-wt-'), 'linked');
  const other = tmp('move-other-');
  const scratch = tmp('move-scratch-');
  try {
    sh(root, 'worktree', 'add', '-q', '-b', 'side', linked);
    sh(other, 'init', '-q');
    fs.mkdirSync(path.join(root, 'sub'));
    const before = fs.readdirSync(root).sort();
    const cli = (...args) => spawnSync(process.execPath, [SCRIPT, '--history', ...args], { cwd: root, encoding: 'utf8' });

    for (const [where, why] of [
      ['.', root],
      ['sub', root],
      [linked, linked],
      [path.join(root, '.git'), root],
    ]) {
      const r = cli('--scratch', where);
      assert.equal(r.status, 2, `${where}: ${r.stderr}`);
      assert.match(r.stderr, /refused: the scratch folder .* is inside /, where);
      assert.ok(r.stderr.includes(fs.realpathSync(why)) || r.stderr.includes(path.join(fs.realpathSync(root), '.git')), r.stderr);
    }
    const r = cli('--scratch', other);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /inside another git repository/);
    const inGitDir = cli('--scratch', path.join(other, '.git'));
    assert.equal(inGitDir.status, 2, "another repository's git folder is refused too");
    assert.deepEqual(fs.readdirSync(root).sort(), before, 'nothing was written in the checkout');

    const missing = cli('--scratch', scratch, '--filter-repo', path.join(scratch, 'no-such-tool'));
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /git filter-repo cannot be started/);
    assert.deepEqual(fs.readdirSync(scratch), [], 'no clone was left behind');

    const source = sourceOf(linked);
    assert.equal(source.top, fs.realpathSync(linked));
    assert.ok(source.worktrees.includes(fs.realpathSync(root)), 'a linked worktree knows the primary');
    assert.throws(() => scratchGuard(root, source), RehearsalError);
    assert.equal(scratchGuard(scratch, source), scratch);
    assert.throws(() => scratchGuard(path.join(scratch, 'none'), source), /does not exist/);
    assert.throws(() => parseArgs(['--post', 'x']), /issue number/);
    assert.throws(() => parseArgs(['--push']), /unknown argument/);
  } finally {
    for (const d of [root, path.dirname(linked), other, scratch]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('#1600 the plan alone, without a clone', async () => {
  const root = fixtureRepo();
  const scratch = tmp('move-scratch-');
  try {
    const r = await rehearse({ source: root, ref: 'origin/main', scratch, filterRepo: 'none', gitleaks: 'none', pathsOnly: true, log: () => {} });
    assert.deepEqual(r.plan.kept.sort(), ['docs/designs/train-lanes.md', 'rational-trains/README.md', 'rational-trains/train/gate.mjs']);
    assert.deepEqual(r.plan.past.map((p) => [p.old, p.now]), [['tools/train/gate.mjs', 'rational-trains/train/gate.mjs']]);
    const text = reportOf(r);
    assert.match(text, /the paths only/);
    assert.match(text, /\| `rational-trains\/` \| TOP \|/);
    assert.match(text, /`tools\/train\/` 1/);
    assert.equal(verdictOf(r).green, true);
    assert.deepEqual(fs.readdirSync(scratch), []);
  } finally {
    for (const d of [root, scratch]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('#1633 the clone is the commit the plan read, even when the ref moves meanwhile', async () => {
  const root = fixtureRepo();
  const scratch = tmp('move-scratch-');
  const bin = tmp('move-bin-');
  try {
    const a = sh(root, 'rev-parse', 'origin/main').trim();
    write(root, 'rational-trains/train/late.mjs', "export { late } from '../../apps/web/late.mjs';\n");
    write(root, 'apps/web/late.mjs', 'export const late = 1;\n');
    sh(root, 'add', '-A');
    sh(root, 'commit', '-q', '-m', 'B: a system file importing a new product file');
    const b = sh(root, 'rev-parse', 'HEAD').trim();
    assert.notEqual(a, b);
    const filterRepo = path.join(bin, 'filter-repo');
    fs.writeFileSync(
      filterRepo,
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then',
        `  git -C '${root}' update-ref refs/remotes/origin/main ${b}`,
        '  echo stand-in; exit 0',
        'fi',
        'mkdir -p .git/filter-repo && echo "old new" > .git/filter-repo/commit-map',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    const gitleaks = path.join(bin, 'gitleaks');
    fs.writeFileSync(
      gitleaks,
      ['#!/bin/sh', 'if [ "$1" = "version" ]; then echo stand-in; exit 0; fi', 'while [ $# -gt 0 ]; do', '  if [ "$1" = "--report-path" ]; then printf "[]" > "$2"; fi', '  shift', 'done', ''].join('\n'),
      { mode: 0o755 },
    );
    const lines = [];
    const r = await rehearse({ source: root, ref: 'origin/main', scratch, filterRepo, gitleaks, keep: true, log: (l) => lines.push(l) });
    assert.equal(sh(root, 'rev-parse', 'origin/main').trim(), b, 'the ref moved after it was read');
    assert.equal(r.sha, a, 'the report names the commit the plan was read at');
    const kept = lines.find((l) => l.startsWith('== kept: '))?.slice('== kept: '.length);
    assert.ok(kept, lines.join('\n'));
    assert.equal(sh(path.join(kept, 'repo'), 'rev-parse', 'main').trim(), a, "the clone's main is that commit, not the ref's new one");
    assert.equal(r.commits.moved, r.commits.source, 'one snapshot: the same history on both sides');
    assert.ok(!r.breaks.some((b2) => b2.target === 'apps/web/late.mjs'), "B's file is not in the clone");
  } finally {
    for (const d of [root, scratch, bin]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('#1600 the whole rehearsal on a scratch clone', { skip: !TOOLS && 'git-filter-repo and gitleaks are not installed here' }, async () => {
  const root = fixtureRepo();
  const scratch = tmp('move-scratch-');
  try {
    const r = await rehearse({ source: root, ref: 'origin/main', scratch, filterRepo: 'git-filter-repo', gitleaks: 'gitleaks', log: () => {} });
    assert.equal(r.commits.source, 3);
    assert.equal(r.commits.moved, 3, 'every commit touched a system file');
    assert.deepEqual(r.files.missing, []);
    assert.deepEqual(r.files.extra, []);
    assert.deepEqual(r.follow, { checked: 1, short: [] });
    assert.deepEqual(r.leaks.new, []);
    assert.deepEqual(
      r.breaks.map((b) => `${b.file} ${b.kind} ${b.target}`),
      ['rational-trains/README.md link apps/web/page.js'],
    );
    assert.equal(verdictOf(r).green, true);
    assert.deepEqual(fs.readdirSync(scratch), [], 'the clone was removed');
  } finally {
    for (const d of [root, scratch]) fs.rmSync(d, { recursive: true, force: true });
  }
});
