// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { codeBlock, inlineCode } from '../lib/comment.mjs';
import { mapIssues, prose, proseMap, refsIn, SIDES } from '../../move/issues.mjs';
import { applyPlan, changedLines, digest, journalKeys, main, MAX_TEXT, PACE_MS, parseArgs, planText, qualify, refsPlan, savedPlan } from '../../move/refs.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const ROOT = productRoot();
const Q = REPO;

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

const CASES = [
  ['a reference', 'See #12.', `See ${Q}#12.`],
  ['at the start, and twice on a line', '#5 then #6', `${Q}#5 then ${Q}#6`],
  ['in parentheses and brackets', '(#18) [#19] [see #27]', `(${Q}#18) [${Q}#19] [see ${Q}#27]`],
  ["in a link's text: already a link", '[#19](https://e.com/issues/19) and [train #20](https://e.com/20) then #28', `[#19](https://e.com/issues/19) and [train #20](https://e.com/20) then ${Q}#28`],
  ["in a link's target: an anchor or a relative address", '[Summary](#1-summary) [x](#12) [y](/search?q=#13) [z](../a.md#14 "t") #29', `[Summary](#1-summary) [x](#12) [y](/search?q=#13) [z](../a.md#14 "t") ${Q}#29`],
  ['in an HTML address', '<a href="#12">x</a> <img src=\'#13\'> #30', `<a href="#12">x</a> <img src='#13'> ${Q}#30`],
  ['after a closing keyword', 'Closes #20; fixes: #21', `Closes ${Q}#20; fixes: ${Q}#21`],
  ['in a code span', 'run `gh issue view #17` for #22', `run \`gh issue view #17\` for ${Q}#22`],
  ['right after a code span', 'see `x`#23', `see \`x\`${Q}#23`],
  ['in a fenced block', 'a\n```js\n#16 in a fence\n```\nb #24', `a\n\`\`\`js\n#16 in a fence\n\`\`\`\nb ${Q}#24`],
  ['in an HTML comment', 'a <!-- #2 --> b #25', `a <!-- #2 --> b ${Q}#25`],
  ['in web addresses', 'https://e.com/p.html#14 https://e.com/#15 https://e.com/?q=#16 https://github.com/o/r/issues/12 and #26', `https://e.com/p.html#14 https://e.com/#15 https://e.com/?q=#16 https://github.com/o/r/issues/12 and ${Q}#26`],
  ['inside words and entities', 'abc#12 C#7 &#15; x-#8 y.#9 ##10', 'abc#12 C#7 &#15; x-#8 y.#9 ##10'],
  ['already qualified', `owner/x#13 and ${Q}#14`, `owner/x#13 and ${Q}#14`],
  ['Windows line ends', 'a #1\r\nb #2\r\n', `a ${Q}#1\r\nb ${Q}#2\r\n`],
  ['a number too long to be one', '#1234567 and #123456', `#1234567 and ${Q}#123456`],
];

