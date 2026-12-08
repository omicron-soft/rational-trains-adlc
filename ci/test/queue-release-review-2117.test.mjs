// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { closeoutOff } from '../../cloud-reviewer/lib/train-run.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { checkReleaseReview, releaseReviewCommand, releaseReviewRefusal } from '../../train/queue-release-review.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { nextLines } from '../../train/train-release.mjs';
import { CHANGELOG, entry, inDir, repo, shIn, WHATSNEW, wn } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TRAIN = 2098;
const PR = 9;
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const RT = systemPrefix();
const COMMAND = `node ${RT}cloud-reviewer/codex-train.mjs --train ${TRAIN} --release ${PR} --post <the close-out issue>`;

/** One codex-release run of PR 9 at `head`, its row's gate and its findings. @param {string} head @param {string} gate @param {[string, string, string?][]} [findings] */
const run = (head, gate = 'PASS', findings = []) => ({
  reviewer: 'codex',
  source: 'codex-release',
  runAt: '2026-12-07T10:00:00.000Z',
  prs: [{ pr: PR, head, gate, changedRead: 4, changedFiles: 4 }],
  findings: findings.map(([severity, verdict, id], i) => ({ id: id ?? `C${i + 1}`, pr: PR, head, kind: 'kept', severity, ...(verdict === 'missing' ? {} : { verdict }) })),
});
const refusal = (/** @type {any[]} */ runs, head = HEAD) => releaseReviewRefusal({ pr: PR, train: TRAIN, head, store: { runs } });
/** The hold with the record and the setting given, its log kept. @param {any[]} runs @param {() => string | null} [off] */
async function hold(runs, off = () => null) {
  const log = /** @type {string[]} */ ([]);
  const error = await checkReleaseReview({ pr: PR, train: TRAIN, head: HEAD, log: (l) => log.push(l), read: () => ({ runs }), off }).catch((/** @type {any} */ e) => e);
  return { error, log };
}

/** The queue's calls with no git and no GitHub but the PR's view, at `branch`; a fetch of main ends the run once its start is passed. @param {string} branch */
function bare(branch) {
  const order = /** @type {string[]} */ ([]);
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    order.push(`${cmd} ${args.slice(0, 2).join(' ')}`);
    if (args.includes('MERGE_HEAD')) throw new Error('no merge');
    if (args[0] === 'fetch' && args[2] === 'main') throw new Error('MARKER: past the start');
    if (cmd === 'gh') return JSON.stringify({ headRefOid: HEAD, headRefName: branch, title: `The car (#${PR})` });
    return args[0] === 'rev-parse' && args[1] === 'HEAD' ? HEAD : '';
  };
  return { sh, order };
}
const dryInto = (/** @type {string} */ target, /** @type {Record<string, any>} */ o) => releaseCar({ pr: PR, target, dryRun: true, log: () => {}, mainStartImpl: () => ({ copyUpdate: null, carVersion: null }), ...o }).catch((/** @type {any} */ e) => e);

// protects: [2117-deb961] a train's release PR merged into main with no Codex review of its head, or with no train to read it against
test('[2117-deb961] into main from a train/… head, with no Codex release review at that head, the queue stops at start after the go, with one line naming the command', async () => {
  const { sh, order } = bare('train/0.8.1');
  const asked = /** @type {string[]} */ ([]);
  const releaseReview = (/** @type {any} */ o) => (asked.push(`review ${o.head}`), checkReleaseReview({ ...o, read: () => ({ runs: [run(OLD)] }), off: () => null }));
  const err = await dryInto('main', { train: TRAIN, sh, releaseReview, go: async () => void asked.push('go') });
  assert.equal(err.message, `no Codex review of the release PR #${PR} at aaaaaaa: run ${COMMAND}`);
  assert.equal(err.step, 'start');
  assert.deepEqual(asked, ['go', `review ${HEAD}`], 'the go first, then the review of the head');
  assert.ok(!order.some((c) => /^git (merge|push)|^gh pr merge/.test(c)), 'nothing merged or pushed');
  assert.equal(releaseReviewCommand(PR, TRAIN), COMMAND);
  for (const train of [null, 0, -3, 1.5, Number.NaN]) {
    const missing = await dryInto('main', { train, sh: bare('train/0.8.1').sh, releaseReview: () => assert.fail('no train, no review') });
    assert.deepEqual([missing.message, missing.step], [`a train's release PR into main is checked against its train: node ${RT}train/release-queue.mjs --pr ${PR} --train <the train issue>`, 'start'], String(train));
  }
});

