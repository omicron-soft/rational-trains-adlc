import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { SHARED, TOP, treeFiles } from '../../lib/boundary.mjs';
import { ALLOWED, COUPLINGS_FOLLOW_UP, OLD_PATHS_FOLLOW_UP } from './dry-check-allowlist.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { boundaryPaths } from '../../move/paths.mjs';
import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { PRODUCT, readProduct } from './fixtures/product.mjs';
import { OLD_ANALYTICS_LANDING, OLD_ANALYTICS_SOURCE } from '../../quality/tile-check.mjs';
import { OLD_REPORT_PRODUCT_FOLDERS } from '../../lib/config.mjs';
import { OLD_INSTALL_FILTERS } from '../runner-tag.mjs';

const root = productRoot();

const SYSTEM = 'rational-trains/';
const HANDED_IN = 'rational-trains/lib/product.mjs';

const productDirs = (top = TOP, shared = SHARED) =>
  Object.entries(top)
    .filter(([entry, e]) => e.side === 'product' && entry.endsWith('/') && !entry.startsWith('.') && !shared[entry])
    .map(([entry]) => entry);

/**
 * The product's paths and package scopes, read from the tree.
 * @param {string[]} files
 * @param {(file: string) => string} read
 * @param {string[]} [dirs]
 */
function productNames(files, read, dirs = productDirs()) {
  const paths = new Set();
  const scopes = new Set();
  for (const file of files) {
    if (file.startsWith(SYSTEM)) continue;
    const dir = dirs.find((d) => file.startsWith(d));
    const rest = dir ? file.slice(dir.length).split('/') : [];
    if (rest.length > 1) paths.add(`${dir}${rest[0]}`);
    if (/(?:^|\/)package\.json$/.test(file)) {
      let name;
      try {
        name = JSON.parse(read(file)).name;
      } catch {
        continue; // not a manifest a scope can be read from
      }
      if (typeof name === 'string' && /^@[\w.-]+\//.test(name)) scopes.add(name.slice(0, name.indexOf('/') + 1));
    }
  }
  return { paths: [...paths].sort(), scopes: [...scopes].sort() };
}

// The first product's own folders and scope, as its legacy constants keep them: the fixture is made up, so a new
// literal of the real names must still be a stray (#2082).
const firstNames = () => ({
  paths: [path.dirname(OLD_ANALYTICS_SOURCE), path.dirname(OLD_ANALYTICS_LANDING), ...OLD_REPORT_PRODUCT_FOLDERS],
  scopes: [...new Set(OLD_INSTALL_FILTERS.map((f) => f.slice(0, f.indexOf('/') + 1)))],
});

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '\\\\?/');

function namePattern({ paths, scopes }) {
  const parts = [...paths.map((p) => `${escape(p)}(?![\\w-])`), ...scopes.map((s) => `${escape(s)}[\\w-]`)];
  return parts.length ? new RegExp(parts.join('|')) : /(?!)/;
}

const CODE = /\.(?:[cm]?[jt]sx?|sh|ya?ml|toml|conf|sql)$|Dockerfile$/;

function codeOfLine(file, line) {
  if (!CODE.test(file)) return line;
  const opener = file.endsWith('.sql') ? /^\s*(?:--|\/\*|\*)/ : /^\s*(?:\/\/|#|\*|\/\*)/;
  if (opener.test(line)) return '';
  return line.replace(/\s\/\/\s.*$/, '');
}

// A relative specifier that climbs to the repository's root (a test is three folders down, a fixture four) and does not
// come back into rational-trains/.
const importsProduct = (line) =>
  [...String(line).matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)['"]((?:\.\.\/){3,}[^'"]*)['"]/g)].some(([, spec]) => !spec.replace(/^(?:\.\.\/)+/, '').startsWith(SYSTEM));

function coveredBy(file, line, allowed = ALLOWED) {
  const fits = (e) => (e.path.endsWith('/') ? file.startsWith(e.path) : file === e.path) && (!e.phrase || line.includes(e.phrase)) && !(e.imports === false && importsProduct(line));
  return allowed.find((e) => !e.path.endsWith('/') && fits(e)) ?? allowed.find((e) => e.path.endsWith('/') && fits(e)) ?? null;
}

