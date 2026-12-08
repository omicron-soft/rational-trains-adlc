// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CHECK_EVERY_MS, copyOf, latestRelease, offerOf, offerStep, offerText } from '../../train/copy-offer.mjs';
import { config, filesOf, tick } from '../../train/dispatch.mjs';
import { formatRecord } from '../../ci/copy-integrity.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-offer-109-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const SOURCE = 'example-owner/example-system';
const ERA_SOURCE = 'example-owner/example-product';
const NOW = new Date('2026-11-02T09:00:00Z');
const DAY = (n) => new Date(NOW.getTime() + n * CHECK_EVERY_MS);
const CHANGELOG = ['# Changelog', '', '## 0.7.6 — 2026-11-02', '', 'Breaking:', '', '- **A setting renamed** (#3).', '', '- **A** (#4).', '- **B** (#5).', '', '## 0.7.5 — 2026-11-01', '', '- **C** (#2).', ''].join('\n');

let products = 0;
/** A product's checkout holding a copy at `version`, or none. */
const product = (version, { era = false } = {}) => {
  const root = path.join(dir, `product-${++products}`);
  fs.mkdirSync(path.join(root, 'rational-trains'), { recursive: true });
  if (version) fs.writeFileSync(path.join(root, 'rational-trains/VERSION'), `${version}\n`);
  if (version || era) fs.writeFileSync(path.join(root, 'rational-trains.copy'), formatRecord({ source: era ? ERA_SOURCE : SOURCE, commit: 'c0ffee0', files: new Map([['rational-trains/VERSION', 'a'.repeat(64)]]) }));
  return root;
};

/** GitHub as `gh api` answers it; `tags: null` is a source that cannot be read. */
const github = ({ tags = ['v0.7.5', 'v0.7.6'], changelog = CHANGELOG } = {}) => {
  const g = { calls: [] };
  g.gh = (args) => {
    g.calls.push(args.join(' '));
    const url = args.find((a) => a.startsWith('repos/'));
    if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) {
      if (tags == null) throw new Error('gh api: HTTP 502\nmore');
      return tags.map((t) => `refs/tags/${t}\n`).join('');
    }
    if (url === `repos/${SOURCE}/contents/CHANGELOG.md?ref=v0.7.6` && changelog != null) return changelog;
    throw new Error(`gh api: HTTP 404 (${url})`);
  };
  return g;
};

const pushes = (ok = true) => {
  const sent = [];
  const notify = (m) => (sent.push(m), ok);
  return { sent, notify };
};

test('#109 the copy, the latest release and the proposal read', () => {
  assert.equal(copyOf(product(null)), null, 'no rational-trains.copy: no copy');
  assert.deepEqual(copyOf(product('0.7.5')), { state: 'copy', source: SOURCE, version: '0.7.5', commit: 'c0ffee0' });

  assert.equal(latestRelease(github({ tags: ['v0.9.0', 'v0.10.0', 'rt-v0.11.0', 'v0.12', 'v0.8.1'] }).gh, SOURCE), '0.10.0', 'by semver, release tags only');
  assert.equal(latestRelease(github({ tags: [] }).gh, SOURCE), null);

  const name = () => 'ACME';
  assert.deepEqual(offerOf({ root: product(null), gh: () => assert.fail('nothing read without a copy'), product: name }), { state: 'absent' });
  assert.deepEqual(offerOf({ root: product('0.7.6'), gh: github().gh, product: name }), { state: 'current', version: '0.7.6' });
  const behind = offerOf({ root: product('0.7.4'), gh: github().gh, product: name });
  assert.deepEqual(behind, { state: 'behind', product: 'ACME', before: '0.7.4', version: '0.7.6', changes: 4, breaking: 1 });
  assert.equal(offerText(behind), 'Rational Trains 0.7.6 is out; ACME is on 0.7.4: 4 changes, 1 breaking. Proposed for the next train: a copy refresh, node rational-trains/ci/copy-refresh.mjs --to v0.7.6');
  const uncounted = offerOf({ root: product('0.7.5'), gh: github({ changelog: null }).gh, product: name });
  assert.deepEqual([uncounted.changes, uncounted.breaking], [null, null], 'a CHANGELOG that cannot be read costs the counts, never the proposal');
  assert.match(offerText(uncounted), /ACME is on 0\.7\.5: its changes could not be read\. /);
});

