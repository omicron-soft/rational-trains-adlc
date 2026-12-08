import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { mapIssues, SIDES } from '../../move/issues.mjs';
import { parseArgs as planArgs, PlanError } from '../../move/issues-plan.mjs';
import { PACE_MS } from '../../move/refs.mjs';
import { applyMap, inScope, journalOf, main, parseArgs } from '../../move/transfer.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const SYS = SIDES.system;
const PROD = SIDES.product;
const TO = 'example-owner/rational-trains';

const issue = (number, labels, o = {}) => ({
  number,
  title: `issue ${number}`,
  state: o.state ?? 'open',
  labels,
  milestone: null,
  parent: o.parent ? { repo: REPO, number: o.parent } : null,
  created: '2026-10-20T00:00:00Z',
  subTotal: o.subTotal ?? 0,
  blockedBy: o.blockers ? o.blockers.length : 0,
  body: '',
});

function data(scope, keep) {
  const issues = [
    issue(14, [], { state: 'closed', subTotal: 1 }),
    issue(1, [], { state: 'closed', subTotal: 1, parent: 14 }),
    issue(2, [SYS], { parent: 1, blockers: [4, 5] }),
    issue(3, [SYS], { state: 'closed', parent: 2 }),
    issue(4, [PROD], { state: 'closed' }),
    issue(5, [], { state: 'closed' }),
    issue(6, [SYS], { parent: 7 }),
    issue(7, [], { state: 'closed', subTotal: 1 }),
    issue(8, [PROD], { subTotal: 1, parent: 11 }),
    issue(9, [SYS], { parent: 8 }),
    issue(11, [SYS], { state: 'closed', subTotal: 1 }),
    issue(12, [SYS, PROD]),
    issue(13, [SYS], { state: 'closed' }),
  ];
  const deps = new Map([[2, [{ repo: REPO, number: 4 }, { repo: REPO, number: 5 }]]]);
  return { repo: REPO, issues, pulls: [], comments: [], deps, board: null, target: { repo: TO, readable: false, labels: [], milestones: [] }, scope, keep };
}

test('#2209 open-linked: the open rational-trains issues and the closed parents, epics and blockers they hang on', () => {
  const m = mapIssues(data('open-linked', [6]));
  assert.deepEqual(
    m.scope.issues.map((e) => [e.number, e.why]),
    [[14, 'linked'], [1, 'linked'], [5, 'linked'], [2, 'labelled'], [9, 'labelled']],
    'epics first, then the blocker before what it blocks',
  );
  assert.equal(m.counts.moving, 5);
  assert.deepEqual(m.scope.keep, [6]);
  const stays = [3, 4, 6, 7, 8, 11, 12, 13];
  for (const n of stays) assert.ok(!m.order.numbers.includes(n), `#${n} stays`);

  const all = mapIssues(data(undefined, [6]));
  assert.equal(all.scope.name, 'labelled');
  assert.deepEqual([...all.order.numbers].sort((a, b) => a - b), [2, 3, 9, 11, 13], 'the default: every rational-trains issue but the kept one and the one with both labels');
  assert.deepEqual(mapIssues(data()).order.numbers.length, 6);

  assert.deepEqual(planArgs(['--scope', 'open-linked', '--keep', '557,1265,1428']), { post: '', json: '', to: '', noBoard: false, scope: 'open-linked', keep: [557, 1265, 1428] });
  for (const argv of [['--scope', 'open'], ['--keep', '557,x']]) assert.throws(() => planArgs(argv), PlanError);
});

test('#2209 inScope: a labelled issue needs rational-trains alone, a linked one only no product label', () => {
  assert.ok(inScope({ why: 'labelled' }, [SYS, 'P1']));
  assert.ok(!inScope({ why: 'labelled' }, [SYS, PROD]));
  assert.ok(!inScope({ why: 'labelled' }, []));
  assert.ok(inScope({ why: 'linked' }, []));
  assert.ok(!inScope({ why: 'linked' }, [PROD]));
});