// protects: [2117-a23b82] a release review that never happened (no login, a refused sandbox, zero reads) passing the hold
test('[2117-a23b82] a failed release review holds, naming its gate and its cure, whatever finding it lacks; a review that happened does not', () => {
  for (const gate of ['FAIL (Codex: not run: no ChatGPT login; the login status names no ChatGPT plan)', "FAIL (read none of the 4 changed files: Codex's sandbox is refused (bwrap: loopback: Failed RTM_NEWADDR); give /usr/bin/bwrap an AppArmor userns profile (doctor.mjs prints it), then sudo apparmor_parser -r /etc/apparmor.d/bwrap)", 'FAIL (reviewed without reading any file)', 'FAIL (could not run codex: ENOENT, empty answer)']) {
    assert.equal(refusal([run(HEAD, gate)]), `the Codex review of the release PR #${PR} at aaaaaaa failed: ${gate}; mend it, then run ${COMMAND}. Codex has no stand-in at the close-out (#2100)`, gate);
  }
  assert.equal(refusal([run(HEAD, 'PASS (no findings)')]), null);
  assert.equal(refusal([run(HEAD, 'FAIL (1 critical finding)', [['P1', 'false']])]), null, 'a gate that failed on its findings is a review that happened');
  assert.match(String(refusal([run(HEAD, 'PASS'), { ...run(HEAD, 'FAIL (read no file)'), runAt: '2026-12-07T11:00:00.000Z' }])), /failed: FAIL \(read no file\)/, 'the newest run at the head decides');
});

// protects: [2117-c40e0e] an unjudged or real P0 to P2 finding of the release review let through, or a P3 holding the release
test('[2117-c40e0e] a P0 to P2 finding holds unless judged false, design or test; a P3 never holds; an older head is no review of this one', () => {
  for (const [severity, verdict] of [['P2', 'pending'], ['P2', 'unchecked'], ['P1', 'real'], ['P0', 'missing'], ['P1', 'unrecovered'], ['P2', 'maybe']]) {
    assert.match(String(refusal([run(HEAD, 'PASS', [['P3', 'pending'], [severity, verdict]])])), new RegExp(`findings not judged false, design or test: C2 \\(${severity}, ${verdict === 'missing' ? 'no verdict' : verdict}\\)\\. Verify each, then node ${RT}quality/train-reviews\\.mjs --train ${TRAIN} --verdict C2=false:<why>; a real one is fixed on the train branch and the release made again$`), `${severity} ${verdict}`);
  }
  assert.equal(refusal([run(HEAD, 'PASS', [['P1', 'false'], ['P2', 'design'], ['P0', 'test'], ['P3', 'pending'], ['P3', 'real']])]), null);
  assert.equal(refusal([run(OLD, 'PASS')]), `no Codex review of the release PR #${PR} at aaaaaaa: run ${COMMAND}`, 'a new head is a new release commit');
  assert.match(String(refusal([run(HEAD, 'PASS', [['P2', 'pending']]), { ...run(HEAD), source: 'codex-train' }])), /C1 \(P2, pending\)/, "step 1's close-out run is no release review");
});

