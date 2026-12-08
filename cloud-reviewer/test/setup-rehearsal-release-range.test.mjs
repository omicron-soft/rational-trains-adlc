import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { candidate, FACTORY, names, OWNER, published, stateOf, world } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { lineOf, LISTED, releasedIn } from '../../train/setup/rehearsal-repos.mjs';
import { pathsOf } from '../../train/setup/rehearsal-report.mjs';

// protects: [1983-83201d] the release check walks both paths #1982's range promises into N+1, the release before and the last of the line before, each on a repository of its own; one that fails is ❌ by its name, the other still walked, and a resume ends both green with their times in the report
test('[1983-83201d] --release-check runs the release before → N+1 and the last of the line before → N+1, and fails naming the path that failed', async () => {
  const w = world();
  const built = candidate('0.8.0', '0.8.1', '0.7.9');
  published(w, { n: '0.8.0', from: built.candidate, artifact: built.n, line: built.line });
  const check = ['--release-check', '--from', built.candidate, '--source', FACTORY, '--walk', 'v0.1.0,v0.8.0'];
  const [one, two, , own, five] = names(5);
  w.set({ updateFailsFrom: '0.7.9' });
  const failed = await w.run(check);
  assert.equal(failed.code, 1, failed.text);
  assert.match(failed.text, new RegExp(`^✅ ${OWNER}/${own}: v0\\.8\\.0, .*, and v0\\.7\\.9, the last of the line before, verified and released as N is \\(#1983\\)$`, 'm'));
  assert.ok(w.calls().some((l) => l.startsWith(`gh release download v0.7.9 --repo ${FACTORY} `)), 'the last of the line before is the system\'s own release');
  assert.match(failed.text, new RegExp(`^❌ ${five} update: update\\.mjs --yes exit 1: update: the trial stopped$`, 'm'));
  assert.match(failed.text, new RegExp(`^✅ the release before, v0\\.8\\.0 → v0\\.8\\.1: ${one} via a checkout, \\d+ s; ${two} via the plugin, \\d+ s$`, 'm'));
  assert.match(failed.text, new RegExp(`^❌ the last of the line before, v0\\.7\\.9 → v0\\.8\\.1: ${five} via a checkout, update\\.mjs --yes exit 1: update: the trial stopped$`, 'm'));
  assert.deepEqual(stateOf(w).repos.map((/** @type {any} */ r) => [r.name, Boolean(r.line)]), [...names(3), five].map((n) => [n, n === five]));

  w.set({ updateFailsFrom: null });
  const done = await w.run(check);
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, new RegExp(`^✅ ${five} update: update\\.mjs --yes from the copy at v0\\.7\\.9, the system's own release, the last of the line before: the copy at v0\\.8\\.1, nothing left for a person, the check green$`, 'm'));
  for (const rung of ['health', 'remove', 'delete']) assert.match(done.text, new RegExp(`^✅ ${five} ${rung}: `, 'm'), rung);
  assert.ok(!done.text.includes(`${five} rollback:`), 'the line path updates, and never rolls back');
  const report = w.report();
  assert.match(report, new RegExp(`^## ${five} \\(local, via a checkout, the last of the line before\\)$`, 'm'));
  assert.match(report, new RegExp(`^The paths into v0\\.8\\.1 \\(#1983\\), each by its update rung, its mark and its time:\\n\\n- ✅ the release before, v0\\.8\\.0 → v0\\.8\\.1: ${one} via a checkout, \\d+ s; ${two} via the plugin, \\d+ s\\n- ✅ the last of the line before, v0\\.7\\.9 → v0\\.8\\.1: ${five} via a checkout, \\d+ s$`, 'm'));
});

// protects: [1983-83201d] the last of the line before is read from #1982's rule: its own repository where it differs from the release before, the release before's update where they are one, and none for a target that declares no range or a line before with no release
test('[1983-83201d] lineOf: the last of the line before, the release before itself, or why no path is walked', () => {
  assert.deepEqual(lineOf(['0.7.8', '0.7.9', '0.8.0'], '0.8.0', '0.8.1'), { from: '0.7.9' });
  assert.deepEqual(lineOf(['0.7.8', '0.7.9'], '0.7.9', '0.8.0'), { same: true, why: 'the release before is the last of 0.7: its update is this path too' });
  assert.deepEqual(lineOf(['0.2.0'], '0.2.0', '0.3.0'), { why: 'v0.3.0 declares no supported range (#1982)' });
  assert.deepEqual(lineOf(['0.8.0'], '0.8.0', '0.8.1'), { why: 'no release of 0.7 is known' });
});

// protects: [1983-83201d] PR #2037 C1 C2: a listing that fails, or that fills its limit and may leave the line before out, is a reason the path is not read, never an empty list that walks no path
test('[1983-83201d] releasedIn: a failed listing and a full one are refused, a whole one read', () => {
  const answering = (/** @type {() => string} */ out) => /** @type {any} */ ({ io: { gh: out } });
  const tags = (/** @type {number} */ n) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ tagName: `v0.8.${i}` })));
  assert.deepEqual(releasedIn(answering(() => { throw Object.assign(new Error('Command failed: gh'), { stderr: 'HTTP 502: Bad Gateway' }); }), FACTORY), { why: `gh release list --repo ${FACTORY}: HTTP 502: Bad Gateway` });
  assert.deepEqual(releasedIn(answering(() => 'not json'), FACTORY), { why: `gh release list --repo ${FACTORY}: no list read` });
  assert.deepEqual(releasedIn(answering(() => tags(LISTED)), FACTORY), { why: `gh release list --repo ${FACTORY} listed ${LISTED} releases, its limit: older ones are not read` });
  assert.deepEqual(releasedIn(answering(() => JSON.stringify([{ tagName: 'v0.7.9' }, { tagName: 'nightly' }, { tagName: 'v0.8.0' }])), FACTORY), { versions: ['0.7.9', '0.8.0'] });
});

// protects: [1983-83201d] PR #2037 S1: a release check stopped before its repositories were made reads each path ⏳, never ✅ with nothing behind it
test('[1983-83201d] pathsOf: a path with no repository made reads ⏳', () => {
  const c = /** @type {any} */ ({ state: { check: true, system: { initial: '0.8.0', target: '0.8.1', line: { from: '0.7.9' } }, repos: [] } });
  assert.deepEqual(pathsOf(c), ['⏳ the release before, v0.8.0 → v0.8.1: no repository of it made yet', '⏳ the last of the line before, v0.7.9 → v0.8.1: no repository of it made yet']);
});
