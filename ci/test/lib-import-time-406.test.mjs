// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { NAMES_ENV } from '../../lib/test-names.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const LIB = path.join(systemRoot(), 'lib');
/** `new URL('<a literal>', import.meta.url)`: the form Vite rewrites into an http: URL under jsdom. */
const VITE_REWRITES = /new URL\(\s*(['"`])[^'"`]*\1\s*,\s*import\.meta\.url\s*\)/;
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** The lines of `text` Vite's asset transform would rewrite. @param {string} text */
const rewritten = (text) => text.split('\n').flatMap((line, i) => (VITE_REWRITES.test(line) ? [i + 1] : []));

/** Node with a load hook that does to every module under `roots` what Vitest's jsdom transform does to such a URL. */
function importLikeJsdom(file, roots) {
  const dir = tmp('rt-406-hooks-');
  const hooks = path.join(dir, 'hooks.mjs');
  fs.writeFileSync(
    hooks,
    `const ROOTS = ${JSON.stringify(roots.map((r) => pathToFileURL(r).href + '/'))};
export async function load(url, context, next) {
  const result = await next(url, context);
  if (result.format !== 'module' || !ROOTS.some((r) => url.startsWith(r))) return result;
  const text = typeof result.source === 'string' ? result.source : new TextDecoder().decode(result.source);
  const source = text.replace(/new URL\\((['"\`])([^'"\`]*)\\1,\\s*import\\.meta\\.url\\)/g, (_, q, rel) => 'new URL(' + JSON.stringify('/@fs' + new URL(rel, url).pathname) + ", 'http://localhost:3000/')");
  return { ...result, source, shortCircuit: true };
}
`,
  );
  const register = path.join(dir, 'register.mjs');
  fs.writeFileSync(register, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(hooks).href)});\n`);
  return spawnSync(process.execPath, ['--import', pathToFileURL(register).href, '--input-type=module', '-e', 'await import(process.argv[1]);', pathToFileURL(file).href], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...NAMES_ENV } });
}

// protects: a product's jsdom test that imports lib/config.mjs loads its tests, not 0 (rt#406)
test('lib/config.mjs and lib/test-names.mjs import under a Vitest-jsdom-shaped load; the old form fails there', () => {
  for (const file of ['config.mjs', 'test-names.mjs']) {
    const r = importLikeJsdom(path.join(LIB, file), [systemRoot()]);
    assert.equal(r.status, 0, `${file}: ${r.stderr}`);
  }
  const planted = tmp('rt-406-planted-');
  fs.writeFileSync(path.join(planted, 'old.mjs'), "import { fileURLToPath } from 'node:url';\nexport const DISPATCH = fileURLToPath(new URL('../train/dispatch.mjs', import.meta.url));\n");
  const old = importLikeJsdom(path.join(planted, 'old.mjs'), [planted]);
  assert.notEqual(old.status, 0);
  assert.match(old.stderr, /ERR_INVALID_URL_SCHEME/);
});

// protects: no module of lib/ builds a path the import-time way Vite rewrites
test('no file of lib/ builds a path from new URL(…, import.meta.url), and a planted one is found', () => {
  assert.deepEqual(rewritten("import x from 'y';\nconst A = fileURLToPath(new URL('../a.mjs', import.meta.url));\n"), [2]);
  assert.deepEqual(rewritten('const A = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");\n'), []);
  const found = fs.readdirSync(LIB).filter((f) => f.endsWith('.mjs')).flatMap((f) => rewritten(fs.readFileSync(path.join(LIB, f), 'utf8')).map((line) => `lib/${f}:${line}`));
  assert.deepEqual(found, []);
});