// protects: [2117-27a034] the hold waiting on a reviewer the settings leave out, or passing on a list it cannot read
test('[2117-27a034] with RT_CLOSEOUT_REVIEWERS naming no codex the hold logs its off line and passes; an unreadable list stops it at start', async () => {
  const off = await hold([], () => closeoutOff('codex', { value: 'claude' }));
  assert.deepEqual([off.error, off.log], [undefined, [`== the release review: codex at the close-out: off by RT_CLOSEOUT_REVIEWERS (claude); no Codex review holds PR #${PR}`]]);
  const bad = await hold([run(HEAD)], () => closeoutOff('codex', { value: 'codex;everyone' }));
  assert.deepEqual([bad.error?.step, bad.log], ['start', []]);
  assert.match(bad.error.message, /^the release review: RT_CLOSEOUT_REVIEWERS is not a list of the close-out's reviewers: "codex;everyone"; nothing was released$/);
  const on = await hold([run(HEAD)], () => closeoutOff('codex', { value: 'codex,claude' }));
  assert.deepEqual([on.error, on.log], [undefined, [`== the release review: Codex read PR #${PR} at aaaaaaa, and none of its P0 to P2 findings is open`]]);
  const unread = await checkReleaseReview({ pr: PR, train: TRAIN, head: HEAD, log: () => {}, off: () => null, read: () => { throw new Error('not train #2098\'s record'); } }).catch((/** @type {any} */ e) => e);
  assert.deepEqual([unread.step, unread.message], ['start', "the release review: train #2098's review record could not be read (not train #2098's record); nothing was released"]);
});

// protects: [2117-ec4c65] a hotfix into main or a car into its train branch held on a train's release review
test('[2117-ec4c65] a car into main from a fix/… head, and a car into a train branch, never meet the hold', async () => {
  const never = () => assert.fail('the release review is a train release PR\'s alone');
  const hotfix = await dryInto('main', { sh: bare('fix/2117-hotfix').sh, releaseReview: never, readFile: () => '', mainStartImpl: () => ({ copyUpdate: null, carVersion: '0.8.2.0' }) });
  assert.deepEqual([hotfix.step, hotfix.message], ['bring origin/main in', 'bring origin/main in: MARKER: past the start'], 'past its start with no release review asked');
  const held = Object.assign(new Error('the car\'s reviews hold it'), { step: 'start' });
  const car = await dryInto('train/0.8.1', { train: TRAIN, sh: bare('feat/9-car').sh, releaseReview: never, reviews: async () => { throw held; } });
  assert.equal(car, held, 'it reached its own holds, and never the release review');
});

// protects: [2117-deb961] the queue merging a head its own commits made, which no Codex review read
test('[2117-deb961] a merge candidate the queue made (main brought in, the files regenerated) is reviewed too: published and held, then merged once Codex read it', async () => {
  const r = repo();
  try {
    r.g('checkout', '-qb', 'train/0.1.11');
    r.w('src/car.js', 'export const car = 1;\n');
    r.w('VERSION', '0.1.11.0\n');
    r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
    r.w('apps/web/src/utils/changelog.generated.json', '["0.1.11"]\n');
    r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten')]));
    r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]));
    r.g('add', '-A');
    r.g('commit', '-qm', 'v0.1.11 release');
    const carHead = r.g('rev-parse', 'HEAD').trim();
    r.g('checkout', '-q', 'main');
    r.w('src/other.js', 'export const other = 1;\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'a hotfix on main');
    r.g('push', '-q', 'origin', 'main');
    r.g('checkout', '-q', 'train/0.1.11');
    const runs = [{ ...run(carHead), prs: [{ pr: PR, head: carHead, gate: 'PASS' }] }];
    const reviewed = /** @type {string[]} */ ([]);
    const releaseReview = (/** @type {any} */ o) => (reviewed.push(o.head), checkReleaseReview({ ...o, read: () => ({ runs }), off: () => null }));
    const first = shIn(r.work, { headRefName: 'train/0.1.11' });
    const err = await inDir(r.work, () => releaseCar({ pr: PR, train: TRAIN, target: 'main', releaseDate: () => '2026-10-08', sh: first.sh, log: () => {}, releaseReview })).catch((/** @type {any} */ e) => e);
    const candidate = r.g('rev-parse', 'HEAD').trim();
    assert.notEqual(candidate, carHead, "the queue's merge of main made a new head");
    assert.deepEqual(reviewed, [carHead, candidate]);
    assert.equal(err.message, `the merge candidate ${candidate.slice(0, 7)}, published as the PR's head: no Codex review of the release PR #${PR} at ${candidate.slice(0, 7)}: run ${COMMAND}`);
    assert.deepEqual([err.step, err.merged, err.candidate], ['start', false, { sha: candidate, ref: 'car' }]);
    assert.ok(first.calls.some((c) => c[0] === 'git' && c[1] === 'push' && c.includes('HEAD:refs/heads/car')), 'the candidate is published on the PR');
    assert.ok(!first.calls.some((c) => c[0] === `${RT}ci/cloud-test.sh` || (c[0] === 'gh' && c[2] === 'merge')), 'neither tested nor merged');

    runs.push({ ...run(candidate), runAt: '2026-12-07T11:00:00.000Z', prs: [{ pr: PR, head: candidate, gate: 'PASS' }] });
    const again = shIn(r.work, { headRefName: 'train/0.1.11' });
    const out = await inDir(r.work, () => releaseCar({ pr: PR, train: TRAIN, target: 'main', releaseDate: () => '2026-10-08', sh: again.sh, log: () => {}, releaseReview }));
    assert.deepEqual([out.head, out.version], [candidate, '0.1.11.0']);
    assert.deepEqual(reviewed.slice(2), [candidate], 'the preserved candidate is the next run\'s head; nothing new to review');
    assert.ok(again.calls.some((c) => c[0] === 'gh' && c[2] === 'merge' && c.includes(candidate)), 'merged at the reviewed head');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: [2117-8185f6] the close-out or train-release.mjs sending the conductor to the queue before Codex read the release PR
test('[2117-8185f6] close-out step 2b runs the release review between train-release.mjs and the queue, in both templates, and train-release.mjs prints it first', () => {
  for (const f of ['train/setup/templates/train-close-out.md', '.github/ISSUE_TEMPLATE/train-close-out.md']) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const at = (/** @type {string} */ s) => text.indexOf(s);
    const [release, review, queue] = ['train/train-release.mjs --train <train issue>', 'cloud-reviewer/codex-train.mjs --train <train issue> --release <the release PR> --post <this issue>', 'train/release-queue.mjs --pr <the release PR> --train <train issue>'].map(at);
    assert.ok(release > 0 && release < review && review < queue, f);
    assert.match(text.slice(review, queue + 900), /one round per release head[\s\S]*`false`, `design` or `test`[\s\S]*`RT_CLOSEOUT_REVIEWERS` leaves Codex out/, f);
  }
  assert.deepEqual(nextLines(2072, 1985), [`== next, from this worktree: node ${RT}cloud-reviewer/codex-train.mjs --train 1985 --release 2072 --post <the close-out issue>`, `== then, from this worktree: node ${RT}train/release-queue.mjs --pr 2072 --train 1985`]);
  assert.match(fs.readFileSync(path.join(ROOT, 'train/train-release.mjs'), 'utf8'), /for \(const line of nextLines\(/, 'the CLI prints them');
  assert.match(fs.readFileSync(path.join(ROOT, 'train/release-queue.mjs'), 'utf8'), /releaseCar\(\{[^\n]*releaseReview: checkReleaseReview,[^\n]*\}\)/, 'the CLI passes the real hold');
});