const F = '```';
const T = '~~~';
const CASES_1675 = [
  ['C5: a fence indented 4 under a numbered item', `1. Step:\n\n    ${F}\n    a\n\n    '#123456'\n    ${F}\n2. then #7`, `1. Step:\n\n    ${F}\n    a\n\n    '#123456'\n    ${F}\n2. then ${Q}#7`],
  ['C5: a fence indented 4 under a bullet', `- item\n    ${T}\n    #5\n    ${T}\n#6`, `- item\n    ${T}\n    #5\n    ${T}\n${Q}#6`],
  ['C5: a fence in a nested item', '- a\n  - b\n      ~~~\n      #8\n      ~~~\n#9', `- a\n  - b\n      ~~~\n      #8\n      ~~~\n${Q}#9`],
  ['C5: a fence opened on the marker line', `1. ${F}sh\n   gh issue view #10\n   ${F}\n#11`, `1. ${F}sh\n   gh issue view #10\n   ${F}\n${Q}#11`],
  ['C5: a blank line inside an item\'s fence', `- a\n    ${F}\n\n    #18\n    ${F}\n#19`, `- a\n    ${F}\n\n    #18\n    ${F}\n${Q}#19`],
  ['C5: a lazy line, then a fence in the item', `- item\nlazy #20\n    ${T}\n    #21\n    ${T}`, `- item\nlazy ${Q}#20\n    ${T}\n    #21\n    ${T}`],
  ['C5: the item ends, and its fence with it', `- item\n  ${F}\n  #14\nafter #15`, `- item\n  ${F}\n  #14\nafter ${Q}#15`],
  ['C5: a fence in a quote', `> ${T}\n> #12\n> ${T}\n#13`, `> ${T}\n> #12\n> ${T}\n${Q}#13`],
  ['C5: the quote ends, and its fence with it', `> ${F}\n> #16\n#17`, `> ${F}\n> #16\n${Q}#17`],
  ['C5: a fence in a quoted item', `> - a\n>     ${T}\n>     #22\n>     ${T}\n> #23`, `> - a\n>     ${T}\n>     #22\n>     ${T}\n> ${Q}#23`],
  ['C5 (Gemini G2): a quote inside an item keeps the item open', `1. a\n   > quote\n    ${T}\n    #5\n    ${T}\n#6`, `1. a\n   > quote\n    ${T}\n    #5\n    ${T}\n${Q}#6`],
  ['C5: the items of a quote end with it', `> - a\n\nb\n    ${T}\n#7`, `> - a\n\nb\n    ${T}\n${Q}#7`],
  ['C5: 4 spaces with no item around is no fence', `para\n    ${F}\n#24`, `para\n    ${F}\n${Q}#24`],
  ['C6: a target on a line of its own', '[Summary](\n#1-summary\n) #2', `[Summary](\n#1-summary\n) ${Q}#2`],
  ['C6: parentheses in a target', '[x](a(b)#5) [y](https://e.com/a_(b)#6) #3', `[x](a(b)#5) [y](https://e.com/a_(b)#6) ${Q}#3`],
  ['C6: an angle-bracket target, and a title on the next line', '[x](<a b#6>) [y](\n#7\n"t") #4', `[x](<a b#6>) [y](\n#7\n"t") ${Q}#4`],
  ['C6: link text over a line end', '[see\n#8](https://e.com/8) #9', `[see\n#8](https://e.com/8) ${Q}#9`],
  ['C6 (Gemini G1): an escaped bracket in link text', '[text \\]](#1-summary) #2', `[text \\]](#1-summary) ${Q}#2`],
  ['C6: a pair of brackets in link text', '[a [b] c](#1-x) #3', `[a [b] c](#1-x) ${Q}#3`],
  ['C6: a space in a target makes no link', '[x](see #10 here)', `[x](see ${Q}#10 here)`],
  ['C6: a blank line breaks link text', '[a\n\n#11](u)', `[a\n\n${Q}#11](u)`],
  ['A2: parentheses in a web address', 'https://e.com/wiki/A_(b)#5 and (https://e.com/x) #6', `https://e.com/wiki/A_(b)#5 and (https://e.com/x) ${Q}#6`],
];

test('#1642 #1675 the fixture: each case rewrites as written, and a second run changes nothing', () => {
  for (const [name, text, want] of [...CASES, ...CASES_1675]) {
    const q = qualify(text, Q);
    assert.equal(q.text, want, name);
    assert.equal(q.numbers.length, refsIn(text).refs.length, `${name}: the map counts what the rewrite qualifies`);
    const again = qualify(q.text, Q);
    assert.equal(again.text, q.text, `${name}: a second run changes nothing`);
    assert.deepEqual(again.numbers, [], name);
    assert.deepEqual(refsIn(q.text).refs, [], `${name}: no bare reference left for the map`);
  }
});

test("#1642 the rewrite follows the map's reader through #1633's code", () => {
  const quoted = codeBlock('the model said:\n~~~\nsee #9 in a fence\n~~~\nand #10', 1000);
  const span = inlineCode('run `x` for #7');
  const texts = [
    `A finding, quoted:\n${quoted}\nActual follow-up: #1601`,
    `Title: ${span} and #12, then \`#13\` and #14`,
    'a ``x ``` #3 ``` y`` #4',
    'a lone ` then #5',
    '````md\n#20\n```\n~~~~\n#21\n````\n#22',
    '```\n#30\n``` not a closer\n#31\n```\n#32',
    '#40\n~~~\n#41\n#42',
    '#50\r\n~~~~text\r\n~~~\r\n#51\r\n~~~~\r\n#52',
    '    ```\n#60\n',
  ];
  for (const text of texts) {
    const q = qualify(text, Q);
    assert.deepEqual(q.numbers, refsIn(text).refs, text);
    assert.deepEqual(refsIn(q.text).refs, [], text);
    assert.equal(q.text.split(`${Q}#`).join('#'), text, text);
  }
  assert.equal(qualify(texts[0], Q).text, `A finding, quoted:\n${quoted}\nActual follow-up: ${Q}#1601`);
});

