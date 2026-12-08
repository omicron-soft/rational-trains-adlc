import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { candidate, dir, FACTORY, git, names, OWNER, published, stateOf, world } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { releaseCheck } from './rehearsal-release-helpers.mjs';

/** The candidate one commit later, as the next release PR's head is. */
const nextCandidate = () => {
  const at = fs.mkdtempSync(path.join(dir, 'next-'));
  git(dir, 'clone', '-q', candidate().candidate, at);
  git(at, 'commit', '-q', '--allow-empty', '-m', 'the next release');
  return at;
};
const created = (/** @type {ReturnType<typeof world>} */ w) => w.calls().filter((l) => l.startsWith('gh repo create')).length;

// protects: #1247 L2 a check left owing deletions, or under way, is never resumed for another candidate: refused while it owes, then what it owed read gone by name and a fresh rehearsal runs the new candidate's update, health and rollback
test('#1247 --release-check for another candidate never resumes the last check: refused while it owes or runs, then rehearsed afresh', async () => {
  const next = nextCandidate();
  const nextCheck = ['--release-check', '--from', next, '--source', FACTORY, '--walk', 'v0.1.0,v0.2.0'];
  const v = world();
  published(v);
  v.set({ installFails: true });
  assert.equal((await v.run(releaseCheck())).code, 1);
  const busy = await v.run(nextCheck);
  assert.equal(busy.code, 2, busy.text);
  assert.match(busy.text, /^rehearsal: the release check in \S+ cannot go on for this candidate: the candidate is another commit, [0-9a-f]{12}, and its notes did not move since [0-9a-f]{12}\nrehearsal: refused, nothing done: the release check in \S+ was made for another candidate \(v0\.3\.0 at [0-9a-f]{12}\) and is under way: --delete it first, or give another --scratch; then --release-check again$/);

  const w = world();
  published(w);
  w.set({ refuseDelete: true });
  const first = await w.run(releaseCheck());
  assert.equal(first.code, 4, first.text);
  assert.equal(stateOf(w).system.commit, git(candidate().candidate, 'rev-parse', 'HEAD'));
  const old = names(4);
  const before = created(w);
  const owed = await w.run(nextCheck);
  assert.equal(owed.code, 2, owed.text);
  assert.ok(owed.text.includes(`and what it left for the owner to delete is still there. From a terminal of yours, then --release-check again:\n  gh auth refresh -s delete_repo\n${old.map((n) => `  gh repo delete ${OWNER}/${n} --yes`).join('\n')}`), owed.text);
  assert.equal(created(w), before, 'nothing made');

  for (const name of old) fs.rmSync(path.join(w.hub, OWNER, `${name}.git`), { recursive: true });
  const fresh = await w.run(nextCheck);
  assert.equal(fresh.code, 4, fresh.text);
  for (const name of old) assert.match(fresh.text, new RegExp(`^✅ ${OWNER}/${name} is gone from GitHub, deleted by its owner$`, 'm'));
  assert.equal(created(w), before + 4, 'a fresh rehearsal made');
  const [five, six] = names(8).slice(4);
  for (const name of [five, six]) for (const rung of ['update', 'health', 'rollback']) assert.match(fresh.text, new RegExp(`^✅ ${name} ${rung}: `, 'm'), `${name} ${rung}`);
  assert.equal(stateOf(w).system.commit, git(next, 'rev-parse', 'HEAD'));
});

// protects: #1247 L3 a --delete that drops a check's releases from its state leaves no state a later check resumes to exit 0: refused while the owed repository stands, rehearsed afresh once GitHub finds it no more
test('#1247 --release-check after a --delete that kept one owed repository: refused while it stands, then a fresh rehearsal', async () => {
  const w = world();
  published(w);
  const [one] = names(1);
  w.set({ refuseDelete: [one] });
  const r = await w.run(releaseCheck());
  assert.equal(r.code, 4, r.text);
  assert.ok(stateOf(w).system.deleted);
  w.type([one]);
  const kept = await w.run(['--delete', '--owner', OWNER]);
  assert.equal(kept.code, 1, kept.text);
  assert.deepEqual([stateOf(w).repos.map((/** @type {any} */ x) => x.name), stateOf(w).system], [[one], undefined]);
  const before = created(w);
  const owed = await w.run(releaseCheck());
  assert.equal(owed.code, 2, owed.text);
  assert.match(owed.text, new RegExp(`made for another candidate \\(its releases no longer recorded\\), and what it left for the owner to delete is still there\\. .*\\n  gh auth refresh -s delete_repo\\n  gh repo delete ${OWNER}/${one} --yes$`));
  assert.equal(created(w), before, 'nothing made');

  fs.rmSync(path.join(w.hub, OWNER, `${one}.git`), { recursive: true });
  const fresh = await w.run(releaseCheck());
  assert.equal(fresh.code, 0, fresh.text);
  assert.equal(created(w), before + 4, 'a fresh rehearsal made');
  for (const rung of ['update', 'health', 'rollback']) assert.match(fresh.text, new RegExp(`^✅ ${names(5)[4]} ${rung}: `, 'm'), rung);
});

// protects: [1813-ef0dfe] N+1 is built from the candidate's commit alone: its checkout's uncommitted work is said, kept in the report, and never in the release
test("[1813-ef0dfe] a candidate with uncommitted work: the rehearsal says N+1 leaves it out", async () => {
  const w = world();
  published(w);
  const dirty = fs.mkdtempSync(path.join(dir, 'dirty-'));
  git(dir, 'clone', '-q', candidate().candidate, dirty);
  fs.appendFileSync(path.join(dirty, 'CHANGELOG.md'), '- mine, not committed\n');
  fs.writeFileSync(path.join(dirty, 'notes.txt'), 'mine\n');
  const r = await w.run(['--create', '--owner', OWNER, '--count', '1', '--initial', 'v0.2.0', '--target', 'v0.3.0', '--from', dirty, '--source', FACTORY]);
  assert.equal(r.code, 0, r.text);
  const said = /^⚠️ (N\+1 leaves out the 2 uncommitted change\(s\) in the candidate's checkout: it is built from its commit ([0-9a-f]{7,}) alone)$/m.exec(r.text);
  assert.ok(said && git(dirty, 'rev-parse', 'HEAD').startsWith(said[2]), r.text);
  assert.ok(w.report().includes(`the candidate's (${said[1]}).`), w.report());
  assert.doesNotMatch(git(stateOf(w).system.dir, 'show', 'v0.3.0:CHANGELOG.md'), /mine, not committed/);
  const clean = world();
  published(clean);
  const r2 = await clean.run(['--create', '--owner', OWNER, '--count', '1', '--initial', 'v0.2.0', '--target', 'v0.3.0', '--from', candidate().candidate, '--source', FACTORY]);
  assert.equal(r2.code, 0, r2.text);
  assert.doesNotMatch(r2.text, /uncommitted/);
});
