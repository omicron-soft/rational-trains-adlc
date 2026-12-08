import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { issueRef, mapIssues, orderOf, pathHint, prose, refsIn, reportOf, sideOf, SIDES, titlePrefixes } from '../../move/issues.mjs';
import { parseArgs, PlanError, pathHintsOf, readAll, trainTemplates } from '../../move/issues-plan.mjs';
import { codeBlock, inlineCode } from '../lib/comment.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = 'o/r';
const SYS = SIDES.system;
const PROD = SIDES.product;

const issue = (number, labels, o = {}) => ({
  number,
  title: o.title ?? `issue ${number}`,
  state: o.state ?? 'open',
  labels,
  milestone: o.milestone ?? null,
  parent: o.parent ? { repo: o.parentRepo ?? REPO, number: o.parent } : null,
  created: o.created ?? '2026-10-20T00:00:00Z',
  subTotal: o.subTotal ?? 0,
  blockedBy: o.blockedBy ?? 0,
  body: o.body ?? '',
});

function fixture() {
  const issues = [
    issue(1, [SYS], { title: 'Autopilot train: Demo 0.5.1 (#2, #3)', subTotal: 2, body: 'cars #2 and #3, see `#99` and owner/x#5' }),
    issue(2, [PROD], { parent: 1, body: 'fixes the app' }),
    issue(3, [SYS], { parent: 1, milestone: 'Phase 5', body: 'tool change, after #4. Closes #3' }),
    issue(4, [SYS, 'epic'], { title: 'Epic: the move', subTotal: 1, milestone: 'Phase 5' }),
    issue(5, [SYS, 'P2'], { parent: 4, blockedBy: 1, body: 'blocked by #6, see #40 (a pull request) and #77' }),
    issue(6, [PROD]),
    issue(7, [], { state: 'closed', created: '2026-10-01T00:00:00Z', body: 'changes rational-trains/train/gate.mjs and tools/train/x.mjs' }),
    issue(8, [], { parent: 4 }),
    issue(9, [], { parent: 1, body: 'apps/web/x.js apps/web/y.js' }),
    issue(10, [SYS, PROD]),
  ];
  return {
    repo: REPO,
    issues,
    pulls: [
      { number: 40, state: 'open', body: 'Closes #5 and fixes #6' },
      { number: 41, state: 'closed', body: 'Closes #3' },
      { number: 42, state: 'open', body: 'see #4' },
    ],
    comments: [
      { issue: 3, body: 'car report: #1 #2 #40' },
      { issue: 3, body: 'no references, only `#12` in code' },
      { issue: 2, body: 'from the product side: #5' },
    ],
    deps: new Map([[5, [{ repo: REPO, number: 6 }]]]),
    board: [
      { issue: 3, repo: REPO, fields: ['Status', 'Car #'] },
      { issue: 2, repo: REPO, fields: ['Status'] },
      { issue: 5, repo: 'other/repo', fields: ['Status'] },
    ],
    target: { repo: 'o/rational-trains', readable: true, labels: ['P2', SYS.toUpperCase()], milestones: [] },
    trainPrefixes: ['Autopilot train'],
    pathHints: { system: ['rational-trains/', 'tools/train/'], product: ['apps/', 'supabase/'] },
  };
}

test('#1601 the side is one label, never none or both', () => {
  assert.equal(sideOf([SYS, 'P2']), 'system');
  assert.equal(sideOf([PROD]), 'product');
  assert.equal(sideOf([]), 'none');
  assert.equal(sideOf([SYS, PROD]), 'both');
  assert.deepEqual(issueRef('https://api.github.com/repos/o/r/issues/12'), { repo: 'o/r', number: 12 });
  assert.equal(issueRef(null), null);
});

test('#1601 a bare #N is a reference; code, owner/repo#N and fragments are not', () => {
  const text = ['See #12, owner/x#13 and https://e.com/p.html#14 or &#15;.', '```', '#16 in a fence', '```', 'Inline `#17` and (#18).', 'Closes #19; fixes: #20, Resolved #21'].join('\n');
  const { refs, closing } = refsIn(text);
  assert.deepEqual(refs, [12, 18, 19, 20, 21]);
  assert.deepEqual(closing, [19, 20, 21]);
  assert.ok(!prose('a\n```js\n#1\n```\nb').includes('#1'));
  assert.ok(!prose('a <!-- #2 --> b').includes('#2'));
});

