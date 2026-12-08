import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { DATE, names, OWNER, published, stateOf, world } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { STATE } from '../../train/setup/rehearsal.mjs';
import { releaseCheck } from './rehearsal-release-helpers.mjs';

// protects: #1095 a token that may not delete leaves every repository, the releases' too, to the owner as a listed step: exit 4, never ❌ and never marked deleted; once the owner deleted them, the same command reads them gone and exits 0; the plugin channel's removal clears Claude Code's cache from both of its own profiles
test('#1095 --release-check: repositories it may not delete are handed to the owner, exit 4, and read gone on the next run; the plugin cache is cleared', async () => {
  const w = world();
  published(w);
  w.set({ refuseDelete: true });
  const r = await w.run(releaseCheck());
  assert.equal(r.code, 4, r.text);
  const [one, two, three, own] = names(4);
  assert.doesNotMatch(r.text, /^❌/m);
  for (const name of [one, two, three]) assert.match(r.text, new RegExp(`^➖ ${name} delete: left for the owner to delete, every rung before it ✅: gh repo delete ${OWNER}/${name}: HTTP 403: Must have admin rights to Repository\\. .* needs the "delete_repo" scope\\. `, 'm'));
  assert.match(r.text, new RegExp(`^➖ ${OWNER}/${own}, the rehearsal's releases, left for the owner to delete: gh repo delete ${OWNER}/${own}: HTTP 403`, 'm'));
  const step = ['  gh auth refresh -s delete_repo', ...[one, two, three, own].map((n) => `  gh repo delete ${OWNER}/${n} --yes`)].join('\n');
  assert.ok(r.text.includes(`every other rung is ✅), then --release-check again, which reads them gone:\n${step}`), r.text);
  assert.equal(stateOf(w).system.deleted, undefined, 'never marked deleted');
  assert.match(stateOf(w).system.owed, /delete_repo/);
  assert.ok(w.report().includes(`Left for the owner to delete (4), once every other rung passed:\n\n\`\`\`\ngh auth refresh -s delete_repo\n${[one, two, three, own].map((n) => `gh repo delete <owner>/${n} --yes`).join('\n')}\n\`\`\``), w.report());
  assert.match(w.report(), /^\| delete \| ➖ \| /m);
  const done = stateOf(w).repos.find((/** @type {any} */ x) => x.name === two).removal.done;
  for (const who of ['profile', 'teammate']) {
    assert.ok(done.includes(`the ${who}'s plugin cache`), who);
    assert.ok(!fs.existsSync(path.join(w.scratch, `${two}.profiles`, who, '.claude', 'plugins', 'cache', 'rational-delivery')), `the ${who}'s cache gone`);
  }

  for (const name of [one, two, three, own]) fs.rmSync(path.join(w.hub, OWNER, `${name}.git`), { recursive: true });
  const again = await w.run(releaseCheck());
  assert.equal(again.code, 0, again.text);
  for (const name of [one, two, three]) assert.match(again.text, new RegExp(`^✅ ${name} delete: ${OWNER}/${name} is gone from GitHub, deleted by its owner$`, 'm'));
  assert.match(again.text, new RegExp(`^✅ ${OWNER}/${own} is gone from GitHub, deleted by its owner, the rehearsal's releases with it$`, 'm'));
  assert.doesNotMatch(again.text, /Left for the owner/);
  assert.equal(stateOf(w).system.owed, undefined);
  assert.equal(stateOf(w).system.deleted, `${DATE}T09:30:00.000Z`);
});

