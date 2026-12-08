import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { candidate, DATE, FACTORY, names, OWNER, published, stateOf, world } from '../../ci/test/fixtures/rehearsal-world.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { copied } from './rehearsal-release-helpers.mjs';

// protects: #957 G15 #958 #1063 --release-check runs from a built copy alone and with nothing by hand: both channels from N's artifact to N+1 and back to N with nothing left for a person, the bridge walk from the pre-bridge's artifact through an injected activation failure the installed bridge survives, removed and deleted, with no proof, canary or ride-check, each rung per channel in the report
test('#957 #958 #1063 --release-check from a built copy artifact, nothing by hand: both channels reach N+1 and N again with zero left lines, the bridge walk survives a candidate whose smoke fails, then all is removed and deleted', async () => {
  const w = world();
  published(w);
  const copy = await copied();
  w.main = copy.main;
  w.set({ pointers: true, busy: true });
  const check = ['--release-check', '--from', candidate().candidate, '--source', FACTORY, '--walk', 'v0.1.0,v0.2.0'];
  const busy = await w.run(check);
  assert.equal(busy.code, 3, busy.text);
  const [one, two, three, own] = names(4);
  assert.match(busy.text, new RegExp(`✅ ${OWNER}/${own}: v0\\.2\\.0, ${FACTORY}'s own release, its artifact verified, and v0\\.3\\.0, the candidate's \\w+ built into one, both released with their artifacts, and the bridge walk's v0\\.1\\.0 and v0\\.2\\.0, each verified and released as N is$`, 'm'), "N the newest release before the candidate's VERSION, read by default, and the owner gh's");
  for (const name of [one, two, three]) assert.match(busy.text, new RegExp(`^✅ ${name} machine: read back: dispatch\\.sh --status installed, 3 items ✅ or ➖, on the repository's own machine, whose crontab, timers and LaunchAgents are stand-ins that record and never run$`, 'm'));
  assert.doesNotMatch(busy.text, /waiting for your terminal/);
  assert.match(busy.text, new RegExp(`^✅ ${three} bridge: update\\.mjs --to v0\\.2\\.0 --yes from v0\\.1\\.0: the dispatcher's worktree activated at v0\\.2\\.0, the check green$`, 'm'), "the walk's checkout installed at the pre-bridge's artifact");
  assert.match(busy.text, new RegExp(`^⏳ ${three} inject: the activation waits for what runs here \\(.*\\): --release-check again$`, 'm'));
  w.set({ busy: false });
  const done = await w.run(check);
  assert.equal(done.code, 0, done.text);
  assert.match(done.text, /^✅ the owner's crontab, timers, LaunchAgents and Claude files .*, byte-identical at its end/m, "#1063: the checkout's own removal reconciles the pointers of its own machine's account, never yours");
  for (const name of [one, two]) for (const rung of ['update', 'health', 'rollback', 'remove', 'delete']) assert.match(`${busy.text}\n${done.text}`, new RegExp(`^✅ ${name} ${rung}: `, 'm'), `${name} ${rung}`);
  assert.match(busy.text, new RegExp(`✅ ${one} update: update\\.mjs --yes from the copy at v0\\.2\\.0, the system's own release: the copy at v0\\.3\\.0, nothing left for a person, the check green$`, 'm'));
  assert.match(busy.text, new RegExp(`✅ ${two} update: .*the copy, the pin and the plugin, which the machine step refreshed, at v0\\.3\\.0, nothing left for a person`));
  assert.match(busy.text, new RegExp(`✅ ${one} rollback: update\\.mjs --to v0\\.2\\.0 --yes, the release before v0\\.3\\.0: the copy at v0\\.2\\.0, each settings file byte for byte as before the update, nothing left for a person, the check green$`, 'm'));
  assert.match(busy.text, new RegExp(`✅ ${two} rollback: .*the copy, the pin and the plugin, which the machine step moved down, at v0\\.2\\.0, each settings file byte for byte`));
  assert.match(done.text, new RegExp(`^✅ ${three} inject: a candidate whose smoke fails, pushed to main: the bridge's controller refused it at the smoke, v0\\.2\\.0 stays installed at [0-9a-f]{8} and runs dispatch\\.mjs --dry-run, the candidate reverted on main$`, 'm'));
  for (const rung of ['candidate', 'remove', 'delete']) assert.match(done.text, new RegExp(`^✅ ${three} ${rung}: `, 'm'), rung);
  assert.match(done.text, new RegExp(`✅ ${three} candidate: update\\.mjs --to v0\\.3\\.0 --yes from v0\\.2\\.0: the dispatcher's worktree activated at v0\\.3\\.0`));
  const wt = path.join(w.scratch, `rt-dispatcher-${three}`, 'rational-trains');
  assert.deepEqual(w.tools.filter(([, r]) => /^train\/(?:activate|dispatch)\.mjs$/.test(r)), [[wt, 'train/activate.mjs'], [wt, 'train/activate.mjs'], [wt, 'train/dispatch.mjs']], "the activation and the dry tick are the installed bridge's own");
  assert.ok(w.calls().includes('train/dispatch.mjs --dry-run') && w.calls().includes('train/activate.mjs --check'));
  const log = execFileSync('git', ['-C', path.join(w.scratch, three), 'log', '--format=%s', 'main'], { encoding: 'utf8' }).split('\n');
  assert.deepEqual(log.slice(0, 4), ['the update to 0.3.0', 'Revert "A candidate whose smoke fails, injected by the rehearsal (#958)"', 'A candidate whose smoke fails, injected by the rehearsal (#958)', 'the update to 0.2.0'], 'injected once across the wait, then reverted before the candidate');
  assert.ok(!w.calls().some((l) => /--only proof|--file-canary|ride-check/.test(l)), 'no proof, no canary, no ride-check');
  assert.deepEqual(fs.readdirSync(path.join(w.hub, OWNER)).filter((f) => f.endsWith('.git')), ['my-product.git'], 'every rehearsal repository deleted, nothing else');
  assert.ok(w.tools.length && w.tools.every(([s]) => !s.startsWith(`${systemRoot()}${path.sep}`) && s !== systemRoot()), "no tool of the factory's checkout ran");
  assert.ok(w.tools.some(([s, r]) => s === copy.root && r === 'train/release-artifact.mjs'), "the copy's own release-artifact.mjs");
  const report = w.report();
  assert.match(report, new RegExp(`^## ${one} \\(local, via a checkout\\)$`, 'm'));
  assert.match(report, new RegExp(`^## ${two} \\(local, via the plugin\\)$`, 'm'));
  assert.match(report, new RegExp(`^## ${three} \\(local, via a checkout, the bridge walk\\)$`, 'm'));
  for (const rung of ['bridge', 'inject', 'candidate']) assert.match(report, new RegExp(`^\\| ${rung} \\| ✅ \\| \\d\\d:\\d\\d \\| `, 'm'), rung);
  assert.match(report, /^The releases: v0\.2\.0, the system's own with its artifact verified, and v0\.3\.0, the candidate's; the bridge walk's v0\.1\.0 and v0\.2\.0, the system's own too; their repository deleted at 09:30\.$/m);
  assert.equal(stateOf(w).system.deleted, `${DATE}T09:30:00.000Z`);
});

// protects: #958 the walk's inject rung is ❌ when the bridge's controller activates the candidate whose smoke fails, still ❌ on a resume since the worktree left the commit the injection found, and ❌ when the installed release's dry tick fails; the walk stops there
test('#958 the bridge walk: a controller that activates the broken candidate, and a dry tick that fails, are each ❌', async () => {
  const cases = [
    [{ activates: true }, /inject: the injected candidate was not refused at its smoke: activate\.mjs --check exit 0, activated$/],
    [{ dryFails: true }, /inject: dispatch\.mjs --dry-run on the installed v0\.2\.0: exit 1: dispatch: the journal is not read$/],
  ];
  for (const [more, line] of /** @type {[Record<string, unknown>, RegExp][]} */ (cases)) {
    const w = world();
    published(w);
    const check = ['--release-check', '--from', candidate().candidate, '--source', FACTORY, '--walk', 'v0.1.0,v0.2.0'];
    const three = names(3)[2];
    w.set(more);
    const r = await w.run(check);
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, new RegExp(`❌ ${three} ${line.source}`, 'm'));
    assert.ok(!r.text.includes(`${three} candidate:`), 'the walk stops at the inject rung');
    if (!more.activates) continue;
    w.set({ activates: false });
    const again = await w.run(check);
    assert.match(again.text, new RegExp(`❌ ${three} inject: the activation failed, and the dispatcher's worktree is at [0-9a-f]{8}, not at [0-9a-f]{8}, where the injection found it$`, 'm'));
  }
});

