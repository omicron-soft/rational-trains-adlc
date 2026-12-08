import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CONFIG_FILE,
  importRoots,
  INVALID_SUPPRESSION,
  LOCKFILE,
  MAX_DAYS_AHEAD,
  STALE_SUPPRESSION,
  UNCHECKED,
  UNPINNED,
  UNRATED,
  branchOf,
  findingsOf,
  handedOf,
  importsIn,
  listImports,
  lockfileChanges,
  lockfilePackages,
  parseSpecifier,
  parseSuppressions,
  readScan,
  run,
  severityOf,
} from '../static/osv.mjs';
import { BASELINE_DIRS, CONTEXT_FILE, brief, driftNotice, readBaseline, readContextFile, verdict } from '../static/ratchet.mjs';
import { tally } from '../static/run.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { notHeld } from './fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const TODAY = new Date('2026-10-13T12:00:00Z');

const scratches = [];
after(() => {
  for (const dir of scratches) fs.rmSync(dir, { recursive: true, force: true });
});
const tree = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osv-test-'));
  scratches.push(dir);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
};

const LOCK = [
  "lockfileVersion: '9.0'", //                              1
  '', //                                                    2
  'importers:', //                                          3
  '', //                                                    4
  '  .: {}', //                                             5
  '', //                                                    6
  'packages:', //                                           7
  '', //                                                    8
  "  '@scope/tool@1.2.3':", //                              9
  '    resolution: {integrity: sha512-a}', //              10
  '', //                                                   11
  '  left-pad@1.3.0:', //                                  12
  '    resolution: {integrity: sha512-b}', //              13
  '', //                                                   14
  '  sheet@https://cdn.example/sheet-0.20.3.tgz:', //      15
  '    resolution: {tarball: https://cdn.example/sheet-0.20.3.tgz}', // 16
  '    version: 0.20.3', //                                17
  '', //                                                   18
  'snapshots:', //                                         19
  '', //                                                   20
  '  left-pad@1.3.0: {}', //                               21
  '  not-a-package@9.9.9: {}', //                          22
  '',
].join('\n');

/** One package of the scanner's JSON; `groups` is `[[ids, aliases, max_severity], …]`. */
const pkg = (name, version, groups = [], vulnerabilities = []) => ({
  package: { name, version, ecosystem: 'npm' },
  ...(groups.length ? { groups: groups.map(([ids, aliases, max]) => ({ ids, aliases, max_severity: max })), vulnerabilities: vulnerabilities.length ? vulnerabilities : groups.flatMap(([ids]) => ids.map((id) => ({ id }))) } : {}),
});
const LOCK_PACKAGES = [pkg('@scope/tool', '1.2.3'), pkg('left-pad', '1.3.0'), pkg('sheet', '0.20.3')];

