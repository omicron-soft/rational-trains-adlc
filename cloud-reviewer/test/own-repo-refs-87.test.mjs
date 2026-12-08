import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { REPO } from '../../lib/test-names.mjs';
import { ownIssueRefs, planRow, thisRepo } from '../../lib/issue-refs.mjs';
import { planOrder } from '../../quality/train-board.mjs';
import { dependsOn } from '../../train/signal.mjs';
import { plannedTouches, rowsWithoutTouches, touchCells } from '../../train/release-queue.mjs';
import { defaultsOf, generateColumn, tableCars } from '../../train/settings.mjs';
import { planOf } from '../../train/dispatch.mjs';
import { EXIT, sidesReport } from '../../train/touches.mjs';
import { lintMakeUp } from '../../train/plan-lint.mjs';

const OTHER = 'example-owner/another-repo';
const LOUD = REPO.toUpperCase();

const PLAN = [
  '| # | car | depends on | touches | developer effort | status |',
  '|---|---|---|---|---|---|',
  `| 1 | ${REPO}#2220: the first | — | \`train/signal.mjs\` | high (issue) | ⏳ |`,
  `| 2 | ${LOUD}#2221: the second | ${REPO}#2220, ${OTHER}#7 | \`train/settings.mjs\` | high (issue) | ⏳ |`,
  `| 3 | #2222: the third | ${LOUD}#2221; #2220 | \`quality/project-fields.mjs\` | high (issue) | ⏳ |`,
  `| 4 | ${OTHER}#2223: another repository's | — | \`docs/README.md\` | high (issue) | ⏳ |`,
].join('\n');

test("a reference written in full is this repository's issue only when it names this repository, in any case", () => {
  assert.equal(thisRepo(), REPO.toLowerCase());
  assert.deepEqual(ownIssueRefs(`#1, ${REPO}#2, ${LOUD}#3, ${OTHER}#4, x/${REPO}#5, PR#6, (#7)`), [1, 2, 3, 7]);
  assert.deepEqual(ownIssueRefs(`#1 ${REPO}#2`, null), [1], 'no configured repository: only the bare form is ours');
  assert.deepEqual(planRow(`| 2 | ${REPO}#9: x |`), { place: 2, car: 9 });
  assert.equal(planRow(`| 2 | ${OTHER}#9: x |`), null);
  assert.equal(planRow('| 2 | x#9 |'), null);
});

test("every plan reader takes this repository's full reference as #N and leaves another repository's out", () => {
  assert.deepEqual(planOrder(PLAN), [2220, 2221, 2222]);
  assert.deepEqual([...dependsOn(PLAN)], [[2220, []], [2221, [2220]], [2222, [2221, 2220]]]);
  assert.deepEqual(plannedTouches(PLAN), { 2220: ['train/signal.mjs'], 2221: ['train/settings.mjs'], 2222: ['quality/project-fields.mjs'] });
  assert.deepEqual(Object.keys(touchCells(PLAN)).map(Number), [2220, 2221, 2222]);
  assert.deepEqual(rowsWithoutTouches(PLAN.replace(/ \| `train\/signal\.mjs` \| high \(issue\) \| ⏳ \|/, ' |')), [2220]);
  assert.deepEqual(tableCars(PLAN), [2220, 2221, 2222]);
  const bodies = new Map([[2220, '**Developer effort:** max'], [2221, ''], [2222, '']]);
  const g = generateColumn(PLAN, bodies, { defaults: defaultsOf({ developerEffort: 'high', subagentModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' }) });
  assert.equal(g.body.split('\n')[2], `| 1 | ${REPO}#2220: the first | — | \`train/signal.mjs\` | max (issue) | ⏳ |`, 'the row keeps its reference as written');
  assert.equal(g.body.split('\n')[5], PLAN.split('\n')[5]);
  const plan = planOf(PLAN, 107);
  assert.deepEqual([plan.order, plan.depends], [[2220, 2221, 2222], { 2220: [], 2221: [2220], 2222: [2221, 2220] }]);
});

test('the make-up lint and the side check read a plan GitHub rewrote on a transfer', () => {
  const sides = sidesReport({ plan: PLAN, files: ['train/signal.mjs', 'train/settings.mjs', 'quality/project-fields.mjs'] });
  assert.notEqual(sides.code, EXIT.unreadable, sides.lines.join('\n'));
  const numbers = [2220, 2221, 2222];
  const car = { title: 'a tool', open: true, effort: 'high', size: { lines: 50 }, refused: [], labels: ['P2', 'rational-trains'], milestone: 'Phase 5', onBoard: true, status: 'Todo' };
  const head = { state: 'draft', stateWord: 'draft', kind: 'standard', kindWord: 'standard', version: '0.7.6', kindRefusal: null, shortName: 'Root', manual: 'none' };
  const r = lintMakeUp({ train: 107, head, whatsNew: { found: true, text: 'x' }, lanes: 3, milestone: 'Phase 5', plan: planOf(PLAN, 107), subIssues: numbers.map((number) => ({ number, open: true })), cars: Object.fromEntries(numbers.map((n) => [n, car])), outside: {}, vehicles: [], prs: [], check: { head: 'abc', stale: [], unplaced: [], version: { main: '0.7.5' } }, files: [] });
  assert.deepEqual(r.sections.find((s) => s.name === 'The table').items, [{ level: 'ok', text: '3 cars in the table, each a sub-issue' }]);
  assert.deepEqual(r.sections.find((s) => s.name === 'The cars').items.filter((i) => /depends on/.test(i.text)), []);
});