test('#178 a copy from before the releases is offered from RT_SYSTEM_REPO, never its record\'s source; with none, one quiet line', () => {
  const g = github();
  const era = offerOf({ root: product(null, { era: true }), gh: g.gh, product: () => 'ACME', systemRepo: () => SOURCE });
  assert.deepEqual(era, { state: 'behind', product: 'ACME', before: '0.0.0', version: '0.7.6', changes: 4, breaking: 1, source: SOURCE });
  assert.ok(g.calls.every((c) => !c.includes(ERA_SOURCE)), g.calls.join('\n'));
  assert.equal(offerText(era), "Rational Trains 0.7.6 is out; ACME is on a copy from before the system's releases: 4 changes, 1 breaking. Proposed for the next train: a copy refresh, node rational-trains/ci/copy-refresh.mjs --to v0.7.6 --source example-owner/example-system");

  const state = path.join(dir, 'state-era', 'dispatch-state.json');
  const p = pushes();
  const was = process.env.RT_SYSTEM_REPO;
  process.env.RT_SYSTEM_REPO = 'none';
  let quiet;
  try {
    quiet = offerStep({ root: product(null, { era: true }), gh: () => assert.fail('nothing read'), notify: p.notify, state, now: NOW, dry: false, product: () => 'ACME' });
  } finally {
    if (was === undefined) delete process.env.RT_SYSTEM_REPO;
    else process.env.RT_SYSTEM_REPO = was;
  }
  assert.equal(quiet, "copy offer not read (a copy from before the system's releases: set RT_SYSTEM_REPO=<owner/name>)");
  assert.deepEqual([p.sent, JSON.parse(fs.readFileSync(state, 'utf8')).copyOffer], [[], { checkedAt: NOW.toISOString(), offered: null }]);
  const cli = spawnSync(process.execPath, [path.join(systemRoot(), 'train/copy-offer.mjs'), '--root', product(null, { era: true })], { encoding: 'utf8', env: { ...process.env, RT_SYSTEM_REPO: 'none' } });
  assert.deepEqual([cli.status, cli.stdout], [0, "copy offer: not read (a copy from before the system's releases: set RT_SYSTEM_REPO=<owner/name>)\n"]);
});

test('#182 a copy that has update.mjs is offered the one command, with the era source where it needs one', () => {
  const withUpdate = (root) => (fs.mkdirSync(path.join(root, 'rational-trains/train'), { recursive: true }), fs.writeFileSync(path.join(root, 'rational-trains/train/update.mjs'), ''), root);
  const behind = offerOf({ root: withUpdate(product('0.7.4')), gh: github().gh, product: () => 'ACME' });
  assert.equal(offerText(behind), 'Rational Trains 0.7.6 is out; ACME is on 0.7.4: 4 changes, 1 breaking. To update: node rational-trains/train/update.mjs --to v0.7.6');
  const era = offerOf({ root: withUpdate(product(null, { era: true })), gh: github().gh, product: () => 'ACME', systemRepo: () => SOURCE });
  assert.match(offerText(era), /To update: node rational-trains\/train\/update\.mjs --to v0\.7\.6 --source example-owner\/example-system$/);
});

test('#109 one push per new version, none for a product on it, none twice, at most one read a day', () => {
  const root = product('0.7.5');
  const state = path.join(dir, 'state-once', 'dispatch-state.json');
  const g = github();
  const p = pushes();
  const step = (now, over = {}) => offerStep({ root, gh: g.gh, notify: p.notify, state, now, dry: false, product: () => 'ACME', ...over });

  assert.equal(step(NOW), 'PROPOSED Rational Trains 0.7.6 to ACME (on 0.7.5): one push');
  assert.deepEqual(p.sent, ['Rational Trains 0.7.6 is out; ACME is on 0.7.5: 3 changes, 1 breaking. Proposed for the next train: a copy refresh, node rational-trains/ci/copy-refresh.mjs --to v0.7.6']);
  assert.deepEqual(JSON.parse(fs.readFileSync(state, 'utf8')).copyOffer, { checkedAt: NOW.toISOString(), offered: '0.7.6' });

  const reads = g.calls.length;
  assert.equal(step(new Date(NOW.getTime() + 20 * 60_000)), null);
  assert.equal(g.calls.length, reads, 'the next tick of the day reads nothing');
  assert.equal(step(DAY(1)), null, 'the next day: the version already proposed');
  assert.equal(p.sent.length, 1);

  fs.writeFileSync(path.join(root, 'rational-trains/VERSION'), '0.7.6\n');
  assert.equal(step(DAY(2)), null, 'refreshed: the product is on it');
  assert.equal(p.sent.length, 1);

  const next = github({ tags: ['v0.7.6', 'v0.7.7'] });
  assert.equal(step(DAY(3), { gh: next.gh }), 'PROPOSED Rational Trains 0.7.7 to ACME (on 0.7.6): one push', 'a newer version is proposed once more');
  assert.match(p.sent[1], /^Rational Trains 0\.7\.7 is out; ACME is on 0\.7\.6: its changes could not be read\./);
});