test('the import lister: npm:, jsr: and esm.sh imports, and one with no exact version is unpinned, not skipped', { skip: notHeld('supabase/functions') }, () => {
  const dir = tree({
    'supabase/functions/a/index.ts': [
      "import { z } from 'npm:zod@3.23.8';", //                                  1
      'import { join } from "jsr:@std/path@1.0.6";', //                           2
      "import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';", // 3
      "import { other } from 'https://esm.sh/@supabase/supabase-js@2';", //       4
      "import chalk from 'npm:chalk';", //                                        5
      "export { serve } from 'https://deno.land/std@0.224.0/http/server.ts';", // 6
      "const later = await import('npm:@scope/pkg@^1.2.0/sub/path');", //         7
      "const api = 'https://api.example.com/v1/rates';", //                       8
      "import local from './local.ts';", //                                       9
    ].join('\n'),
    'supabase/functions/a/deno.json': '{ "imports": { "x": "npm:left-pad@1.3.0" } }',
    'supabase/functions/a/node_modules/dep/index.js': "import 'npm:never-read@1.0.0';",
    'supabase/functions/a/notes.md': "import 'npm:not-code@1.0.0';",
    'functions/rx/relay.js': "import multi from\n  'https://esm.sh/v135/preact@10.19.2/hooks';\n",
  });
  const found = listImports(dir).map((i) => `${i.file}:${i.line} ${i.ecosystem} ${i.name}@${i.spec} ${i.pinned ? 'pinned' : 'UNPINNED'}`);
  assert.deepEqual(found, [
    'supabase/functions/a/deno.json:1 npm left-pad@1.3.0 pinned',
    'supabase/functions/a/index.ts:1 npm zod@3.23.8 pinned',
    'supabase/functions/a/index.ts:2 jsr @std/path@1.0.6 pinned',
    'supabase/functions/a/index.ts:3 npm @supabase/supabase-js@2.45.4 pinned',
    'supabase/functions/a/index.ts:4 npm @supabase/supabase-js@2 UNPINNED',
    'supabase/functions/a/index.ts:5 npm chalk@ UNPINNED',
    'supabase/functions/a/index.ts:6 url deno.land/std@0.224.0/http/server.ts@ pinned',
    'supabase/functions/a/index.ts:7 npm @scope/pkg@^1.2.0 UNPINNED',
    'functions/rx/relay.js:2 npm preact@10.19.2 pinned',
  ]);
  assert.deepEqual(handedOf(listImports(dir)), [
    { name: '@supabase/supabase-js', version: '2.45.4' },
    { name: 'left-pad', version: '1.3.0' },
    { name: 'preact', version: '10.19.2' },
    { name: 'zod', version: '3.23.8' },
  ]);

  const names = (specifier) => parseSpecifier(specifier).map((p) => `${p.ecosystem} ${p.name}@${p.spec} ${p.pinned}`);
  assert.deepEqual(names('npm:/chalk@5.3.0'), ['npm chalk@5.3.0 true']);
  assert.deepEqual(names('https://esm.sh/*preact@10.19.2'), ['npm preact@10.19.2 true']);
  assert.deepEqual(names('https://esm.sh/stable/react@18.2.0'), ['npm react@18.2.0 true']);
  assert.deepEqual(names('https://esm.sh/react-dom@18.2.0&dev/client'), ['npm react-dom@18.2.0 true']);
  assert.deepEqual(names('https://esm.sh/swr@2.2.5?deps=react@18.2.0,react-dom'), ['npm swr@2.2.5 true', 'npm react@18.2.0 true', 'npm react-dom@ false']);
  assert.deepEqual(names('https://esm.sh/jsr/@std/encoding@1.0.0'), ['jsr @std/encoding@1.0.0 true']);
  assert.deepEqual(names('https://esm.sh/gh/microsoft/tslib@v2.6.0'), ['url esm.sh/gh/microsoft/tslib@v2.6.0@ true']);
  assert.deepEqual(names('npm:zod@latest'), ['npm zod@latest false']);
  assert.deepEqual(names('jsr:@std/assert@^1'), ['jsr @std/assert@^1 false']);
  assert.deepEqual(names('https://esm.sh/${name}@1.0.0'), ['npm ${name}@1.0.0 false']);
  for (const not of ['./local.ts', 'node:fs', 'file:///x.ts', 'npm']) assert.deepEqual(parseSpecifier(not), [], not);

  assert.equal(importsIn("import a from 'https://esm.sh/a@1.0.0'; import b from 'npm:b@2.0.0';").length, 2);

  assert.throws(() => listImports(dir, ['supabase/functions', 'edge']), /the folder edge is not there/);
  for (const found of listImports(root)) assert.ok(importRoots().some((folder) => found.file.startsWith(`${folder}/`)), found.file);
});

test('a computed import is held as unpinned, never dropped', () => {
  const dir = tree({
    'supabase/functions/a/index.ts': [
      "const a = await import('npm:' + name);", //                                1
      'const b = await import(`npm:lodash@${version ?? "latest"}`);', //          2
      'const c = await import("https://esm.sh/" + name);', //                     3
      "const d = await import(`https://esm.sh/${pkg}@${ver ?? '1.0.0'}`);", //    4
      'const e = await import("jsr:" + name);', //                                5
      "const f = await import(`jsr:@std/${mod ?? 'path'}@1.0.6`);", //            6
      "const g = await import('npm:@scope/' + name);", //                         7
      "const h = await import('https://esm.sh/v135/' + name);", //                8
      'const i = await import(`npm:zod@3.23.${patch ?? 8}`);', //                 9
      "const j = await import(`npm:left-pad@1.3.0/${file ?? 'index.js'}`);", //  10
      'const k = await import(`npm:chalk@${version}`);', //                      11
      "const text = 'npm: imports name their version';", //                      12
    ].join('\n'),
    'functions/rx/relay.js': "const again = await import('npm:' + other);\n",
  });
  const imports = listImports(dir);
  assert.deepEqual(
    imports.map((i) => `${i.file}:${i.line} ${i.ecosystem} ${i.name}@${i.spec} ${i.pinned ? 'pinned' : 'UNPINNED'}`),
    [
      'supabase/functions/a/index.ts:1 npm @ UNPINNED',
      'supabase/functions/a/index.ts:2 npm lodash@${ UNPINNED',
      'supabase/functions/a/index.ts:3 npm @ UNPINNED',
      'supabase/functions/a/index.ts:4 npm ${@ UNPINNED',
      'supabase/functions/a/index.ts:5 jsr @ UNPINNED',
      'supabase/functions/a/index.ts:6 jsr @std/${@ UNPINNED',
      'supabase/functions/a/index.ts:7 npm @ UNPINNED',
      'supabase/functions/a/index.ts:8 npm @ UNPINNED',
      'supabase/functions/a/index.ts:9 npm zod@3.23.${ UNPINNED',
      'supabase/functions/a/index.ts:10 npm left-pad@1.3.0 pinned',
      'supabase/functions/a/index.ts:11 npm chalk@${version} UNPINNED',
      'functions/rx/relay.js:1 npm @ UNPINNED',
    ],
  );
  assert.deepEqual(handedOf(imports), [{ name: 'left-pad', version: '1.3.0' }]);

  const { findings } = findingsOf({ found: [], imports, lock: lockfilePackages(LOCK), suppressions: { active: [], expired: [], invalid: [] } });
  assert.ok(findings.every((f) => f.rule === UNPINNED), 'a computed import is counted under another rule');
  const counted = findings.filter((f) => f.count === 1).map((f) => `${f.file}:${f.line}`);
  assert.deepEqual(counted, [
    'supabase/functions/a/index.ts:1', // npm, no name: also lines 3, 7 and 8, and the relay
    'supabase/functions/a/index.ts:2',
    'supabase/functions/a/index.ts:4',
    'supabase/functions/a/index.ts:5',
    'supabase/functions/a/index.ts:6',
    'supabase/functions/a/index.ts:9',
    'supabase/functions/a/index.ts:11',
  ]);
  assert.equal(tally(findings).rules[UNPINNED].count, 7);
  assert.equal(findings.length, 11, 'a place of a computed import is not listed');

  const names = (specifier) => parseSpecifier(specifier).map((p) => `${p.ecosystem} ${p.name}@${p.spec} ${p.pinned}`);
  for (const [specifier, want] of [['npm:', 'npm @ false'], ['npm:/', 'npm @ false'], ['jsr:', 'jsr @ false'], ['https://esm.sh/', 'npm @ false'], ['https://esm.sh/stable/', 'npm @ false'], ['https://esm.sh/jsr/', 'jsr @ false']]) {
    assert.deepEqual(names(specifier), [want], specifier);
  }
  assert.deepEqual(names('https://esm.sh/swr@2.2.5?deps=${'), ['npm swr@2.2.5 true', 'npm ${@ false']);
  assert.deepEqual(names('npm:zod@3.23.8-${'), ['npm zod@3.23.8-${ false']);
});