test('#1642 proseMap: each kept character points at itself in the original', () => {
  const texts = [...CASES.map((c) => c[1]), ...CASES_1675.map((c) => c[1]), 'x\n```\ncode\n```\n\n\ny `a` z <!-- c --> #1', '~~~\nnever closed #2', '\n\n#3\n'];
  for (const text of texts) {
    const m = proseMap(text);
    assert.equal(m.text, prose(text));
    assert.equal(m.at.length, m.text.length);
    for (let k = 0; k < m.text.length; k += 1) {
      assert.equal(text[m.at[k]], m.text[k], `${JSON.stringify(text)} at ${k}`);
      if (k) assert.ok(m.at[k] > m.at[k - 1], 'in order');
    }
  }
  assert.equal(prose('a\n```\nb\n```\nc `d` e <!-- f -->'), 'a\nc  e ');
});

const SYS = 'rational-trains';
const PROD = SIDES.product;
const issue = (number, labels, body, state = 'open') => ({ number, title: `issue ${number}`, state, labels, milestone: null, parent: null, created: '2026-10-20T00:00:00Z', subTotal: 0, blockedBy: 0, body });
const fixture = () => ({
  repo: Q,
  issues: [issue(3, [SYS], 'Body: see #1 and `#2`'), issue(1, [SYS], 'no reference', 'closed'), issue(2, [PROD], 'stays: #3'), issue(4, [SYS], 'see #2, #3', 'closed'), issue(5, [], 'no side: #3')],
  comments: [
    { id: 902, issue: 3, body: 'second: #4' },
    { id: 901, issue: 3, body: 'first: #1 #2 #5' },
    { id: 903, issue: 2, body: 'on a staying issue: #3' },
    { id: 904, issue: 1, body: '```\n#9\n```' },
  ],
});