// protects: #1095 the releases' repository alone refused is handed over the same way, the product repositories deleted; given the scope, the next run deletes it itself
test("#1095 --release-check: the releases' repository alone refused is handed over, then deleted on the next run", async () => {
  const w = world();
  published(w);
  const [one, two, three, own] = names(4);
  w.set({ refuseDelete: [own] });
  const r = await w.run(releaseCheck());
  assert.equal(r.code, 4, r.text);
  for (const name of [one, two, three]) assert.match(r.text, new RegExp(`^✅ ${name} delete: ${OWNER}/${name} deleted from GitHub$`, 'm'));
  assert.ok(r.text.includes(`  gh auth refresh -s delete_repo\n  gh repo delete ${OWNER}/${own} --yes`), r.text);
  w.set({ refuseDelete: [] });
  const again = await w.run(releaseCheck());
  assert.equal(again.code, 0, again.text);
  assert.match(again.text, new RegExp(`^✅ ${OWNER}/${own} deleted from GitHub, the rehearsal's releases with it$`, 'm'));
  assert.deepEqual(fs.readdirSync(path.join(w.hub, OWNER)).filter((f) => f.endsWith('.git')), ['my-product.git']);
});

// protects: #1095 a product repository still owed once the releases' repository is deleted resumes the check, never a fresh rehearsal that drops it
test('#1095 --release-check: the releases deleted and one repository still owed resumes the check, and reads it gone', async () => {
  const w = world();
  published(w);
  const [one, , , own] = names(4);
  w.set({ refuseDelete: [one] });
  const r = await w.run(releaseCheck());
  assert.equal(r.code, 4, r.text);
  assert.match(r.text, new RegExp(`^✅ ${OWNER}/${own} deleted from GitHub, the rehearsal's releases with it$`, 'm'));
  fs.rmSync(path.join(w.hub, OWNER, `${one}.git`), { recursive: true });
  const before = w.calls().filter((l) => l.startsWith('gh repo create')).length;
  const again = await w.run(releaseCheck());
  assert.equal(again.code, 0, again.text);
  assert.match(again.text, new RegExp(`^✅ ${one} delete: ${OWNER}/${one} is gone from GitHub, deleted by its owner$`, 'm'));
  assert.equal(w.calls().filter((l) => l.startsWith('gh repo create')).length, before, 'no fresh rehearsal made');
});

// protects: #1095 --delete that finds no rehearsal repository left drops the releases from the state too, so the next --release-check starts afresh instead of refusing again
test('#1095 --delete with nothing left on GitHub clears the state, and --release-check is no longer refused', async () => {
  const w = world();
  fs.mkdirSync(w.scratch, { recursive: true });
  const own = names(4)[3];
  fs.writeFileSync(path.join(w.scratch, STATE), `${JSON.stringify({ date: DATE, owner: OWNER, check: true, created: true, repos: [{ name: names(1)[0], tasks: [], rungs: {} }], system: { name: own, repo: `${OWNER}/${own}`, dir: path.join(w.scratch, own), initial: '0.2.0', target: '0.3.0' } })}\n`);
  const gone = await w.run(['--delete', '--owner', OWNER]);
  assert.equal(gone.code, 0, gone.text);
  assert.match(gone.text, /nothing to delete$/);
  assert.equal(stateOf(w).system, undefined);
  assert.deepEqual(stateOf(w).repos, []);
  const r = await w.run(releaseCheck());
  assert.doesNotMatch(r.text, /refused/);
});

// protects: #1247 C1 a repository the owner's listing misses (a token that cannot see it, past the listing's limit) stays owed: only GitHub's not-found by its name reads it gone
test('#1247 a repository the listing misses stays owed until GitHub no longer finds it by name', async () => {
  const w = world();
  published(w);
  const [one] = names(1);
  w.set({ refuseDelete: [one], unlisted: [one] });
  const r = await w.run(releaseCheck());
  assert.equal(r.code, 4, r.text);
  assert.match(r.text, new RegExp(`^➖ ${one} delete: left for the owner to delete, every rung before it ✅: gh repo delete ${OWNER}/${one}: HTTP 403`, 'm'));
  assert.ok(w.calls().includes(`gh repo view ${OWNER}/${one} --json name`));
});