test('#1633 code is stripped by its own delimiters, as codeBlock() and inlineCode() write it', () => {
  const quoted = codeBlock('the model said:\n~~~\nsee #9 in a fence\n~~~\nand #10', 1000);
  assert.match(quoted, /^~~~~text\n/, 'the renderer fences it with four tildes');
  const comment = `A finding, quoted:\n${quoted}\nActual follow-up: #1601`;
  assert.deepEqual(refsIn(comment).refs, [1601]);
  const span = inlineCode('run `x` for #7');
  assert.match(span, /^`` .* ``$/, 'the renderer spans it with two backticks');
  assert.deepEqual(refsIn(`Title: ${span} and #12, then \`#13\` and #14`).refs, [12, 14]);
  assert.deepEqual(refsIn('a ``x ``` #3 ``` y`` #4').refs, [4]);
  assert.deepEqual(refsIn('a lone ` then #5').refs, [5]);
  assert.deepEqual(refsIn('````md\n#20\n```\n~~~~\n#21\n````\n#22').refs, [22]);
  assert.deepEqual(refsIn('```\n#30\n``` not a closer\n#31\n```\n#32').refs, [32]);
  assert.deepEqual(refsIn('#40\n~~~\n#41\n#42').refs, [40]);
  assert.deepEqual(refsIn('#50\r\n~~~~text\r\n~~~\r\n#51\r\n~~~~\r\n#52').refs, [50, 52]);
  assert.deepEqual(refsIn('    ```\n#60\n').refs, [60]);
  const d = fixture();
  d.comments.push({ issue: 4, body: comment });
  assert.equal(mapIssues(d).refs.textsToEdit, mapIssues(fixture()).refs.textsToEdit + 1);
});