test("#1642 the plan: the moving issues' texts, and the map's totals on the same read", () => {
  const d = fixture();
  const p = refsPlan(d);
  assert.deepEqual(p.texts.map((t) => t.key), ['body:3', 'body:4', 'comment:901', 'comment:902']);
  assert.deepEqual(p.texts.map((t) => t.count), [1, 2, 3, 1]);
  assert.deepEqual(p.texts[2].numbers, [1, 2, 5]);
  assert.deepEqual(p.counts, { moving: 3, texts: 4, refs: 7, bodies: 2, openBodies: 1, comments: 2, tooLong: 0 });
  const m = mapIssues({ ...d, pulls: [], deps: new Map(), board: null, target: { repo: '', readable: false, labels: [], milestones: [] } });
  assert.equal(p.map.refs, m.refs.total);
  assert.equal(p.map.texts, m.refs.textsToEdit);
  assert.equal(p.same, true);
  assert.equal(p.texts[0].before, digest('Body: see #1 and `#2`'));
  assert.equal(p.texts[0].after, digest(`Body: see ${Q}#1 and \`#2\``));
  assert.deepEqual(changedLines('a\n#1\nb', `a\n${Q}#1\nb`), [{ old: '#1', new: `${Q}#1` }]);

  const saved = JSON.stringify(savedPlan(p, '2026-10-25T00:00:00Z'));
  for (const body of [...d.issues.map((i) => i.body), ...d.comments.map((c) => c.body)]) assert.ok(!saved.includes(JSON.stringify(body)), body);
  assert.ok(!saved.includes('"lines"'));

  const text = planText(p, { at: '2026-10-25T08:00:00Z', samples: 2, predicted: { at: '2026-10-24T10:00:00Z', refs: 5, texts: 4, moving: 3 } });
  assert.match(text, /\*\*7 bare `#N` in 4 texts\*\* of the 3 moving issues: 2 bodies \(1 of open issues\) and 2 comments/);
  assert.match(text, /The map, on the same read: 7 in 4 texts \(2 bodies, 2 comments\)\. The same\./);
  assert.match(text, /predicted 5 in 4 texts, 3 moving issues; today \+2 references, 0 texts, 0 moving issues/);
  assert.match(text, /\| comment:901 \| #3 \| 3 \|/);
  assert.match(text, /the first 2 texts/);
  assert.ok(text.includes(`    + Body: see ${Q}#1 and \`#2\``));
  assert.ok(!text.includes('comment:901** ('), 'only the samples asked for');
  assert.match(text, /Read-only: no issue or comment was edited/);
  assert.doesNotMatch(text, /would grow past/);

  const big = fixture();
  big.comments.push({ id: 905, issue: 4, body: `${'x'.repeat(MAX_TEXT - 10)} #1` });
  const pb = refsPlan(big);
  assert.equal(pb.counts.tooLong, 1);
  assert.match(planText(pb, { at: '2026-10-25T08:00:00Z', samples: 0 }), /!! 1 texts would grow past GitHub's 65536 characters.*comment:905 \(\d+\)/);
});

function fakeGitHub(repo, texts, { failPatch = '' } = {}) {
  const calls = [];
  const keyOf = (p) => {
    const body = new RegExp(`^repos/${repo}/issues/(\\d+)$`).exec(p);
    const comment = new RegExp(`^repos/${repo}/issues/comments/(\\d+)$`).exec(p);
    return body ? `body:${body[1]}` : comment ? `comment:${comment[1]}` : null;
  };
  const gh = (args, input) => {
    calls.push(args);
    const patch = args.includes('PATCH');
    const key = keyOf(args[patch ? 3 : 1]);
    if (!key || !(key in texts)) throw new Error(`HTTP 404: ${args.join(' ')}`);
    if (patch) {
      if (key === failPatch) throw new Error('HTTP 502: Bad Gateway');
      assert.deepEqual(args.slice(4), ['--input', '-']);
      texts[key] = JSON.parse(input).body;
      return '{}';
    }
    return JSON.stringify({ body: texts[key] });
  };
  return { gh, calls, texts };
}

test('#1642 --apply: read, write, read back, journal; a resumed run writes nothing twice', () => {
  const d = fixture();
  const p = savedPlan(refsPlan(d), '2026-10-25T00:00:00Z');
  const now = {
    'body:3': d.issues[0].body,
    'body:4': `see ${Q}#2, ${Q}#3`, // a run stopped after this write, before its journal line
    'comment:901': 'first: #1 #2 #5 (edited since)',
    'comment:902': 'second: #4',
  };
  const gh = fakeGitHub(Q, now);
  const sleeps = [];
  const journal = [];
  const r = applyPlan(p, { gh: gh.gh, sleep: (ms) => sleeps.push(ms), log: () => {}, record: (e) => journal.push(e) });
  assert.deepEqual(r.written, ['body:3', 'comment:902']);
  assert.deepEqual(r.found, ['body:4']);
  assert.deepEqual(r.skipped.map((s) => s.key), ['comment:901']);
  assert.deepEqual(r.failed, []);
  assert.equal(now['body:3'], `Body: see ${Q}#1 and \`#2\``);
  assert.equal(now['comment:902'], `second: ${Q}#4`);
  assert.equal(now['comment:901'], 'first: #1 #2 #5 (edited since)', 'an edit made since the plan is never overwritten');
  assert.deepEqual(sleeps, [PACE_MS], 'paced between writes, not before the first');
  assert.equal(PACE_MS, 8000);
  assert.deepEqual(journal.map((e) => [e.key, e.result]), [['body:3', 'written'], ['body:4', 'found done'], ['comment:902', 'written']]);

  const done = journalKeys(`${journal.map((e) => JSON.stringify(e)).join('\n')}\n{"key":"comment:9`);
  assert.deepEqual([...done.keys()], ['body:3', 'body:4', 'comment:902'], 'a line cut mid-write is read past');
  assert.equal(done.get('body:3'), p.texts[0].after);
  const again = fakeGitHub(Q, now);
  const r2 = applyPlan(p, { gh: again.gh, sleep: () => {}, log: () => {}, done });
  assert.deepEqual(r2.resumed, ['body:3', 'body:4', 'comment:902']);
  assert.deepEqual(r2.written, []);
  assert.ok(!again.calls.some((a) => a.includes('PATCH')));

  now['comment:902'] = `second: ${Q}#4, and a new #6`;
  const d2 = fixture();
  d2.comments[0].body = now['comment:902'];
  const p2 = savedPlan(refsPlan(d2), '2026-10-25T01:00:00Z');
  const remade = fakeGitHub(Q, now);
  const r4 = applyPlan(p2, { gh: remade.gh, sleep: () => {}, log: () => {}, done });
  assert.ok(!r4.resumed.includes('comment:902'), 'its journal line is of another text');
  assert.ok(r4.written.includes('comment:902'));
  assert.equal(now['comment:902'], `second: ${Q}#4, and a new ${Q}#6`);

  const fresh = { 'body:3': d.issues[0].body, 'body:4': d.issues[3].body, 'comment:901': d.comments[1].body, 'comment:902': d.comments[0].body };
  const flaky = fakeGitHub(Q, fresh, { failPatch: 'body:4' });
  const r3 = applyPlan(p, { gh: flaky.gh, sleep: () => {}, log: () => {} });
  assert.deepEqual(r3.failed.map((f) => f.key), ['body:4']);
  assert.match(r3.failed[0].why, /502/);
  assert.deepEqual(r3.written, ['body:3', 'comment:901', 'comment:902']);
});

test('#1675 --apply: the pause comes before the read, never between the read and the write', () => {
  const d = fixture();
  const p = savedPlan(refsPlan(d), '2026-10-25T00:00:00Z');
  const fresh = () => ({ 'body:3': d.issues[0].body, 'body:4': d.issues[3].body, 'comment:901': d.comments[1].body, 'comment:902': d.comments[0].body });
  const run = (texts, opts = {}) => {
    const events = [];
    const gh = fakeGitHub(Q, texts, opts);
    const logged = (args, input) => {
      const patch = args.includes('PATCH');
      events.push(`${patch ? 'PATCH' : 'GET'} ${args[patch ? 3 : 1].replace(`repos/${Q}/issues/`, '')}`);
      return gh.gh(args, input);
    };
    const r = applyPlan(p, { gh: logged, sleep: () => events.push('sleep'), log: () => {} });
    return { r, events };
  };
  const all = run(fresh());
  assert.deepEqual(all.r.written, ['body:3', 'body:4', 'comment:901', 'comment:902']);
  const at = (key) => [`sleep`, `GET ${key}`, `PATCH ${key}`, `GET ${key}`];
  assert.deepEqual(all.events, [...at('3').slice(1), ...at('4'), ...at('comments/901'), ...at('comments/902')]);

  const texts = fresh();
  const events = [];
  const gh = fakeGitHub(Q, texts);
  const r = applyPlan(p, {
    gh: (args, input) => {
      events.push(args.includes('PATCH') ? 'PATCH' : 'GET');
      return gh.gh(args, input);
    },
    sleep: () => {
      events.push('sleep');
      if (texts['body:4'] === d.issues[3].body) texts['body:4'] = `${d.issues[3].body} (edited during the pause)`;
    },
    log: () => {},
  });
  assert.deepEqual(r.skipped.map((s) => s.key), ['body:4']);
  assert.equal(texts['body:4'], `${d.issues[3].body} (edited during the pause)`, 'the edit made during the pause stands');
  for (let k = 0; k < events.length; k += 1) if (events[k] === 'PATCH') assert.equal(events[k - 1], 'GET', 'a write follows its read at once');

  const flaky = run(fresh(), { failPatch: 'body:3' });
  assert.deepEqual(flaky.r.failed.map((f) => f.key), ['body:3']);
  assert.deepEqual(flaky.events.slice(0, 4), ['GET 3', 'PATCH 3', 'sleep', 'GET 4']);
});

const pagesOf = (repo, issues, comments) => {
  const asked = [];
  const pages = (p) => {
    asked.push(p);
    if (p === `repos/${repo}/issues?state=all&per_page=100`) return { pages: [issues.map((i) => ({ ...i, labels: i.labels.map((name) => ({ name })) }))] };
    if (p === `repos/${repo}/issues/comments?per_page=100`) return { pages: [comments.map((c) => ({ id: c.id, issue_url: `https://api.github.com/repos/${repo}/issues/${c.issue}`, body: c.body }))] };
    throw new Error(`unexpected read ${p}`);
  };
  return { pages, asked };
};

test('#1642 main: the dry run reads, and --apply needs --day and resumes from its journal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-refs-1642-'));
  try {
    const d = fixture();
    const issues = d.issues.map((i) => ({ number: i.number, title: i.title, state: i.state, labels: i.labels, body: i.body, created_at: i.created }));
    const read = pagesOf(REPO, issues, d.comments);
    const plan = path.join(dir, 'refs.json');
    const map = path.join(dir, 'map.json');
    fs.writeFileSync(map, JSON.stringify({ at: '2026-10-24T10:00:00Z', counts: { moving: 3 }, refs: { total: 7, textsToEdit: 4 } }));
    const dry = quiet(() => main(['--plan', map, '--save', plan, '--samples', '1'], { pages: read.pages }));
    assert.equal(dry.result, 0, dry.out);
    assert.match(dry.out, new RegExp(`qualified \\(#1642\\): ${REPO}`));
    assert.match(dry.out, /today 0 references, 0 texts, 0 moving issues/);
    assert.ok(dry.out.includes(`${REPO}#1`), 'the qualifier is the repository the config names');
    assert.deepEqual(read.asked, [`repos/${REPO}/issues?state=all&per_page=100`, `repos/${REPO}/issues/comments?per_page=100`]);
    const saved = JSON.parse(fs.readFileSync(plan, 'utf8'));
    assert.equal(saved.repo, REPO);
    assert.equal(saved.texts.length, 4);

    const texts = { 'body:3': d.issues[0].body, 'body:4': d.issues[3].body, 'comment:901': d.comments[1].body, 'comment:902': d.comments[0].body };
    const gh = fakeGitHub(REPO, texts);
    const io = { gh: gh.gh, sleep: () => {}, today: '2026-11-02' };
    for (const argv of [['--apply', plan], ['--apply', plan, '--day', '2026-10-25']]) {
      const refused = quiet(() => main(argv, io));
      assert.equal(refused.result, 2, argv.join(' '));
      assert.match(refused.out, /move day/);
    }
    assert.equal(gh.calls.length, 0, 'a refused --apply reads and writes nothing');
    const other = path.join(dir, 'other.json');
    fs.writeFileSync(other, JSON.stringify({ ...saved, repo: 'someone/else' }));
    assert.equal(quiet(() => main(['--apply', other, '--day', '2026-11-02'], io)).result, 2);

    const first = quiet(() => main(['--apply', plan, '--day', '2026-11-02'], io));
    assert.equal(first.result, 0, first.out);
    assert.match(first.out, /of 4 texts, 4 written and read back; 0 found done; 0 done in an earlier run/);
    assert.equal(texts['comment:901'], `first: ${REPO}#1 ${REPO}#2 ${REPO}#5`);
    assert.equal(fs.readFileSync(`${plan}.journal`, 'utf8').trim().split('\n').length, 4);
    const second = quiet(() => main(['--apply', plan, '--day', '2026-11-02'], io));
    assert.match(second.out, /0 written and read back; 0 found done; 4 done in an earlier run/);
    assert.equal(gh.calls.filter((a) => a.includes('PATCH')).length, 4, 'nothing written twice');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1642 the arguments, and the one write', () => {
  assert.deepEqual(parseArgs([]), { plan: '', save: '', samples: 5, apply: '', day: '', journal: '' });
  assert.deepEqual(parseArgs(['--apply', 'p.json', '--day', '2026-11-02', '--journal', 'j']), { plan: '', save: '', samples: 5, apply: 'p.json', day: '2026-11-02', journal: 'j' });
  for (const argv of [['--apply', 'p.json', '--save', 's.json'], ['--day', '2026-11-02'], ['--journal', 'j'], ['--apply', 'p', '--day', 'tomorrow'], ['--samples', 'x'], ['--transfer'], ['--save']]) assert.throws(() => parseArgs(argv), undefined, argv.join(' '));

  const code = fs
    .readFileSync(path.join(systemRoot(), 'move/refs.mjs'), 'utf8')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*)/.test(l))
    .join('\n');
  assert.equal(code.match(/'PATCH'/g)?.length, 1);
  for (const write of [/'transfer'/, /'POST'|'PUT'|'DELETE'/, /'label'|labels\[\]/, /graphql/i, /'issue', '(create|comment|edit)'/]) assert.doesNotMatch(code, write, String(write));
});

test('#1642 the-move.md carries the tool', () => {
  const page = fs.readFileSync(path.join(ROOT, 'docs/designs/the-move.md'), 'utf8');
  assert.match(page, /## The references, qualified \(#1642\)/);
  assert.match(page, /rational-trains\/move\/refs\.mjs/);
  assert.match(page, /--day/);
  assert.doesNotMatch(page, /The rewrite needs a tool of its own/);
});