/**
 * Every line under rational-trains/ that names a product path, product.mjs and comments aside.
 * @param {string[]} files
 * @param {(file: string) => string} read
 * @param {RegExp} pattern
 * @returns {{ file: string, number: number, line: string }[]}
 */
function dryHits(files, read, pattern) {
  const hits = [];
  for (const file of files) {
    if (!file.startsWith(SYSTEM) || file === HANDED_IN) continue;
    let text;
    try {
      text = read(file);
    } catch {
      continue; // listed, then removed by a test running beside this one
    }
    String(text)
      .split('\n')
      .forEach((line, i) => {
        if (pattern.test(codeOfLine(file, line))) hits.push({ file, number: i + 1, line });
      });
  }
  return hits;
}

// Whether a made-up tree uses the fixture's names is its test's business, so a folder of samples is never idle (#2082).
const folderSamples = (e) => e.kind === 'fixture' && e.path.endsWith('/');

function dryProblems(files, read, allowed = ALLOWED, dirs = productDirs(), names = productNames(files, read, dirs)) {
  const pattern = namePattern(names);
  const used = new Set();
  const stray = [];
  for (const hit of dryHits(files, read, pattern)) {
    const entry = coveredBy(hit.file, hit.line, allowed);
    if (entry) used.add(entry);
    else stray.push(`${hit.file}:${hit.number}: ${hit.line.trim().slice(0, 120)}`);
  }
  const idle = allowed.filter((e) => !used.has(e) && !folderSamples(e)).map((e) => `${e.path}${e.phrase ? ` (${e.phrase})` : ''}`);
  return { stray, idle };
}

test('#1551 nothing under rational-trains/ names a product path but through product.mjs or the allowlist', () => {
  // The allowlist names places as a product holds the system; at the root its own entries take that folder.
  const hostedTop = new Set(boundaryPaths().flatMap((p) => (p.path.startsWith(SYSTEM) ? [] : [p.path.split('/')[0]])));
  const files = systemPrefix() ? treeFiles(root) : treeFiles(root).filter((f) => !hostedTop.has(f.split('/')[0]) && f !== PRODUCT_FILE).map((f) => `${SYSTEM}${f}`);
  const read = (f) => fs.readFileSync(path.join(root, systemPrefix() ? f : f.slice(SYSTEM.length)), 'utf8');
  assert.ok(files.filter((f) => f.startsWith(SYSTEM)).length > 300, 'the walk found the system');
  const fixture = productNames(treeFiles(PRODUCT), readProduct);
  const first = firstNames();
  const names = { paths: [...new Set([...fixture.paths, ...first.paths])].sort(), scopes: [...new Set([...fixture.scopes, ...first.scopes])].sort() };
  const conf = readProduct('rational-trains.product.conf');
  for (const key of ['RT_APP_DIR', 'RT_QA_DIR']) {
    const value = conf.match(new RegExp(`^${key}=(.+)$`, 'm'))?.[1];
    assert.ok(value && names.paths.includes(value), `${key}=${value} is one of the product paths the check reads from the tree`);
  }
  assert.ok(names.scopes.length > 0, "the product's package scope is read");
  const { stray, idle } = dryProblems(files, read, ALLOWED, productDirs(), names);
  assert.deepEqual(stray, [], `product paths under rational-trains/: hand them in through rational-trains/lib/product.mjs (a product fact), or argue an entry in rational-trains/ci/test/dry-check-allowlist.mjs:\n  ${stray.join('\n  ')}`);
  assert.deepEqual(idle, [], `dry-check entries that cover nothing any more: remove them\n  ${idle.join('\n  ')}`);
});

