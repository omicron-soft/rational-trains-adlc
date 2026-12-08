import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { againstDirection, archiveDone, listOf, reconcile } from '../../train/todo-list.mjs';

// protects: a done parent whose text an archived one has dropping the sub-items the archive lacks
test('[1830-72ed99] a done parent with an archived one\'s text keeps the sub-items the archive lacks; the same block again adds nothing', () => {
  const archive = '# To-do list: the archive\n\n## Candidates for cars\n\n- [x] Ship the gate **Done:** #1\n  - [x] read the leases\n';
  const body = ['## Candidates for cars', '- [x] Ship the gate **Done:** #1', '  - [x] write the rows', '- [ ] stays', ''].join('\n');
  const r = archiveDone(body, archive);
  assert.deepEqual([r.moved, r.body], [1, '## Candidates for cars\n- [ ] stays\n']);
  assert.match(r.archive, /- \[x\] read the leases\n[\s\S]*- \[x\] Ship the gate \*\*Done:\*\* #1\n {2}- \[x\] write the rows\n$/);
  assert.equal(archiveDone(['## Candidates for cars', '- [x] Ship the gate **Done:** #1', '  - [x] read the leases', ''].join('\n'), archive).archive, archive);
});

// protects: an item that only cites a car's number reconciled as that car's, and then ticked and archived with it
test('[1830-f2944d] an item that only cites a car\'s #N is not that car\'s; one about it still is', () => {
  const cited = listOf('## Candidates for cars\n- [ ] After #1295, add a retry to the queue\n- [ ] Blocked by #1295: the reaper\'s dry run');
  assert.equal(reconcile(cited, '#1295 The gate reads the leases').verdict, 'new');
  const about = listOf('## Candidates for cars\n- [ ] After #1290, the gate reads the leases #1295');
  assert.deepEqual(((r) => [r.verdict, r.section])(reconcile(about, '#1295 Leases on the machine')), ['overlap', 'Candidates for cars']);
  const done = listOf('## Candidates for cars\n- [x] #1295 The gate reads leases **Done:** #1400');
  assert.equal(reconcile(done, 'After #1295, add a retry to the queue').verdict, 'new', 'a candidate that only cites a done item is not solved by it (#1896 C1)');
});

const DOCS = [{ name: 'principles', path: 'docs/principles.md', says: 'the principles', state: 'read', text: '# Principles\n\n- Never store customer passwords in plaintext.\n' }];
const verdicts = (/** @type {string} */ item) => againstDirection(/** @type {any} */ (DOCS), item).map((x) => x.verdict);

// protects: an item in line with a principle held as a conflict for its nouns before the negation, or in another clause
test('[1830-7df7ab] an item that agrees with a principle is no contradiction, its nouns before its negation or in another clause', () => {
  for (const item of ['Customer passwords are never stored in plaintext', 'Customer passwords: never in plaintext', 'For customer passwords, never use plaintext']) assert.deepEqual(verdicts(item), ['touches'], item);
  for (const item of ['Store customer passwords in plaintext without encryption', 'Store customer passwords in plaintext, never hash them', 'Do not hash customer passwords, store them in plaintext']) assert.deepEqual(verdicts(item), ['contradiction'], item);
});