test('#1601 the map of a small repository', () => {
  const m = mapIssues(fixture());
  assert.equal(m.counts.moving, 4);
  assert.deepEqual(
    m.unsided.map((u) => [u.number, u.side, u.lean]),
    [
      [7, 'none', 'system'],
      [8, 'none', 'system'],
      [9, 'none', 'product'],
      [10, 'both', ''],
    ],
  );
  assert.match(m.unsided.find((u) => u.number === 9).hint, /apps\/ 2/);
  assert.match(m.unsided.find((u) => u.number === 8).hint, /parent #4 is rational-trains/);
  assert.match(m.unsided.find((u) => u.number === 7).why, /before the side labels/);

  assert.deepEqual(
    m.crossing.map((x) => [x.kind, x.from, x.to, x.moving]),
    [
      ['parent', 2, '#1', 'the parent'],
      ['blocked by', 5, '#6', 'the blocked'],
      ['parent', 8, '#4', 'the parent'],
      ['parent', 9, '#1', 'the parent'],
    ],
  );
  assert.deepEqual(m.crossingBy[0], { issue: 1, links: 2, title: 'Autopilot train: Demo 0.5.1 (#2, #3)', state: 'open' });
  assert.equal(m.trains.moving, 1);
  assert.equal(m.trains.links, 2);

  assert.deepEqual(m.labels.filter((l) => !l.there).map((l) => l.name).sort(), ['epic']);
  assert.deepEqual(m.milestones, [{ name: 'Phase 5', count: 2, there: false }]);

  assert.deepEqual(m.board, { items: 1, fields: [{ name: 'Car #', count: 1 }, { name: 'Status', count: 1 }] });

  // References: #1's body (#2, #3; `#99` in code and owner/x#5 are not), #3's body (#4, #3), #3's first comment
  // (#1, #2, #40), #5's body (#6, #40, #77). #3's second comment has only code.
  assert.equal(m.refs.textsToEdit, 4);
  assert.equal(m.refs.bodies, 3);
  assert.equal(m.refs.comments, 1);
  assert.deepEqual(m.refs.kinds, { moves: 4, stays: 3, 'pull request': 2, nothing: 1 });
  assert.equal(m.refs.inbound, 4);
  assert.deepEqual(m.closing, [{ pull: 40, issue: 5 }]);

  assert.deepEqual(m.writes.transfers, 4);
  assert.equal(m.writes.must, 4 + 1 + 1);
  assert.equal(m.writes.board, 1 + 2);
});

test('#1601 the order: epics, then what others hang on, then by number', () => {
  const moving = [issue(3, [SYS], { parent: 9 }), issue(5, [SYS]), issue(7, [SYS]), issue(9, [SYS, 'epic'])];
  const local = (r) => r?.repo === REPO;
  const children = new Map([[9, [3]]]);
  const deps = new Map([[5, [{ repo: REPO, number: 7 }]]]);
  const moves = new Set([3, 5, 7, 9]);
  assert.deepEqual(orderOf(moving, { local, children, deps, moves }), { numbers: [9, 3, 7, 5], epics: [9], cycle: [] });

  const loop = new Map([
    [5, [{ repo: REPO, number: 7 }]],
    [7, [{ repo: REPO, number: 5 }]],
  ]);
  const o = orderOf([issue(5, [SYS]), issue(7, [SYS])], { local, children: new Map(), deps: loop, moves: new Set([5, 7]) });
  assert.deepEqual(o.numbers, [5, 7]);
  assert.deepEqual(o.cycle, [5]);
});

test('#1601 the train issues come from the templates', () => {
  assert.deepEqual(titlePrefixes(['---\nname: x\ntitle: "Autopilot train: <name> <v>"\n---\nbody', '---\ntitle: \'\'\n---', 'no front matter']), ['Autopilot train']);
  const real = titlePrefixes(trainTemplates());
  assert.ok(real.includes('Autopilot train'), real.join(' | '));
  assert.ok(real.some((p) => p.startsWith('Close-out')), real.join(' | '));
});

// protects: the side hints for an unlabelled issue lean only when one side clearly dominates
test('#1601 the path hints', () => {
  const h = pathHintsOf(
    [{ path: 'rational-trains/' }, { path: 'docs/designs/train-lanes.md' }],
    [{ old: 'tools/train/gate.mjs' }, { old: 'tools/train/sub/x.mjs' }, { old: 'docs/designs/conductor-rules.md' }, { old: 'rational-trains/old/a.mjs' }],
    ['rational-trains/train/gate.mjs', 'docs/designs/train-lanes.md', 'tools/other/y.mjs'],
    { 'apps/': { side: 'product' }, 'docs/': { side: 'product' }, 'tools/': { side: 'product' }, '.wrangler/': { side: 'product' }, 'rational-trains/': { side: 'system' } },
  );
  assert.deepEqual(h, { system: ['docs/designs/train-lanes.md', 'rational-trains/', 'tools/train/'], product: ['apps/'] });

  assert.equal(pathHint('rational-trains/a rational-trains/b', h).lean, 'system');
  assert.equal(pathHint('rational-trains/a', h).lean, '');
  assert.equal(pathHint('rational-trains/a apps/x apps/y apps/z', h).lean, 'product');
  assert.equal(pathHint('rational-trains/a rational-trains/b apps/x apps/y', h).lean, 'both');
  assert.deepEqual(pathHint('nothing', h), { lean: '', text: '' });
  assert.deepEqual(pathHint('rational-trains/a', undefined), { lean: '', text: '' });
});

test('#1601 the report: read-only, and under the comment size', () => {
  const small = reportOf(mapIssues(fixture()), { at: '2026-10-24T12:00:00Z', reads: 9 });
  assert.match(small, /Read-only: no issue was transferred/);
  assert.match(small, /\| labels of moving issues/);
  assert.match(small, /#40 closes #5/);

  const d = fixture();
  for (let n = 100; n < 3100; n += 1) d.issues.push(issue(n, n % 2 ? [SYS] : [], { title: 'x'.repeat(120), state: n % 2 ? 'closed' : 'open', body: '#1 #2 #3' }));
  const big = reportOf(mapIssues(d), { at: '2026-10-24T12:00:00Z', reads: 9 });
  assert.ok(big.length < 65536, String(big.length));
  assert.match(big, /more lines: run with --json for the whole list/);
});

function fakeGh(routes) {
  const asked = [];
  const find = (p) => {
    asked.push(p);
    const key = Object.keys(routes)
      .filter((k) => p === k || (p.startsWith(k) && (k.endsWith('?') || /[?/]/.test(p[k.length]))))
      .sort((a, b) => b.length - a.length)[0];
    return key === undefined ? undefined : routes[key];
  };
  return {
    asked,
    pages: (p) => {
      const r = find(p);
      if (r === undefined || r === null) throw new Error(`no route ${p}`);
      return { pages: r, calls: r.length };
    },
    maybe: (p) => {
      const r = find(p);
      return r ? { pages: r, calls: r.length } : null;
    },
    log: () => {},
  };
}

const apiIssue = (n, labels, o = {}) => ({ number: n, title: `t${n}`, state: 'open', labels: labels.map((name) => ({ name })), milestone: null, created_at: '2026-10-20T00:00:00Z', body: '', sub_issues_summary: { total: 0 }, issue_dependencies_summary: { total_blocked_by: 0 }, ...o });

// protects: the reader reads only over REST GETs and splits pull requests from issues
test('#1601 the reader', () => {
  const gh = fakeGh({
    'repos/o/r/issues?': [[apiIssue(1, [SYS], { parent_issue_url: 'https://api.github.com/repos/o/r/issues/2', issue_dependencies_summary: { total_blocked_by: 1 } }), apiIssue(2, [PROD]), { ...apiIssue(3, []), pull_request: {} }]],
    'repos/o/r/issues/comments': [[{ issue_url: 'https://api.github.com/repos/o/r/issues/1', body: '#2' }], [{ issue_url: 'bad', body: '' }]],
    'repos/o/r/issues/1/dependencies/blocked_by': [[{ url: 'https://api.github.com/repos/o/r/issues/2', number: 2 }]],
    'users/o': [[{ type: 'User' }]],
    'users/o/projectsV2/2/fields': [[{ id: 1, name: 'Title', data_type: 'title' }, { id: 7, name: 'Status', data_type: 'single_select' }]],
    'users/o/projectsV2/2/items': [[{ content_type: 'Issue', content: { url: 'https://api.github.com/repos/o/r/issues/1' }, fields: [{ name: 'Status', value: { name: 'Done' } }, { name: 'Car #', value: null }] }, { content_type: 'DraftIssue', content: {} }]],
    'repos/o/new': null,
  });
  const r = readAll({ repo: 'o/r', to: 'o/new', owner: 'o', board: 2 }, gh);
  assert.deepEqual(r.data.issues.map((i) => i.number), [1, 2]);
  assert.deepEqual(r.data.pulls.map((p) => p.number), [3]);
  assert.deepEqual(r.data.issues[0].parent, { repo: 'o/r', number: 2 });
  assert.deepEqual(r.data.comments, [{ issue: 1, body: '#2' }]);
  assert.deepEqual([...r.data.deps], [[1, [{ repo: 'o/r', number: 2 }]]]);
  assert.deepEqual(r.data.board, [{ issue: 1, repo: 'o/r', fields: ['Status'] }]);
  assert.deepEqual(r.data.target, { repo: 'o/new', readable: false, labels: [], milestones: [] });
  assert.ok(gh.asked.some((p) => p.includes('projectsV2/2/items') && p.includes('fields=7')), gh.asked.join('\n'));
  assert.ok(!gh.asked.some((p) => p.includes('fields=1')));
  assert.equal(r.reads, 8);

  assert.throws(() => readAll({ repo: 'o/r', to: 'o/new', owner: 'o', board: 2 }, fakeGh({ 'repos/o/r/issues?': [[]] })), PlanError);
  const noBoard = fakeGh({ 'repos/o/r/issues?': [[apiIssue(1, [SYS])]], 'repos/o/r/issues/comments': [[]], 'repos/o/new': [[{}]], 'repos/o/new/labels': [[{ name: 'P2' }]], 'repos/o/new/milestones': [[{ title: 'Phase 5' }]] });
  const r2 = readAll({ repo: 'o/r', to: 'o/new', owner: 'o', board: 2, noBoard: true }, noBoard);
  assert.equal(r2.data.board, null);
  assert.deepEqual(r2.data.target, { repo: 'o/new', readable: true, labels: ['P2'], milestones: ['Phase 5'] });
});

test('#1601 the arguments, and the one write', () => {
  assert.deepEqual(parseArgs(['--post', '1428', '--json', 'x.json', '--no-board']), { post: '1428', json: 'x.json', to: '', noBoard: true, scope: 'labelled', keep: [] });
  assert.throws(() => parseArgs(['--post', 'abc']), PlanError);
  assert.throws(() => parseArgs(['--to', 'nope']), PlanError);
  assert.throws(() => parseArgs(['--transfer']), PlanError);

  for (const file of ['issues.mjs', 'issues-plan.mjs']) {
    const code = fs
      .readFileSync(path.join(HERE, '../../move', file), 'utf8')
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\*)/.test(l))
      .join('\n');
    for (const write of [/'transfer'/, /'edit'/, /'POST'|'PATCH'|'PUT'|'DELETE'/, /item-add|item-edit|field-create/, /graphql/i, /'issue', 'create'/, /'label'/]) assert.doesNotMatch(code, write, `${file}: ${write}`);
    if (file === 'issues-plan.mjs') assert.match(code, /\['issue', 'comment', o\.post/);
  }
});