test('#1551 every entry argues, and what must end names its follow-up', () => {
  const ends = { 'old-path': OLD_PATHS_FOLLOW_UP, couples: COUPLINGS_FOLLOW_UP, prose: COUPLINGS_FOLLOW_UP };
  for (const e of ALLOWED) {
    assert.ok(e.path.startsWith(SYSTEM), `${e.path}: an entry is a place under ${SYSTEM}`);
    assert.ok(e.why.length > 80, `${e.path}: an entry carries its argument`);
    assert.match(e.kind, /^(?:fixture|schema|record|boundary|old-path|couples|prose)$/, `${e.path}: a kind`);
    assert.equal(e.followUp, ends[e.kind], `${e.path} (${e.kind}): ${ends[e.kind] ? `names #${ends[e.kind]}` : 'needs no follow-up'}`);
    if (e.path.endsWith('/') && e.kind === 'fixture') assert.equal(e.imports, false, `${e.path}: a folder of samples never covers an import of the product's code`);
  }
});

test('#1551 the check: a planted literal fails, a comment and product.mjs do not', () => {
  const tree = {
    'web/site/a.js': '',
    'web/site/package.json': '{ "name": "@acme/site" }',
    'lab/runner/x.mjs': '',
    'notes/top.md': '',
    'rational-trains/lib/product.mjs': "const app = 'web/site';",
    'rational-trains/train/a.mjs': "// web/site is where the app lives\nconst x = 1; // web/site, said\nconst y = 'web/site/src';",
    'rational-trains/train/b.mjs': 'const re = /^web\\/site\\//;\nconst z = "web/sites";',
    'rational-trains/train/c.sh': 'pnpm --filter "@acme/site..." install',
    'rational-trains/train/d.sql': "-- lab/runner is the product's\nSELECT 'lab/runner'",
    'rational-trains/train/test/t.mjs': "w('web/site/x.js', '');\nimport { q } from '../../../web/site/a.js';",
  };
  const files = Object.keys(tree);
  const read = (f) => tree[f];
  const top = { 'web/': { side: 'product' }, 'lab/': { side: 'product' }, 'notes/': { side: 'product' }, 'rational-trains/': { side: 'system' }, '.hidden/': { side: 'product' } };
  const dirs = productDirs(top, { 'notes/': 'shared' });
  assert.deepEqual(dirs, ['web/', 'lab/'], 'the shared and the hidden folders are not product paths');
  assert.deepEqual(productNames(files, read, dirs), { paths: ['lab/runner', 'web/site'], scopes: ['@acme/'] });
  const where = (allowed) => dryProblems(files, read, allowed, dirs).stray.map((s) => s.split(': ')[0]);
  assert.deepEqual(where([]), ['rational-trains/train/a.mjs:3', 'rational-trains/train/b.mjs:1', 'rational-trains/train/c.sh:1', 'rational-trains/train/d.sql:2', 'rational-trains/train/test/t.mjs:1', 'rational-trains/train/test/t.mjs:2']);
  const samples = { path: 'rational-trains/train/test/', kind: 'fixture', imports: false, why: 'w' };
  assert.deepEqual(where([samples]).filter((s) => s.includes('/test/')), ['rational-trains/train/test/t.mjs:2'], "a fixture folder covers its samples, never an import of the product's code");
  const own = { path: 'rational-trains/train/test/t.mjs', kind: 'old-path', why: 'w' };
  assert.equal(coveredBy('rational-trains/train/test/t.mjs', "import { q } from '../../../web/site/a.js';", [samples, own]), own, "a file's own entry first");
  const phrase = { path: 'rational-trains/train/a.mjs', phrase: "'web/site/src'", kind: 'couples', why: 'w' };
  const { stray, idle } = dryProblems(files, read, [phrase, { path: 'rational-trains/train/gone.mjs', kind: 'record', why: 'w' }], dirs);
  assert.ok(!stray.some((s) => s.startsWith('rational-trains/train/a.mjs')), 'a phrase entry covers its line');
  assert.deepEqual(idle, ['rational-trains/train/gone.mjs'], 'an entry that covers nothing is said');
  assert.equal(codeOfLine('x.md', '// web/site'), '// web/site', 'prose has no comments to skip');
});

// protects: a folder of samples stays listed whatever names its made-up trees use, while every other idle entry is still said
test('[2082-59f312] a fixture folder that covers nothing is never idle; a fixture file or another kind of folder is', () => {
  const tree = { 'web/site/a.js': '', 'rational-trains/train/a.mjs': 'const x = 1;' };
  const entries = [
    { path: 'rational-trains/train/test/', kind: 'fixture', imports: false, why: 'w' },
    { path: 'rational-trains/quality/check.mjs', kind: 'fixture', why: 'w' },
    { path: 'rational-trains/train/old/', kind: 'old-path', why: 'w' },
  ];
  const { stray, idle } = dryProblems(Object.keys(tree), (f) => tree[f], entries, ['web/']);
  assert.deepEqual(stray, []);
  assert.deepEqual(idle, ['rational-trains/quality/check.mjs', 'rational-trains/train/old/']);
});