/** A GitHub that moves issues: the old address of a moved issue reads it in the new repository, as REST's redirect does. */
function fakeGitHub(issues, o = {}) {
  const here = new Map(issues.map((i) => [i.number, { ...i }]));
  const moved = new Map();
  const events = [];
  let next = 100;
  const json = (i, repo, number) => JSON.stringify({ number, title: i.title, labels: i.labels.map((name) => ({ name })), repository_url: `https://api.github.com/repos/${repo}`, html_url: `https://github.com/${repo}/issues/${number}` });
  const fail = (code) => Object.assign(new Error(`gh: HTTP ${code}`), { stderr: `gh: ${code === 404 ? 'Not Found' : 'Server Error'} (HTTP ${code})` });
  const gh = (args) => {
    if (args[0] === 'issue' && args[1] === 'transfer') {
      const n = Number(args[2]);
      events.push(`transfer ${n}`);
      if (o.failTransfer === n) throw fail(502);
      moved.set(n, o.silent ? next++ : next);
      here.delete(n);
      if (o.renamed) issues.find((i) => i.number === n).title = 'not the same';
      return o.silent ? '' : `https://github.com/${args[3]}/issues/${next++}\n`;
    }
    const [, repo, n] = /^repos\/(.+)\/issues\/(\d+)$/.exec(args[1]);
    events.push(`GET ${repo === REPO ? '' : 'new '}${n}`);
    if (o.failRead === Number(n)) throw fail(500);
    if (repo === TO) {
      const old = [...moved].find(([, to]) => to === Number(n))?.[0];
      return json(issues.find((i) => i.number === old), TO, Number(n));
    }
    if (moved.has(Number(n))) return json(issues.find((i) => i.number === Number(n)), TO, moved.get(Number(n)));
    if (!here.has(Number(n))) throw fail(404);
    return json(here.get(Number(n)), REPO, Number(n));
  };
  return { gh, events, here, moved, sleep: () => events.push('sleep') };
}

const entries = (numbers, why = 'labelled') => numbers.map((number) => ({ number, title: `issue ${number}`, state: 'open', why }));

test('#2209 --apply: read, transfer, read back, journal; the pause before the read; a skip; a transfer found done', () => {
  const run = { repo: REPO, to: TO, issues: [...entries([14, 1, 5], 'linked'), ...entries([2, 9])] };
  const github = fakeGitHub([issue(14, []), issue(1, []), issue(5, [PROD]), issue(2, [SYS]), issue(9, [SYS])]);
  github.gh(['issue', 'transfer', '1', TO, '--repo', REPO]);
  github.here.delete(9);
  github.events.length = 0;
  const journal = [];
  const r = applyMap(run, { gh: github.gh, sleep: github.sleep, log: () => {}, record: (e) => journal.push(e) });
  assert.deepEqual(r.moved, [14, 2]);
  assert.deepEqual(r.found, [1], 'a transfer that went through before a stop');
  assert.deepEqual(r.skipped.map((s) => s.number), [5, 9]);
  assert.ok(r.skipped[0].why.includes(`labels (${PROD}) no longer put it in scope`), r.skipped[0].why);
  assert.match(r.skipped[1].why, /gone/);
  assert.equal(r.failed, '');
  assert.deepEqual(github.events, ['GET 14', 'transfer 14', 'GET new 101', 'sleep', 'GET 1', 'GET 5', 'GET 2', 'transfer 2', 'GET new 102', 'sleep', 'GET 9']);
  assert.equal(PACE_MS, 8000);
  assert.deepEqual(journal.map((e) => [e.number, e.new, e.result]), [[14, 101, 'transferred'], [1, 100, 'found done'], [2, 102, 'transferred']]);
  assert.equal(journal[0].url, `https://github.com/${TO}/issues/101`);

  assert.deepEqual([journal[0].repo, journal[0].to], [REPO, TO]);
  const done = journalOf(`${journal.map((e) => JSON.stringify(e)).join('\n')}\n{"number":9,"ne`, { repo: REPO, to: TO });
  assert.deepEqual([...done.keys()], [14, 1, 2], 'a line cut mid-write is read past');
  const again = fakeGitHub([issue(5, [PROD])]);
  const r2 = applyMap(run, { gh: again.gh, sleep: again.sleep, log: () => {}, done });
  assert.deepEqual(r2.resumed, [14, 1, 2]);
  assert.ok(!again.events.some((e) => e.startsWith('transfer')));
});