// protects: #958 #1092 the walk's updates take only the pull and plugin lines an updater from before #1032 leaves for the session hook, listing them; any other line left for a person is ❌ there
test("#958 #1092 the bridge walk: an older updater's pull and plugin lines are listed, any other line it leaves is ❌", async () => {
  const cases = [
    [['pull main into your checkout, whose copy is not 0.2.0 yet'], /^✅ \S+ bridge: .*, the check green; the lines the session hook takes over, its pull made by the rung, listed below$/m],
    [["once main is pulled, each person's plugin to v0.2.0, the version the pin names: /plugin, then Update now"], /^✅ \S+ bridge: .*, the check green; the lines the session hook takes over, its pull made by the rung, listed below$/m],
    [['the watchdog: node rational-trains/train/machine.mjs --watchdog, by hand'], /^❌ \S+ bridge: update\.mjs --to v0\.2\.0 --yes left 1 step\(s\) for a person besides the lines the session hook takes over, listed below: the watchdog: /m],
  ];
  for (const [left, line] of /** @type {[string[], RegExp][]} */ (cases)) {
    const w = world();
    published(w);
    const check = ['--release-check', '--from', candidate().candidate, '--source', FACTORY, '--walk', 'v0.1.0,v0.2.0'];
    w.set({ left });
    const r = await w.run(check);
    assert.match(r.text, new RegExp(line.source.replace('\\S+', names(3)[2]), 'm'));
    assert.match(w.report(), new RegExp(`^bridge:\\n\\n\`\`\`\\n${left[0].split(',')[0]}`, 'm'), 'the line in the report');
  }
});
