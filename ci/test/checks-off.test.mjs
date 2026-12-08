import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as checks from '../../lib/seams/checks.mjs';

const factOf = (values) => (key) => values[key] ?? null;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-checks-off-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'app'));
  return root;
}

function off(where) {
  assert.equal(typeof checks.checksOff, 'function', 'checksOff must expose the checks the trains skip');
  const result = checks.checksOff(where);
  assert.ok(Array.isArray(result), 'the off checks are a list');
  return result;
}

test('[2104-cb847b] explicit none lists each skipped check and the static baselines, even when scripts exist', (t) => {
  const root = fixture(t);
  const manifest = JSON.stringify({ scripts: { lint: 'lint', 'format:check': 'format', typecheck: 'types' } });
  fs.writeFileSync(path.join(root, 'package.json'), manifest);
  fs.writeFileSync(path.join(root, 'app/package.json'), manifest);
  const result = off({ app: 'app', root, fact: factOf({ lint: 'none', formatCheck: 'none', typecheck: 'none', staticBaselines: 'none' }) });
  assert.equal(result.length, 4);
  const text = result.join('; ');
  for (const variable of ['RT_LINT', 'RT_FORMAT_CHECK', 'RT_TYPECHECK', 'RT_STATIC_BASELINES']) assert.ok(text.includes(`${variable}=none`), text);
  for (const name of ['lint', 'format', 'typecheck', 'baselines']) assert.ok(text.includes(name), text);
});

test('[2104-cb847b] missing scripts name the app and root manifests; runnable commands, scripts and declarations are omitted', (t) => {
  const root = fixture(t);
  const result = off({ app: 'app', root, fact: factOf({ staticBaselines: 'baselines' }) });
  assert.equal(result.length, 3);
  const text = result.join('; ');
  for (const reason of ['no lint script in app/package.json', 'no format:check script in package.json', 'no typecheck script in app/package.json']) assert.ok(text.includes(reason), text);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { 'format:check': 'format' } }));
  fs.writeFileSync(path.join(root, 'app/package.json'), JSON.stringify({ scripts: { lint: 'lint', typecheck: 'types' } }));
  assert.deepEqual(off({ app: 'app', root, fact: factOf({ staticBaselines: 'baselines' }) }), []);
  fs.writeFileSync(path.join(root, 'types.json'), JSON.stringify({ check: 'types', command: 'mypy app' }));
  assert.deepEqual(off({ app: 'app', root, fact: factOf({ lint: 'cmd:ruff check .', formatCheck: 'cmd:ruff format --check .', typecheck: 'types.json', staticBaselines: 'baselines' }) }), []);
});

test('[2104-cb847b] an unreadable declaration is reported without throwing or losing other off checks', (t) => {
  const root = fixture(t);
  for (const contents of [null, '{ invalid json']) {
    if (contents != null) fs.writeFileSync(path.join(root, 'lint.json'), contents);
    let result;
    assert.doesNotThrow(() => {
      result = off({ app: 'app', root, fact: factOf({ lint: 'lint.json', formatCheck: 'none', typecheck: 'none', staticBaselines: 'none' }) });
    });
    assert.equal(result.length, 4);
    assert.match(result.join('; '), /lint: its declaration cannot be read/);
    for (const variable of ['RT_FORMAT_CHECK', 'RT_TYPECHECK', 'RT_STATIC_BASELINES']) assert.ok(result.join('; ').includes(`${variable}=none`));
  }
});