test('a suppression: in force until its date, and an expired one counts again', { skip: notHeld('osv-scanner.toml') }, () => {
  const found = [
    { source: 'lockfile', name: 'left-pad', version: '1.3.0', ids: ['GHSA-aaaa-aaaa-aaaa', 'CVE-2026-0001'], severity: 'high' },
    { source: 'lockfile', name: '@scope/tool', version: '1.2.3', ids: ['GHSA-bbbb-bbbb-bbbb'], severity: 'critical' },
  ];
  const lock = lockfilePackages(LOCK);
  const count = (toml, today = TODAY) => {
    const suppressions = parseSuppressions(toml, { today });
    const { findings, suppressed } = findingsOf({ found, imports: [], lock, suppressions });
    const rules = tally(findings).rules;
    return { ...Object.fromEntries(Object.entries(rules).map(([rule, r]) => [rule, r.count])), suppressed };
  };
  const entry = (id, until, reason = 'reason = "the code path is not reached; ends with the upgrade"') => ['[[IgnoredVulns]]', `id = "${id}"`, until, reason].filter(Boolean).join('\n');

  assert.deepEqual(count('# nothing suppressed\n'), { critical: 1, high: 1, suppressed: 0 });

  assert.deepEqual(count(entry('CVE-2026-0001', 'ignoreUntil = 2026-11-30')), { critical: 1, suppressed: 1 });
  assert.deepEqual(count(entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2026-11-30 # the upgrade is planned')), { critical: 1, suppressed: 1 });

  assert.deepEqual(count(entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2026-11-30', 'reason = "fixed upstream" # waiting for "left-pad" 2')), { critical: 1, suppressed: 1 });
  assert.deepEqual(count(entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2026-11-30', String.raw`reason = "the \"pad\" path is not reached # not a comment"`)), { critical: 1, suppressed: 1 });
  assert.deepEqual(count(entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2026-11-30', 'reason = "one" "two"')), { critical: 1, high: 1, [INVALID_SUPPRESSION]: 1, suppressed: 0 });

  const expired = entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2026-10-12');
  assert.deepEqual(count(expired), { critical: 1, high: 1, [STALE_SUPPRESSION]: 1, suppressed: 0 });
  assert.deepEqual(parseSuppressions(expired, { today: TODAY }), { active: [], expired: [{ id: 'GHSA-aaaa-aaaa-aaaa', line: 1 }], invalid: [] });
  // The date is the day it stops, at 00:00 UTC: in force the evening before, over on the day.
  const until = entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2026-10-14');
  assert.equal(count(until, new Date('2026-10-13T23:59:59Z')).high, undefined);
  assert.equal(count(until, new Date('2026-10-14T00:00:00Z')).high, 1);

  assert.equal(MAX_DAYS_AHEAD, 90);
  const invalid = {
    'no reason': entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2026-11-30', null),
    'an empty reason': entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2026-11-30', 'reason = "  "'),
    'no date': entry('GHSA-aaaa-aaaa-aaaa', null),
    '91 days ahead': entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2027-01-12'),
    'a date that does not exist': entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2026-11-31'),
    'a date in another form': entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = "2026-11-30"'),
    'a key twice': `${entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2026-11-30')}\nid = "GHSA-bbbb-bbbb-bbbb"`,
    'a key it does not know': `${entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2026-11-30')}\nignore = true`,
  };
  for (const [what, toml] of Object.entries(invalid)) {
    assert.deepEqual(count(toml), { critical: 1, high: 1, [INVALID_SUPPRESSION]: 1, suppressed: 0 }, what);
  }
  assert.deepEqual(count(entry('GHSA-aaaa-aaaa-aaaa', 'ignoreUntil = 2027-01-11')), { critical: 1, suppressed: 1 });

  const others = ['[[PackageOverrides]]', 'name = "left-pad"', 'ignore = true', '', entry('GHSA-bbbb-bbbb-bbbb', 'ignoreUntil = 2026-11-30')].join('\n');
  assert.deepEqual(parseSuppressions(others, { today: TODAY }), { active: [{ id: 'GHSA-bbbb-bbbb-bbbb', line: 5 }], expired: [], invalid: [1, 2, 3] });
  assert.deepEqual(count(others), { high: 1, [INVALID_SUPPRESSION]: 3, suppressed: 1 });
  assert.deepEqual(parseSuppressions('id = "GHSA-aaaa-aaaa-aaaa"\n', { today: TODAY }).invalid, [1]);

  assert.deepEqual(count(entry('GHSA-zzzz-zzzz-zzzz', 'ignoreUntil = 2026-11-30')), { critical: 1, high: 1, [STALE_SUPPRESSION]: 1, suppressed: 0 });

  // Read against the real day, as the static stage reads it: an entry may be dated up to 90 days after the day it was
  // written.
  assert.deepEqual(parseSuppressions(fs.readFileSync(path.join(root, CONFIG_FILE), 'utf8'), { today: new Date() }).invalid, []);
});

test('the count: per severity, once per vulnerability of a package version, with its place', () => {
  for (const [score, rule] of [['10.0', 'critical'], ['9.0', 'critical'], ['8.9', 'high'], ['7.0', 'high'], ['6.9', 'medium'], ['4.0', 'medium'], ['3.9', 'low'], ['0.0', 'low']]) {
    assert.equal(severityOf({ ids: ['X'], max_severity: score }), rule, score);
  }
  assert.equal(severityOf({ ids: ['X', 'Y'], max_severity: '' }, [{ id: 'X', database_specific: { severity: 'MODERATE' } }, { id: 'Y', database_specific: { severity: 'HIGH' } }, { id: 'Z', database_specific: { severity: 'CRITICAL' } }]), 'high');
  assert.equal(severityOf({ ids: ['MAL-2026-1'], max_severity: '' }, [{ id: 'MAL-2026-1' }]), UNRATED);
  assert.equal(severityOf({ ids: ['MAL-2026-1'] }, []), UNRATED);

  const lock = lockfilePackages(LOCK);
  assert.deepEqual([lock.lines.get('@scope/tool@1.2.3'), lock.lines.get('left-pad@1.3.0'), lock.lines.get('sheet@0.20.3'), lock.plain], [9, 12, 15, 2]);
  assert.equal(lock.lines.has('not-a-package@9.9.9'), false, 'the snapshots section is not the packages section');
  assert.throws(() => lockfilePackages('lockfileVersion: 9\n'), /has no "packages:" section/);

  const imports = [
    { file: 'supabase/functions/a/index.ts', line: 3, ecosystem: 'npm', name: 'zod', spec: '3.23.8', pinned: true },
    { file: 'supabase/functions/b/index.ts', line: 7, ecosystem: 'npm', name: 'zod', spec: '3.23.8', pinned: true },
    { file: 'supabase/functions/a/index.ts', line: 1, ecosystem: 'npm', name: '@supabase/supabase-js', spec: '2', pinned: false },
    { file: 'supabase/functions/b/index.ts', line: 1, ecosystem: 'npm', name: '@supabase/supabase-js', spec: '2', pinned: false },
    { file: 'supabase/functions/b/index.ts', line: 2, ecosystem: 'npm', name: 'chalk', spec: '', pinned: false },
    { file: 'supabase/functions/b/index.ts', line: 3, ecosystem: 'jsr', name: '@std/path', spec: '1.0.6', pinned: true },
  ];
  const found = [
    { source: 'lockfile', name: 'sheet', version: '0.20.3', ids: ['GHSA-1'], severity: 'high' },
    { source: 'lockfile', name: 'sheet', version: '0.20.3', ids: ['GHSA-2'], severity: 'high' },
    { source: 'lockfile', name: 'left-pad', version: '1.3.0', ids: ['GHSA-3'], severity: 'low' },
    { source: 'imports', name: 'zod', version: '3.23.8', ids: ['GHSA-4'], severity: 'critical' },
    { source: 'imports', name: 'zod', version: '3.23.8', ids: ['MAL-5'], severity: UNRATED },
  ];
  const { findings, bySource } = findingsOf({ found, imports, lock, suppressions: { active: [], expired: [], invalid: [] } });
  const { rules } = tally(findings);
  assert.deepEqual(
    Object.fromEntries(Object.entries(rules).map(([rule, r]) => [rule, [r.count, ...r.places]])),
    {
      critical: [1, 'supabase/functions/a/index.ts:3', 'supabase/functions/b/index.ts:7'],
      high: [2, 'pnpm-lock.yaml:15', 'pnpm-lock.yaml:15'],
      low: [1, 'pnpm-lock.yaml:12'],
      [UNRATED]: [1, 'supabase/functions/a/index.ts:3', 'supabase/functions/b/index.ts:7'],
      [UNCHECKED]: [1, 'supabase/functions/b/index.ts:3'],
      [UNPINNED]: [2, 'supabase/functions/a/index.ts:1', 'supabase/functions/b/index.ts:1', 'supabase/functions/b/index.ts:2'],
    }
  );
  assert.deepEqual(bySource, { lockfile: 3, imports: 2 });
});

test('run(): counts a whole scan, and throws for one it could not read', async () => {
  const files = {
    [LOCKFILE]: LOCK,
    [CONFIG_FILE]: ['[[IgnoredVulns]]', 'id = "CVE-2026-9999"', 'ignoreUntil = 2026-11-30', 'reason = "not reached: the function never calls it"', ''].join('\n'),
    'supabase/functions/a/index.ts': "import { z } from 'npm:zod@3.23.8';\nimport { createClient } from 'https://esm.sh/@supabase/supabase-js@2';\n",
    'functions/rx/relay.js': 'export const onRequest = () => new Response("ok");\n',
  };
  /** A ctx whose scanner answers `answer({ lockfilePath, sbomPath })` with `{ code, stderr, output }`; `calls` keeps what it was started with. */
  const ctxFor = (dir, answer, calls = []) => ({
    root: dir,
    tmp: fs.mkdtempSync(path.join(dir, 'tmp-')),
    rel: (file) => file,
    exec: async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args[0] === '--version') return { code: 0, signal: null, stdout: 'osv-scanner version: 2.6.0\nosv-scalibr version: 0.5.2\n', stderr: '' };
      const lockfiles = args.flatMap((arg, i) => (arg === '--lockfile' ? [args[i + 1]] : []));
      const said = answer({ lockfilePath: lockfiles[0], sbomPath: lockfiles[1] ?? null });
      if (said.output !== undefined) fs.writeFileSync(args[args.indexOf('--output-file') + 1], typeof said.output === 'string' ? said.output : JSON.stringify(said.output));
      return { code: said.code, signal: said.signal ?? null, stdout: '', stderr: said.stderr ?? '' };
    },
  });
  const results = ({ lockfilePath, sbomPath }, lockPackages = LOCK_PACKAGES, importPackages = [pkg('zod', '3.23.8')]) => ({
    results: [{ source: { path: lockfilePath, type: 'lockfile' }, packages: lockPackages }, ...(sbomPath ? [{ source: { path: sbomPath, type: 'sbom' }, packages: importPackages }] : [])],
  });
  const vulnerable = [pkg('@scope/tool', '1.2.3'), pkg('left-pad', '1.3.0', [[['GHSA-high-high-high'], ['CVE-2026-1'], '7.5'], [['GHSA-supp-ress-edxx'], ['CVE-2026-9999', 'GHSA-supp-ress-edxx'], '9.8']]), pkg('sheet', '0.20.3', [[['GHSA-medi-medi-medi'], [], '5.3']])];

  const dir = tree(files);
  const calls = [];
  let sbom;
  const ok = await run(
    ctxFor(dir, (paths) => {
      sbom = JSON.parse(fs.readFileSync(paths.sbomPath, 'utf8'));
      return { code: 1, output: results(paths, vulnerable, [pkg('zod', '3.23.8', [[['GHSA-crit-crit-crit'], [], '9.1']])]) };
    }, calls),
    { today: TODAY }
  );
  assert.equal(ok.version, '2.6.0');
  assert.deepEqual(
    Object.fromEntries(Object.entries(tally(ok.findings).rules).map(([rule, r]) => [rule, [r.count, ...r.places]])),
    { critical: [1, 'supabase/functions/a/index.ts:1'], high: [1, 'pnpm-lock.yaml:12'], medium: [1, 'pnpm-lock.yaml:15'], [UNPINNED]: [1, 'supabase/functions/a/index.ts:2'] }
  );
  assert.deepEqual(ok.metrics, { packages: 3, 'packages-not-checked': 0, 'import-places': 2, 'imports-checked': 1, 'vulnerabilities-in-lockfile': 2, 'vulnerabilities-in-imports': 1, suppressed: 1, 'vulnerabilities-drift': 0 });
  const carDir = tree({ ...files, [CONTEXT_FILE]: JSON.stringify({ version: 1, files: ['supabase/functions/a/index.ts'], lockfile: [] }) });
  const car = await run(ctxFor(carDir, (paths) => ({ code: 1, output: results(paths, vulnerable, [pkg('zod', '3.23.8', [[['GHSA-crit-crit-crit'], [], '9.1']])]) })), { today: TODAY });
  const carRules = tally(car.findings).rules;
  assert.deepEqual([carRules.high.drift, carRules.high.notes, carRules.critical.drift, carRules.medium.drift], [1, ['left-pad@1.3.0 GHSA-high-high-high'], undefined, 1]);
  assert.equal(car.metrics['vulnerabilities-drift'], 2);
  for (const finding of ok.findings) assert.deepEqual(Object.keys(finding).filter((key) => !['rule', 'severity', 'file', 'line', 'count'].includes(key)), []);
  assert.deepEqual(sbom.components, [{ type: 'library', name: 'zod', version: '3.23.8', purl: 'pkg:npm/zod@3.23.8' }]);
  const scan = calls.find((call) => call[1] === 'scan');
  assert.deepEqual(scan.slice(0, 3), ['osv-scanner', 'scan', 'source']);
  assert.equal(scan[scan.indexOf('--lockfile') + 1], path.join(dir, LOCKFILE));
  assert.match(scan[scan.lastIndexOf('--lockfile') + 1], /edge-imports\.cdx\.json$/);
  // An empty config of its own: otherwise the scanner obeys the osv-scanner.toml beside the lockfile, reason or no reason.
  const config = scan[scan.indexOf('--config') + 1];
  assert.notEqual(config, path.join(dir, CONFIG_FILE));
  assert.equal(fs.readFileSync(config, 'utf8'), '');
  for (const flag of ['--all-packages', '--format', '--verbosity']) assert.ok(scan.includes(flag), flag);

  const scoped = tree({ ...files, 'supabase/functions/a/index.ts': "import { c } from 'https://esm.sh/@supabase/supabase-js@2.45.4';\n" });
  let purl;
  await run(ctxFor(scoped, (paths) => {
    purl = JSON.parse(fs.readFileSync(paths.sbomPath, 'utf8')).components[0].purl;
    return { code: 0, output: results(paths, LOCK_PACKAGES, [pkg('@supabase/supabase-js', '2.45.4')]) };
  }), { today: TODAY });
  assert.equal(purl, 'pkg:npm/%40supabase/supabase-js@2.45.4');

  const unpinnedOnly = tree({ ...files, 'supabase/functions/a/index.ts': "import { c } from 'https://esm.sh/@supabase/supabase-js@2';\n" });
  const alone = [];
  const clean = await run(ctxFor(unpinnedOnly, (paths) => ({ code: 0, output: results(paths) }), alone), { today: TODAY });
  assert.equal(alone.find((call) => call[1] === 'scan').filter((arg) => arg === '--lockfile').length, 1);
  assert.deepEqual(Object.keys(tally(clean.findings).rules), [STALE_SUPPRESSION, UNPINNED]);

  const unconfigured = { ...files };
  delete unconfigured[CONFIG_FILE];
  const noToml = await run(ctxFor(tree(unconfigured), (paths) => ({ code: 1, output: results(paths, vulnerable, [pkg('zod', '3.23.8', [[['GHSA-crit-crit-crit'], [], '9.1']])]) })), { today: TODAY });
  assert.deepEqual(Object.fromEntries(Object.entries(tally(noToml.findings).rules).map(([rule, r]) => [rule, r.count])), { critical: 2, high: 1, medium: 1, [UNPINNED]: 1 });
  assert.equal(noToml.metrics.suppressed, 0);

  const fails = async (answer, expected, overrides = {}) => {
    const scratch = tree(Object.fromEntries(Object.entries({ ...files, ...overrides }).filter(([, text]) => text !== null)));
    for (const [name, text] of Object.entries(overrides)) if (text === null) fs.rmSync(path.join(scratch, name), { recursive: true, force: true });
    await assert.rejects(run(ctxFor(scratch, answer), { today: TODAY }), (error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /dial tcp|querybatch|SCANNER SAID/, 'the scanner\'s own words are not kept');
      return true;
    });
  };
  // AS MEASURED: no network is exit 127, and a JSON with every package and no vulnerability is still written.
  await fails((paths) => ({ code: 127, stderr: 'Error during extraction: (extracting as vulnmatch/osvdev) max retries exceeded: attempt 4: request failed: Post "https://api.osv.dev/v1/querybatch": dial tcp: lookup api.osv.dev', output: results(paths) }), /^the OSV database could not be reached \(OSV-Scanner exited 127\), so nothing was checked$/);
  await fails(() => ({ code: 127, stderr: 'SCANNER SAID: failed to resolve path' }), /^OSV-Scanner exited 127: it broke before it could report$/);
  await fails(() => ({ code: 128, stderr: 'SCANNER SAID: No package sources found' }), /exited 128/);
  await fails(() => ({ code: null, signal: 'SIGKILL' }), /was killed by SIGKILL/);
  await fails((paths) => ({ code: 1, stderr: 'SCANNER SAID: something', output: results(paths, vulnerable) }), /reported an error and exited 1/);
  await fails(() => ({ code: 0 }), /left no JSON that can be read \(ENOENT\)/);
  await fails(() => ({ code: 0, output: 'not json' }), /left no JSON that can be read/);
  await fails(() => ({ code: 0, output: { packages: [] } }), /not the JSON expected \(results\)/);
  await fails((paths) => ({ code: 0, output: { results: [{ source: { path: paths.sbomPath, type: 'sbom' }, packages: [pkg('zod', '3.23.8')] }] } }), /checked 0 packages of pnpm-lock\.yaml, which holds at least 2/);
  await fails((paths) => ({ code: 0, output: results(paths, [pkg('left-pad', '1.3.0')]) }), /checked 1 package of pnpm-lock\.yaml, which holds at least 2/);
  await fails((paths) => ({ code: 0, output: results(paths, LOCK_PACKAGES, []) }), /did not check 1 of the 1 packages the functions import/);
  await fails((paths) => ({ code: 0, output: results(paths, LOCK_PACKAGES, [{ package: { name: 'zod', version: '3.23.8', ecosystem: '' } }]) }), /did not check 1 of the 1 packages/);
  await fails((paths) => ({ code: 0, output: results(paths, vulnerable) }), /exited 0 and its output lists 3 vulnerabilities: the two disagree/);
  await fails((paths) => ({ code: 1, output: results(paths) }), /exited 1 and its output lists 0 vulnerabilities: the two disagree/);
  await fails((paths) => ({ code: 1, output: results(paths, [...LOCK_PACKAGES, { package: { name: 'x', version: '1.0.0', ecosystem: 'npm' }, vulnerabilities: [{ id: 'GHSA-x' }] }]) }), /lists a vulnerability in no group/);
  const lockless = await run(ctxFor(tree({ ...files, [LOCKFILE]: '' }), () => ({ code: 0 })), { today: TODAY }).then(() => null, (error) => error.message);
  assert.match(String(lockless), /pnpm-lock\.yaml has no "packages:" section/, 'an empty lockfile still fails');
  fs.rmSync(path.join(dir, LOCKFILE));
  assert.match((await run(ctxFor(dir, () => ({ code: 0 })), { today: TODAY })).notApplicable, /^no product adapter: the root holds none of pnpm-lock\.yaml, package-lock\.json, npm-shrinkwrap\.json, yarn\.lock$/);
  await assert.rejects(run(ctxFor(tree({ ...unconfigured, [`${CONFIG_FILE}/x`]: '' }), () => ({ code: 0 })), { today: TODAY }), /^Error: osv-scanner\.toml cannot be read \(EISDIR\)$/);
  await fails(() => ({ code: 0 }), /the folder functions is not there/, { functions: null });

  const bare = tree(files);
  await assert.rejects(
    run({ ...ctxFor(bare, () => ({ code: 0 })), exec: async () => { throw new Error('osv-scanner cannot be started (ENOENT)'); } }, { today: TODAY }),
    /OSV-Scanner is not on this machine: it is in the runner image/
  );

  const linked = tree({ 'real/pnpm-lock.yaml': LOCK });
  fs.symlinkSync(path.join(linked, 'real'), path.join(linked, 'link'));
  const viaLink = readScan(results({ lockfilePath: path.join(linked, 'real/pnpm-lock.yaml'), sbomPath: null }), { lockfilePath: path.join(linked, 'link/pnpm-lock.yaml'), atLeast: 2 });
  assert.equal(viaLink.packages, 3);
});

test('the baseline: enforce, with critical and high held and medium and low reported', () => {
  const baseline = readBaseline(BASELINE_DIRS, 'osv');
  assert.equal(baseline.mode, 'enforce');
  for (const held of ['critical', 'high', UNRATED, UNPINNED, INVALID_SUPPRESSION]) assert.ok(!(held in baseline.reportOnly), `${held} is under reportOnly: it is not held`);
  for (const reported of ['medium', 'low', UNCHECKED, STALE_SUPPRESSION]) assert.ok(reported in baseline.reportOnly, `${reported} has no reason under reportOnly`);
  assert.equal(baseline.rules[INVALID_SUPPRESSION] ?? 0, 0);
});

test('#1781: drift is reported on a car run and fails a release', () => {
  const bumped = LOCK.replace('  left-pad@1.3.0:', '  left-pad@1.3.1:');
  assert.deepEqual(lockfileChanges(LOCK, bumped), ['left-pad@1.3.1']);
  assert.deepEqual(lockfileChanges(LOCK, LOCK), []);
  const ctxDir = tree({ 'c.json': JSON.stringify({ version: 1, files: ['a.js'], lockfile: ['left-pad@1.3.1'] }) });
  assert.deepEqual(readContextFile(path.join(ctxDir, 'c.json')).changed.lockfile, ['left-pad@1.3.1']);
  assert.equal(branchOf(null), null);
  assert.equal(branchOf({ files: ['a.js'] }).lockfile, null);
  assert.equal(branchOf({ files: [CONFIG_FILE], lockfile: [] }), null);

  const lock = lockfilePackages(LOCK);
  const none = { active: [], expired: [], invalid: [] };
  const imports = [{ file: 'supabase/functions/a/index.ts', line: 3, ecosystem: 'npm', name: 'zod', spec: '3.23.8', pinned: true }];
  const found = [
    { source: 'lockfile', name: 'left-pad', version: '1.3.0', ids: ['CVE-2026-7', 'GHSA-new1-new1-new1'], severity: 'high' },
    { source: 'imports', name: 'zod', version: '3.23.8', ids: ['GHSA-zod1-zod1-zod1'], severity: 'high' },
  ];
  const judged = (findings, release) => {
    const dir = tree({ 'baseline/osv.json': JSON.stringify({ tool: 'osv', mode: 'enforce', rules: { high: 1 } }) });
    const result = { tool: 'osv', mode: 'enforce', status: 'ok', reason: null, version: '2.6.0', seconds: 1, metrics: {}, ...tally(findings) };
    fs.mkdirSync(path.join(dir, 'report/static'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'report/static/osv.json'), JSON.stringify(result));
    return verdict({ reportDir: path.join(dir, 'report'), baselineDir: path.join(dir, 'baseline'), release });
  };

  const strict = findingsOf({ found, imports, lock, suppressions: none });
  assert.equal(strict.drift, 0);
  assert.equal(judged(strict.findings, false).verdict, 'FAILED');

  const untouched = findingsOf({ found, imports, lock, suppressions: none, branch: branchOf({ files: ['apps/web/src/a.js'], lockfile: [] }) });
  assert.equal(untouched.drift, 2);
  const car = judged(untouched.findings, false);
  assert.equal(car.verdict, 'PASSED');
  const high = car.tools[0].rules.find((r) => r.rule === 'high');
  assert.deepEqual([high.change, high.drift, high.notes], ['drift', 2, ['left-pad@1.3.0 GHSA-new1-new1-new1', 'zod@3.23.8 GHSA-zod1-zod1-zod1']]);
  assert.equal(car.counts.drift, 1);

  const release = judged(untouched.findings, true);
  assert.equal(release.verdict, 'FAILED');
  assert.equal(release.tools[0].increases[0].rule, 'high');
  assert.equal(release.counts.drift, undefined);

  for (const branch of [branchOf({ files: [LOCKFILE], lockfile: ['left-pad@1.3.0'] }), branchOf({ files: ['supabase/functions/a/index.ts'], lockfile: [] })]) {
    const own = findingsOf({ found, imports, lock, suppressions: none, branch });
    assert.equal(own.drift, 1);
    assert.equal(judged(own.findings, false).verdict, 'FAILED');
  }
  assert.equal(findingsOf({ found, imports, lock, suppressions: none, branch: branchOf({ files: [LOCKFILE] }) }).drift, 1);

  const summary = { branch: 'feat/1-x', staticAnalysis: brief(car) };
  const first = driftNotice(summary);
  assert.deepEqual(first.notes, ['left-pad@1.3.0 GHSA-new1-new1-new1', 'zod@3.23.8 GHSA-zod1-zod1-zod1']);
  assert.match(first.text, /osv · high 2, baseline 1.*feat\/1-x.*left-pad@1\.3\.0 GHSA-new1-new1-new1/);
  assert.deepEqual(driftNotice(summary, new Set(['left-pad@1.3.0 GHSA-new1-new1-new1'])).notes, ['zod@3.23.8 GHSA-zod1-zod1-zod1']);
  assert.equal(driftNotice(summary, new Set(first.notes)), null);
  assert.equal(driftNotice({ staticAnalysis: { tools: [{ tool: 'osv' }] } }), null);
});
