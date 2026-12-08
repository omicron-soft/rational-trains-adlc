// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { SECRET_FILE_TEXT } from '../../cloud-reviewer/lib/scrub.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

/** What node --test, jest and Vitest take by default, by name; a test/ folder the copy never carries (.gitattributes). */
const TAKEN = /^(?:test|spec|test-.+|.+[._-]test|.+\.spec)\.[cm]?[jt]sx?$/;
const takenByDefault = (rel) => rel.split('/').includes('__tests__') || TAKEN.test(path.posix.basename(rel));
/** A public path products --import (ci/public-paths.json): run as a test file it passes with none and prints nothing. */
const ALLOWED = new Set(['lib/test-names.mjs']);
const URL_WITH_PASSWORD = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#@:]+:[^\s/?#@]+@/i;
const credentialShaped = (text) => SECRET_FILE_TEXT.test(text) || URL_WITH_PASSWORD.test(text);
/** CHANGELOG.md is the release's, never a car's (the queue refuses a car's edit: rt#605): its old entry waits for the release to reword it. */
const RELEASE_REWORDS = Object.freeze([['CHANGELOG.md', "**Bootstrap never prints a URL's user or password** (#333)"]]);
const waitsForRelease = (rel, line) => RELEASE_REWORDS.some(([file, entry]) => file === rel && line.includes(entry));

const SKIPPED = new Set(['.git', 'node_modules', 'test']);
/** The files a product's copy carries: the system's tree, its test folders left out; read from disk, a cloud run has no .git. */
const copied = (dir = systemRoot(), rel = '') =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const at = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) return SKIPPED.has(e.name) ? [] : copied(path.join(dir, e.name), at);
    return e.isFile() ? [at] : [];
  });

// protects: a product's bare node --test, jest or vitest collects no file of the copy (the rehearsal's red main)
test('no file the copy carries is one a default test glob takes, lib/test-names.mjs alone allowed', () => {
  for (const rel of ['ci/test-scope.mjs', 'a/b.test.js', 'a/b-test.mjs', 'a/b_test.cjs', 'a/test.js', 'a/b.spec.tsx', 'a/spec.ts', 'a/__tests__/b.js', 'quality/check-views/test-scope.mjs']) assert.equal(takenByDefault(rel), true, rel);
  for (const rel of ['ci/run-scope.mjs', 'quality/check-views/scope.mjs', 'lib/latest.mjs', 'ci/contest.mjs', 'docs/test-plan.md', 'ci/tests-x.mjs']) assert.equal(takenByDefault(rel), false, rel);
  const files = copied();
  assert.ok(files.includes('lib/test-names.mjs') && files.length > 100, 'the system tracked here');
  assert.deepEqual(files.filter(takenByDefault).filter((rel) => !ALLOWED.has(rel)), []);
});

// protects: a product's pre-push secret guard has nothing to flag in the copy's Markdown
test("no Markdown the copy carries holds a credential-shaped string", () => {
  const sample = ['https://', 'user', ':', 'token', '@host/x'].join('');
  for (const text of [sample, `a push to \`${['https://dev', ':<token>@github.com/'].join('')}\``, ['_auth', 'Token=abc'].join('')]) assert.equal(credentialShaped(text), true, text);
  for (const text of ['https://host/…', 'ssh://git@github.com/o/r', 'git@github.com:o/r.git', 'https://x-access-token@host']) assert.equal(credentialShaped(text), false, text);
  const shaped = copied()
    .filter((rel) => rel.endsWith('.md'))
    .flatMap((rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8').split('\n').flatMap((line, i) => (credentialShaped(line) && !waitsForRelease(rel, line) ? [`${rel}:${i + 1}`] : [])));
  assert.deepEqual(shaped, []);
  assert.equal(waitsForRelease('docs/a.md', "- **Bootstrap never prints a URL's user or password** (#333)"), false, 'only the release file waits');
});