test('#2209 --apply stops at the first failed transfer or read, and --limit runs the first N not yet done', () => {
  const issues = [issue(2, [SYS]), issue(3, [SYS]), issue(4, [SYS])];
  const failing = fakeGitHub(issues, { failTransfer: 3 });
  const r = applyMap({ repo: REPO, to: TO, issues: entries([2, 3, 4]) }, { gh: failing.gh, sleep: failing.sleep, log: () => {} });
  assert.deepEqual(r.moved, [2]);
  assert.match(r.failed, /^#3: .*502/);
  assert.ok(!failing.events.includes('GET 4'), 'what hangs on a failed issue waits');

  const unreadable = fakeGitHub(issues, { failRead: 2 });
  const r2 = applyMap({ repo: REPO, to: TO, issues: entries([2, 3]) }, { gh: unreadable.gh, sleep: unreadable.sleep, log: () => {} });
  assert.match(r2.stopped, /^#2: the read failed/);
  assert.deepEqual(unreadable.events, ['GET 2']);

  const silent = fakeGitHub([issue(2, [SYS])], { silent: true });
  const r4 = applyMap({ repo: REPO, to: TO, issues: entries([2]) }, { gh: silent.gh, sleep: silent.sleep, log: () => {}, record: (e) => assert.equal(e.new, 100) });
  assert.deepEqual([r4.moved, silent.events], [[2], ['GET 2', 'transfer 2', 'GET 2']], 'no address printed: read back through the redirect');
  const renamed = fakeGitHub([issue(2, [SYS])], { renamed: true });
  assert.match(applyMap({ repo: REPO, to: TO, issues: entries([2]) }, { gh: renamed.gh, sleep: () => {}, log: () => {} }).failed, /read back otherwise/);

  const limited = fakeGitHub(issues);
  const r3 = applyMap({ repo: REPO, to: TO, issues: entries([2, 3, 4]) }, { gh: limited.gh, sleep: limited.sleep, log: () => {}, limit: 1, done: new Map([[2, { number: 2, new: 7 }]]) });
  assert.deepEqual([r3.resumed, r3.moved], [[2], [3]]);
});

function quiet(fn) {
  const out = [];
  const [o, e] = [process.stdout.write, process.stderr.write];
  process.stdout.write = (s) => out.push(String(s)) > 0;
  process.stderr.write = (s) => out.push(String(s)) > 0;
  try {
    return { result: fn(), out: out.join('') };
  } finally {
    process.stdout.write = o;
    process.stderr.write = e;
  }
}

test("#2209 main: --plan reads no GitHub, --apply's refusals touch nothing, the canary's --only, and a resume", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-transfer-2209-'));
  try {
    const map = path.join(dir, 'map.json');
    fs.writeFileSync(map, JSON.stringify({ at: '2026-11-01T17:00:00Z', ...mapIssues(data('open-linked', [6])) }));
    const github = fakeGitHub(data().issues);
    const io = { gh: github.gh, sleep: github.sleep, repo: REPO, today: '2026-11-01' };

    const plan = quiet(() => main(['--plan', map, '--limit', '2'], io));
    assert.equal(plan.result, 0, plan.out);
    assert.match(plan.out, /scope `open-linked`, kept: #6/);
    assert.match(plan.out, /This run: 2 transfers, one every 8 s/);
    assert.ok(plan.out.indexOf('#14 (closed, linked)') < plan.out.indexOf('#9 (open, labelled)'));

    const refusals = [
      ['--apply', map, '--to', TO],
      ['--apply', map, '--to', TO, '--day', '2026-11-02'],
      ['--apply', map, '--day', '2026-11-01'],
      ['--apply', map, '--to', REPO, '--day', '2026-11-01'],
      ['--apply', map, '--to', TO, '--day', '2026-11-01', '--only', '3'],
      ['--plan', map, '--apply', map],
      ['--plan', map, '--to', TO],
    ];
    for (const argv of refusals) assert.equal(quiet(() => main(argv, io)).result, 2, argv.join(' '));
    const other = path.join(dir, 'other.json');
    fs.writeFileSync(other, JSON.stringify({ repo: 'someone/else', scope: { name: 'labelled', keep: [], issues: [] } }));
    assert.equal(quiet(() => main(['--plan', other], io)).result, 2);
    assert.deepEqual(github.events, [], '--plan and every refusal read and write nothing');

    const canary = quiet(() => main(['--apply', map, '--to', TO, '--day', '2026-11-01', '--only', '2'], io));
    assert.equal(canary.result, 0, canary.out);
    assert.deepEqual(github.events.filter((e) => e.startsWith('transfer')), ['transfer 2']);
    assert.match(canary.out, /of 1 issues, 1 transferred and read back; 0 found done; 0 done in an earlier run/);

    const rest = quiet(() => main(['--apply', map, '--to', TO, '--day', '2026-11-01'], io));
    assert.equal(rest.result, 0, rest.out);
    assert.match(rest.out, /of 5 issues, 4 transferred and read back; 0 found done; 1 done in an earlier run/);
    assert.equal(fs.readFileSync(`${map}.journal`, 'utf8').trim().split('\n').length, 5);
    assert.deepEqual(github.events.filter((e) => e.startsWith('transfer')).length, 5, 'nothing transferred twice');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#2215 a journal is bound to its source and destination: another pair, or none, is refused before any read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-transfer-2215-'));
  try {
    const map = path.join(dir, 'map.json');
    fs.writeFileSync(map, JSON.stringify({ repo: 'o/b', scope: { name: 'labelled', keep: [], issues: entries([2]) } }));
    const calls = [];
    const io = { gh: (args) => calls.push(args.join(' ')) && '', sleep: () => {}, repo: 'o/b', today: '2026-11-01' };
    const apply = ['--apply', map, '--to', 'o/y', '--day', '2026-11-01'];
    const line = (o) => `${JSON.stringify({ number: 2, new: 7, url: 'u', result: 'transferred', at: 'now', ...o })}\n`;

    const cases = [
      [line({ repo: 'o/a', to: 'o/x' }), true],
      [line({ repo: 'o/b', to: 'o/x' }), false],
      [line({}), true],
      [line({ repo: 'O/B', to: 'o/y' }) + line({ repo: 'o/a', to: 'o/y' }), true],
      [line({ repo: 'o/b', to: 'o/y' }) + line({ repo: 'o/b', to: 'o/x' }), true],
    ];
    for (const [text, planToo] of cases) {
      fs.writeFileSync(`${map}.journal`, text);
      for (const argv of planToo ? [apply, ['--plan', map]] : [apply]) {
        const r = quiet(() => main(argv, io));
        assert.equal(r.result, 2, `${argv[0]} ${text}`);
        assert.match(r.out, /map\.json\.journal: holds issues done for .+, and this run is o\/b → /);
      }
      assert.equal(fs.readFileSync(`${map}.journal`, 'utf8'), text, 'the journal is not written to');
    }
    fs.writeFileSync(`${map}.journal`, cases[3][0]);
    assert.match(quiet(() => main(apply, io)).out, /holds issues done for O\/B → o\/y, o\/a → o\/y, and this run is o\/b → o\/y/);
    assert.deepEqual(calls, [], 'nothing read, nothing transferred');
    fs.writeFileSync(`${map}.journal`, cases[1][0]);
    assert.match(quiet(() => main(['--plan', map], io)).out, /1 done in .*, all o\/b → o\/x\./, '--plan names no destination: it shows the journal\'s');

    fs.writeFileSync(`${map}.journal`, line({ repo: 'O/B', to: 'o/Y' }));
    const resumed = quiet(() => main(apply, io));
    assert.equal(resumed.result, 0, resumed.out);
    assert.match(resumed.out, /of 1 issues, 0 transferred and read back; 0 found done; 1 done in an earlier run/);
    assert.match(quiet(() => main(['--plan', map], io)).out, /1 done in .*\n.*This run: 0 transfers/);
    assert.deepEqual(calls, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#2209 the arguments, and the one write', () => {
  assert.deepEqual(parseArgs(['--apply', 'm.json', '--to', TO, '--day', '2026-11-01', '--only', '1381', '--limit', '3']), { plan: '', apply: 'm.json', to: TO, day: '2026-11-01', journal: '', only: [1381], limit: 3 });
  for (const argv of [[], ['--plan', 'm', '--limit', '0'], ['--plan', 'm', '--only', '#1381'], ['--apply', 'm', '--day', 'today'], ['--apply', 'm', '--to', 'nope'], ['--transfer', 'x'], ['--plan']]) assert.throws(() => parseArgs(argv), undefined, argv.join(' '));
  const code = fs
    .readFileSync(path.join(systemRoot(), 'move/transfer.mjs'), 'utf8')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*)/.test(l))
    .join('\n');
  assert.equal(code.match(/'transfer'/g)?.length, 1);
  for (const write of [/'POST'|'PATCH'|'PUT'|'DELETE'|'--method'/, /'label'|'edit'|'comment'|'create'/, /graphql/i]) assert.doesNotMatch(code, write, String(write));
});

test('#2209 the-move.md carries the scope and the tool', () => {
  const page = fs.readFileSync(path.join(productRoot(), 'docs/designs/the-move.md'), 'utf8');
  assert.match(page, /rational-trains\/move\/transfer\.mjs/);
  assert.match(page, /--scope open-linked/);
  assert.match(page, /--keep 557,1265,1428/);
});
