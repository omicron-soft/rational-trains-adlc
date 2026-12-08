// The to-do list's writer (#1293) against a local bare repository: written by push, never forced, no edit lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../../lib/test-names.mjs';
import { applyChange, archiveDone, listOf, placeOf, readList, reconcile, writeChange } from '../../train/todo-list.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../train/todo-list.mjs');
const PLACE = placeOf('git origin rt/todo TODO.md');
const at = new Date('2026-11-19T10:00:00Z');
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-todo-test-'));
  const bare = path.join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  git(bare, 'config', 'receive.denyNonFastForwards', 'true');
  const clone = (name) => {
    const dir = path.join(root, name);
    execFileSync('git', ['clone', '-q', bare, dir], { stdio: 'ignore' });
    for (const [k, v] of [['user.name', name], ['user.email', `${name}@example.invalid`], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
    return dir;
  };
  const seed = clone('seed');
  fs.writeFileSync(path.join(seed, 'README.md'), 'product\n');
  git(seed, 'add', 'README.md');
  git(seed, 'commit', '-q', '-m', 'start');
  git(seed, 'push', '-q', 'origin', 'main');
  const a = clone('a');
  const b = clone('b');
  writeChange(a, PLACE, { kind: 'init' }, { now: () => at });
  const archive = () => git(bare, 'show', 'rt/todo:TODO.archive.md');
  return { root, bare, seed, a, b, list: () => git(bare, 'show', 'rt/todo:TODO.md'), archive, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function byHand(w, edit) {
  git(w.seed, 'fetch', '-q', 'origin', 'rt/todo');
  git(w.seed, 'checkout', '-q', '-B', 'rt/todo', 'origin/rt/todo');
  const file = path.join(w.seed, 'TODO.md');
  fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')));
  git(w.seed, 'commit', '-q', '-am', 'by hand');
  git(w.seed, 'push', '-q', 'origin', 'rt/todo');
}

const revOf = (body, words) => listOf(body).flatMap((s) => s.items).find((i) => i.md.includes(words)).rev;
const cli = (dir, ...args) => spawnSync(process.execPath, [CLI, '--repo', dir, ...args], { encoding: 'utf8' });

test('two writers interleaved between their read and their push: both changes stand, and no push is forced', () => {
  const w = world();
  try {
    const r = writeChange(w.a, PLACE, { kind: 'add', section: 'candidates', text: 'A: the archive' }, { now: () => at, beforePush: (n) => n === 1 && writeChange(w.b, PLACE, { kind: 'add', section: 'Candidates', text: 'B: the reader' }) });
    assert.deepEqual([r.pushed, r.attempts], [true, 2], 'the first push was refused, the second re-read and re-applied');
    assert.match(w.list(), /- \[ \] B: the reader\n- \[ \] A: the archive/);
    assert.equal(git(w.bare, 'rev-list', '--count', 'rt/todo'), '3', 'init, B, A: every commit a child of the last');
    const tick = writeChange(w.b, PLACE, { kind: 'tick', match: 'the archive', expect: revOf(w.list(), 'A: the archive'), evidence: 'PR #1' }, { beforePush: (n) => n === 1 && writeChange(w.a, PLACE, { kind: 'add', section: 'On the side', text: 'C: unrelated' }) });
    assert.equal(tick.attempts, 2);
    assert.match(w.archive(), /## Candidates for cars\n\n- \[x\] A: the archive \*\*Done:\*\* PR #1/);
    assert.doesNotMatch(w.list(), /A: the archive/, 'the tick and its move to the archive are one commit');
    assert.match(w.list(), /- \[ \] C: unrelated/, 'an unrelated change made meanwhile is kept');
  } finally {
    w.done();
  }
});

test('the same item changed by another writer: the second change is refused, never laid over the first', () => {
  const w = world();
  try {
    writeChange(w.a, PLACE, { kind: 'add', section: 'Waits', text: 'Decide the archive' });
    const rev = revOf(w.list(), 'Decide the archive');
    const competing = (change) => (n) => n === 1 && writeChange(w.b, PLACE, change);
    assert.throws(() => writeChange(w.a, PLACE, { kind: 'tick', match: 'Decide', expect: rev, evidence: 'mine' }, { beforePush: competing({ kind: 'tick', match: 'Decide', expect: rev, evidence: 'theirs' }) }), /changed since it was read/, 'other evidence is a conflict');
    assert.match(w.archive(), /\*\*Done:\*\* theirs$/m);
    assert.doesNotMatch(w.list() + w.archive(), /mine/);
    const same = writeChange(w.a, PLACE, { kind: 'tick', match: 'Decide', expect: rev, evidence: 'theirs' });
    assert.deepEqual([same.pushed, same.note], [false, 'already ticked with this evidence'], 'the same tick is already so');
    writeChange(w.a, PLACE, { kind: 'add', section: 'Waits', text: 'Name the branch' });
    const name = revOf(w.list(), 'Name the branch');
    assert.throws(() => writeChange(w.a, PLACE, { kind: 'edit', match: 'Name the branch', expect: name, text: 'Name the branch rt/todo' }, { beforePush: competing({ kind: 'edit', match: 'Name the branch', expect: name, text: 'Name the branch todo' }) }), /changed since it was read/);
    assert.match(w.list(), /- \[ \] Name the branch todo$/m);
  } finally {
    w.done();
  }
});

test('a target changed before the first fetch, a missing match and an ambiguous one are refused; nothing is pushed', () => {
  const w = world();
  try {
    writeChange(w.a, PLACE, { kind: 'add', section: 'Candidates', text: 'Move #529 to git' });
    writeChange(w.a, PLACE, { kind: 'add', section: 'Candidates', text: 'Move the wiki to git' });
    const stale = revOf(w.list(), '#529');
    writeChange(w.b, PLACE, { kind: 'edit', match: '#529', expect: stale, text: 'Move #529 to git, then close it' });
    const head = git(w.bare, 'rev-parse', 'rt/todo');
    assert.throws(() => writeChange(w.a, PLACE, { kind: 'tick', match: '#529', expect: stale, evidence: 'x' }), /changed since it was read/);
    assert.throws(() => writeChange(w.a, PLACE, { kind: 'tick', match: 'nothing like it', expect: stale, evidence: 'x' }), /no item matches/);
    assert.throws(() => writeChange(w.a, PLACE, { kind: 'tick', match: 'to git', expect: stale, evidence: 'x' }), /2 items match/);
    assert.throws(() => writeChange(w.a, PLACE, { kind: 'add', section: 'Nowhere', text: 'x' }), /names 0 sections/);
    assert.equal(git(w.bare, 'rev-parse', 'rt/todo'), head);
  } finally {
    w.done();
  }
});

test('--show names an already-solved item, an overlapping one and a contradicting one as such', () => {
  const body = ['## Ждёт Owner', '- [x] **Ship the git kind of the setting** for RT_TODO_LIST **Done:** #1293', '## Candidates for cars', '- [ ] **Archive of done items** moves ticked items out of the list', '- [ ] ~~Write the list through the Discussion API~~ superseded: a push is refused when the remote moved', '<!-- - [ ] Ship the setting git kind, hidden -->'].join('\n');
  const s = listOf(body);
  assert.deepEqual(s.map((x) => [x.label, x.items.length]), [['Intro', 0], ['Waits for you', 1], ['Candidates for cars', 2]], 'RU and EN headings read as the Factory Center reads them; a commented item is none');
  const v = (c) => reconcile(s, c).verdict;
  assert.equal(v('the git kind for #1293'), 'already solved');
  assert.equal(v('an archive of the done items, moved out of the list'), 'overlap');
  assert.equal(v('write the list through the Discussion API with a re-read'), 'contradiction');
  assert.equal(v('a dashboard for reviewers'), 'new');
  assert.equal(applyChange(body, { kind: 'add', section: 'Ждёт', text: 'A question' }).body.split('\n')[2], '- [ ] A question');
});

// protects: a Next stage line naming a car ticked in place of the car's own candidate (#1411)
test('reconcile: a car named in Next stage and in Candidates reconciles to its candidate, and names the other hit', () => {
  const s = listOf(['## Next stage: the trains', '- [ ] Train #1296 (v0.7.33): cars #1411, #1409', '## Candidates for cars', '- [ ] The to-do writer drops continuation lines #1411', '## On the side', '- [ ] Unrelated'].join('\n'));
  const r = reconcile(s, '#1411 The to-do writer: --edit deletes continuation lines');
  assert.deepEqual([r.verdict, r.section, r.item], ['overlap', 'Candidates for cars', 'The to-do writer drops continuation lines #1411']);
  assert.deepEqual(r.also.map((a) => a.section), ['Next stage: the trains']);
  assert.equal(reconcile(s, 'Train #1296').section, 'Next stage: the trains', 'a train only Next stage names stays there');
  const gone = listOf('## Candidates for cars\n- [x] An old candidate #1411 **Done:** #9').map((x) => ({ ...x, title: `${x.title}, archived`, archived: true }));
  const live = reconcile([...listOf('## Waits for you\n- [ ] Decide #1411'), ...gone], '#1411 the writer');
  assert.deepEqual([live.verdict, live.section], ['overlap', 'Waits for you'], 'an archived candidate never outranks a live item');
});

// protects: --edit on an item with indented text deleting that text and reporting it pushed (#1411)
test('--edit on an item that runs over several lines is refused and writes nothing', () => {
  const w = world();
  try {
    writeChange(w.a, PLACE, { kind: 'add', section: 'Candidates', text: 'Move #529 to git' });
    byHand(w, (t) => t.replace('- [ ] Move #529 to git\n', '- [ ] Move #529 to git\n  the why: two sessions erased it\n'));
    const rev = revOf(w.list(), '#529');
    const head = git(w.bare, 'rev-parse', 'rt/todo');
    const r = cli(w.a, '--place', PLACE.value, '--edit', '#529', '--expect', rev, 'Move #529 to git, then close it');
    assert.deepEqual([r.status, /refused: item [0-9a-f]{10} runs over 2 lines, and --edit writes one: edit it by hand/.test(r.stderr)], [1, true], r.stderr);
    assert.equal(git(w.bare, 'rev-parse', 'rt/todo'), head);
    assert.match(w.list(), /- \[ \] Move #529 to git\n {2}the why: two sessions erased it\n/);
  } finally {
    w.done();
  }
});

test('a write refreshes the snapshot; main or a train branch moving past it makes --show say so', () => {
  const w = world();
  try {
    writeChange(w.a, PLACE, { kind: 'add', section: 'Candidates', text: 'One' }, { now: () => at });
    const main = git(w.bare, 'rev-parse', 'main');
    assert.match(w.list(), new RegExp(`^<!-- snapshot -->\\n\\*\\*Snapshot\\*\\* 2026-11-19 10:00 UTC: \`main\` \`${main.slice(0, 12)}\` · no train branch outside it\\n<!-- /snapshot -->`));
    const fresh = cli(w.a, '--place', PLACE.value, '--show', '--item', 'One');
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.match(fresh.stdout, /Snapshot: current/);
    assert.match(fresh.stdout, /- overlap: One → [0-9a-f]{10} "One"/);
    git(w.seed, 'commit', '-q', '--allow-empty', '-m', 'moved');
    git(w.seed, 'push', '-q', 'origin', 'main', 'main:train/0.9.1');
    git(w.seed, 'commit', '-q', '--allow-empty', '-m', 'a car');
    git(w.seed, 'push', '-q', 'origin', 'HEAD:train/0.9.1');
    const behind = cli(w.a, '--place', PLACE.value, '--show');
    assert.match(behind.stdout, /Snapshot: behind: main moved past it: [0-9a-f]{12} then, [0-9a-f]{12} now; train\/0\.9\.1 is new since it/);
    writeChange(w.a, PLACE, { kind: 'add', section: 'Candidates', text: 'Two' });
    assert.match(w.list(), /`train\/0\.9\.1` `[0-9a-f]{12}` \(1 ahead\)/);
    assert.equal(readList(w.a, PLACE).body.match(/<!-- snapshot -->/g).length, 1, 'one snapshot, replaced in place');
  } finally {
    w.done();
  }
});

test('none writes nothing and prints the change; a Discussion is never written; a missing list is refused', () => {
  const w = world();
  try {
    const head = git(w.bare, 'rev-parse', 'rt/todo');
    const none = cli(w.a, '--place', 'none', '--add', 'Candidates', 'Something');
    assert.equal(none.status, 0, none.stderr);
    assert.match(none.stdout, /nothing written\. The change: add to "Candidates": - \[ \] Something/);
    const disc = cli(w.a, '--place', 'https://github.com/o/r/discussions/5', '--add', 'Candidates', 'Something');
    assert.equal(disc.status, 1);
    assert.match(disc.stderr, /read by --show and never written/);
    const missing = cli(w.a, '--place', 'git origin rt/other TODO.md', '--add', 'Candidates', 'Something');
    assert.deepEqual([missing.status, /does not exist yet: --init creates it/.test(missing.stderr)], [1, true]);
    assert.equal(cli(w.a, '--place', 'git origin rt/todo TODO.md', '--tick', 'x', '--evidence', 'y').status, 64, '--tick needs --expect');
    assert.equal(cli(w.a, '--place', 'git https://u:p@example.com/r.git rt/todo TODO.md', '--show').status, 1, 'a login in the place is refused');
    assert.equal(git(w.bare, 'rev-parse', 'rt/todo'), head);
  } finally {
    w.done();
  }
});

const times = (text, s) => text.split(s).length - 1;

test('archival interleaved with another writer keeps both changes: no item lost, none archived twice', () => {
  // protects: #1297's done-when, a done item moved out of the list exactly once under concurrent writes
  const w = world();
  try {
    for (const text of ['X: mine to tick', 'Y: theirs to tick', 'Z: ticked by hand', 'S: both tick it']) writeChange(w.a, PLACE, { kind: 'add', section: 'Candidates', text });
    byHand(w, (body) => body.replace('- [ ] Z: ticked by hand', '- [x] Z: ticked by hand **Done:** by hand'));
    const [x, y, s] = ['X:', 'Y:', 'S:'].map((t) => revOf(w.list(), t));
    const r = writeChange(w.a, PLACE, { kind: 'tick', match: 'X:', expect: x, evidence: 'PR #1' }, { beforePush: (n) => n === 1 && writeChange(w.b, PLACE, { kind: 'tick', match: 'Y:', expect: y, evidence: 'PR #2' }) });
    assert.deepEqual([r.attempts, r.note], [2, `tick ${x}; archive 1`], 'the hand-ticked Z left with B\'s write, so A moves its X alone');
    const both = writeChange(w.a, PLACE, { kind: 'tick', match: 'S:', expect: s, evidence: 'PR #3' }, { beforePush: (n) => n === 1 && writeChange(w.b, PLACE, { kind: 'tick', match: 'S:', expect: s, evidence: 'PR #3' }) });
    assert.deepEqual([both.pushed, both.note], [false, 'already ticked with this evidence']);
    const [list, archive] = [w.list(), w.archive()];
    for (const t of ['X: mine', 'Y: theirs', 'Z: ticked', 'S: both']) assert.deepEqual([times(list, t), times(archive, t)], [0, 1], t);
    assert.equal(times(archive, '## Candidates for cars'), 1, 'one heading per section');
    byHand(w, (body) => body.replace('## Candidates for cars\n', '## Candidates for cars\n- [x] Y: theirs to tick **Done:** PR #2\n'));
    writeChange(w.a, PLACE, { kind: 'add', section: 'On the side', text: 'Unrelated' });
    assert.deepEqual([times(w.list(), 'Y: theirs'), times(w.archive(), 'Y: theirs')], [0, 1], 'a line copied back by hand leaves the list, never archived twice');
  } finally {
    w.done();
  }
});

test('a done item moves with its done sub-items and its text; one with an open sub-item, or under an open one, stays', () => {
  const body = ['## Waits for you', '- [x] Done, an open child', '  - [ ] still open', '- [ ] Open, a done child', '  - [x] done child', '## Candidates for cars', '- [x] Done parent **Done:** #1', '  more of its text', '  - [x] its done child', '- [ ] stays', ''].join('\n');
  const r = archiveDone(body, '');
  assert.equal(r.moved, 1);
  assert.equal(r.body, ['## Waits for you', '- [x] Done, an open child', '  - [ ] still open', '- [ ] Open, a done child', '  - [x] done child', '## Candidates for cars', '- [ ] stays', ''].join('\n'));
  assert.match(r.archive, /^# To-do list: the archive\n[\s\S]*\n## Candidates for cars\n\n- \[x\] Done parent \*\*Done:\*\* #1\n {2}more of its text\n {2}- \[x\] its done child\n$/);
  assert.equal(archiveDone(`${r.body}- [x] Done parent **Done:** #1\n  more of its text\n`, r.archive).archive, r.archive, 'the same item again is not archived twice');
});

test('--show lists the archived items by section, apart from the open ones, and reconciles against them', () => {
  const w = world();
  try {
    writeChange(w.a, PLACE, { kind: 'add', section: 'Candidates', text: 'Ship the archive #1297' });
    const open = revOf(w.list(), '#1297');
    writeChange(w.a, PLACE, { kind: 'tick', match: '#1297', expect: open, evidence: 'PR #2' });
    const shown = cli(w.a, '--place', PLACE.value, '--show', '--item', 'an archive of done items, #1297');
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /## Candidates for cars: 0 open, 0 done\n[\s\S]*Archived, TODO\.archive\.md:\n## Candidates for cars: 1 archived\n- \[x\] [0-9a-f]{10} {2}Ship the archive #1297 Done: PR #2/);
    assert.match(shown.stdout, /- already solved: an archive of done items, #1297 → [0-9a-f]{10} "Ship the archive #1297 Done: PR #2" \(Candidates for cars, archived\)/);
    const json = JSON.parse(cli(w.a, '--place', PLACE.value, '--show', '--json').stdout);
    assert.deepEqual(json.archived.map((x) => [x.label, x.items.map((i) => i.done)]), [['Candidates for cars', [true]]]);
    const done = json.archived[0].items[0].rev;
    assert.throws(() => writeChange(w.a, PLACE, { kind: 'tick', match: '#1297', expect: done, evidence: 'PR #3' }), /ticked already, in the archive/);
    assert.throws(() => writeChange(w.a, PLACE, { kind: 'edit', match: '#1297', expect: done, text: 'Ship it' }), /in the archive: edit it there by hand/);
    assert.throws(() => writeChange(w.a, PLACE, { kind: 'tick', match: '#1297', expect: open, evidence: 'PR #3' }), /changed since it was read/, 'other evidence is a conflict, archived or not');
  } finally {
    w.done();
  }
});