test('#109 a source that cannot be read is a quiet line, and a push no channel took is tried the next day', () => {
  const root = product('0.7.5');
  const state = path.join(dir, 'state-quiet', 'dispatch-state.json');
  const p = pushes(false);
  const step = (now, over = {}) => offerStep({ root, gh: github().gh, notify: p.notify, state, now, dry: false, product: () => 'ACME', ...over });

  assert.equal(step(NOW, { gh: github({ tags: null }).gh }), 'copy offer not read (gh api: HTTP 502)');
  assert.equal(p.sent.length, 0);
  assert.equal(step(DAY(0.5)), null, 'read once a day, a failed read included');

  assert.equal(step(DAY(1)), "copy offer of 0.7.6 reached no push channel; tomorrow's read tries again");
  assert.equal(JSON.parse(fs.readFileSync(state, 'utf8')).copyOffer.offered, null, 'not taken: not recorded as proposed');
  assert.equal(step(DAY(2), { notify: pushes(true).notify }), 'PROPOSED Rational Trains 0.7.6 to ACME (on 0.7.5): one push');

  const off = path.join(dir, 'state-off', 'dispatch-state.json');
  const offStep = (now) => offerStep({ root: product('0.7.5'), gh: github().gh, notify: () => null, state: off, now, dry: false, product: () => 'ACME' });
  assert.equal(offStep(NOW), 'copy offer of 0.7.6 not pushed: push is turned off');
  assert.equal(offStep(DAY(2)), null);

  fs.writeFileSync(path.join(root, 'rational-trains.copy'), 'not a record\n');
  assert.match(step(DAY(10)), /^copy offer not read \(rational-trains\.copy does not open with its source and commit lines\)$/);
  assert.equal(JSON.parse(fs.readFileSync(state, 'utf8')).copyOffer.offered, '0.7.6', 'a failed read forgets nothing proposed');
});

test('#109 a dry run writes nothing, and a product with no copy is never read', () => {
  const state = path.join(dir, 'state-dry', 'dispatch-state.json');
  const p = pushes();
  assert.equal(offerStep({ root: product('0.7.5'), gh: github().gh, notify: p.notify, state, now: NOW, dry: true, product: () => 'ACME' }), 'would propose Rational Trains 0.7.6 (the copy is on 0.7.5): one push');
  assert.deepEqual([p.sent, fs.existsSync(state)], [[], false]);
  assert.equal(offerStep({ root: product(null), gh: () => assert.fail('no copy, no read'), notify: p.notify, state, now: NOW, dry: false }), null);
  assert.equal(fs.existsSync(state), false, 'the system itself, or a product beside it: nothing written either');
});

test("#109 the dispatcher's tick proposes it last, and a tick never fails on it", () => {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const root = product('0.7.5');
  const c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SOURCE: root, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_CRONTAB: 'CRONTAB' });
  let tags = ['v0.7.6'];
  const run = (cmd, args) => {
    const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
    if (cmd === 'SIGNAL') return r(5, 'idle: no ready train\n');
    if (cmd === 'TMUX') return r(1, '', 'no server running\n');
    if (cmd === 'GH' && args.includes(`repos/${SOURCE}/git/matching-refs/tags/v`)) return tags ? r(0, tags.map((t) => `refs/tags/${t}\n`).join('')) : r(1, '', 'HTTP 502\n');
    if (cmd === 'GH') return r(0, CHANGELOG);
    throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
  };
  const p = pushes();
  const line = tick({ c, run, notify: p.notify, sleep: () => {}, now: NOW, repo: () => null });
  assert.match(line, /\| idle: no ready train \| (?:.*; )?PROPOSED Rational Trains 0\.7\.6 to [^ ]+ \(on 0\.7\.5\): one push$/);
  assert.equal(p.sent.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(filesOf(c).state, 'utf8')).copyOffer.offered, '0.7.6');

  tags = null;
  const quiet = tick({ c, run, notify: p.notify, sleep: () => {}, now: DAY(1), repo: () => null });
  assert.match(quiet, /\| copy offer not read \(gh api --paginate: HTTP 502\)$/, 'one quiet line, the tick done');
  assert.equal(p.sent.length, 1);
});

test('#109 the command the skills run says the proposal in one line', () => {
  const tool = path.join(systemRoot(), 'train/copy-offer.mjs');
  const none = spawnSync(process.execPath, [tool, '--root', product(null)], { encoding: 'utf8' });
  assert.deepEqual([none.status, none.stdout], [0, 'copy offer: none (no rational-trains.copy: the system is not a copy here)\n']);
  assert.equal(spawnSync(process.execPath, [tool, '--bad'], { encoding: 'utf8' }).status, 2);
  for (const skill of ['train-depot', 'train-groom']) assert.match(fs.readFileSync(path.join(systemRoot(), 'skills', skill, 'SKILL.md'), 'utf8'), /node rational-trains\/train\/copy-offer\.mjs/, `${skill} runs it`);
});
