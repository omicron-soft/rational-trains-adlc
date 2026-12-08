// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DONE_INPUT, doneIdsOf, doneValues, ID, newId, NO_SECTION, takenIds } from '../../train/done-ids.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const car = (/** @type {string[]} */ ...done) => ['## What', '', 'A car.', '', '### Done when', '', ...done, '', '## Notes', '', '- [ ] [1495-ffffff] not a Done-when item'].join('\n');

// protects: the three item shapes under either heading, the section's end, and an ID in a comment unread
test('#1509 doneIdsOf reads each item of the Done-when list, under a heading or a bold line', () => {
  const body = car('- [ ] [1495-a3f9c2] A closed close-out holds the train.', '- [x] [1495-0b1c2d] The queue refuses it', '  when the note is missing.', '- [1495-c0ffee] The docs say it · no test: a docs line no test reads', '<!-- - [ ] [1495-dddddd] a draft item -->');
  assert.deepEqual(doneIdsOf(body, 1495), {
    ids: [
      { id: '1495-a3f9c2', kind: 'test', reason: null },
      { id: '1495-0b1c2d', kind: 'test', reason: null },
      { id: '1495-c0ffee', kind: 'no test', reason: 'a docs line no test reads' },
    ],
    problems: [],
    section: true,
  });
  const bold = ['**Done when:**', '', '* [ ] [1495-a3f9c2] one', '```', '- [ ] [1495-eeeeee] an example', '```', '', '**Touches:**', '- [ ] [1495-bbbbbb] not the list'].join('\n');
  assert.deepEqual(doneIdsOf(bold, 1495).ids.map((x) => x.id), ['1495-a3f9c2']);
  assert.deepEqual(doneIdsOf('## What\n\n<!-- ## Done when\n- [ ] [1495-a3f9c2] x -->', 1495), { ids: [], problems: [NO_SECTION], section: false });
  const nested = ['````md', '### Done when', '```', '- [ ] [1495-c0ffee] an example', '```', '````', '', '### Done when', '', '- [ ] [1495-a3f9c2] the real one', '- [ ] no ID'].join('\n');
  assert.deepEqual(doneValues(nested, 1495), { done_ids: 'refused: an item with no ID: "no ID"', 'done:1495-a3f9c2': 'test' }, 'a shorter fence inside a longer one is its text');
  assert.deepEqual(doneIdsOf(car('- [ ] [1495-a3f9c2] A package with no test:ci script is rejected by the gate.'), 1495).ids, [{ id: '1495-a3f9c2', kind: 'test', reason: null }], 'only the "· no test:" mark exempts an item');
});

// protects: a nested checklist item passing the lint and the queue as its parent's text, with no ID of its own
test('#1671 a nested checklist item is its own item and needs its own ID; a nested plain bullet stays its text', () => {
  const body = car('- [ ] [1495-a3f9c2] The parent.', '  - [ ] A nested item with no ID.', '  - [x] [1495-b4e0d3] A nested item with one.', '  - a plain detail of it');
  assert.deepEqual(doneIdsOf(body, 1495), {
    ids: [
      { id: '1495-a3f9c2', kind: 'test', reason: null },
      { id: '1495-b4e0d3', kind: 'test', reason: null },
    ],
    problems: ['an item with no ID: "A nested item with no ID."'],
    section: true,
  });
  assert.equal(doneValues(body, 1495).done_ids, 'refused: an item with no ID: "A nested item with no ID."');
  const back = car('- [ ] [1495-a3f9c2] The docs.', '  - [ ] [1495-b4e0d3] The check', '    over two lines.', '', '  · no test: the parent changes docs alone', '- [ ] [1495-c0ffee] Next.', '  - plain detail', '  - [ ] [1495-d1e2f3] after it', '  - another plain detail · no test: the parent of this one');
  assert.deepEqual(doneIdsOf(back, 1495).ids, [
    { id: '1495-a3f9c2', kind: 'no test', reason: 'the parent changes docs alone' },
    { id: '1495-b4e0d3', kind: 'test', reason: null },
    { id: '1495-c0ffee', kind: 'no test', reason: 'the parent of this one' },
    { id: '1495-d1e2f3', kind: 'test', reason: null },
  ], "text dedented under a nested item is its parent's");
});

// protects: [1838-a3d024] a numbered Done-when item folded into the bullet above it, its ID never declared
test('#1838 a list mixing bullets and numbered lines yields one item per line, a numbered checklist and nested one too', () => {
  const body = car('- [ ] [1495-a3f9c2] A bullet.', '1. [1495-b4e0d3] A numbered line.', '2) [x] [1495-c0ffee] A numbered checklist item', '   over two lines.', '   1. [ ] [1495-d1e2f3] A nested numbered checklist item.', '   2. a nested numbered detail', '10. [1495-e4f5a6] The tenth · no test: the docs say it alone');
  assert.deepEqual(doneIdsOf(body, 1495), {
    ids: [
      { id: '1495-a3f9c2', kind: 'test', reason: null },
      { id: '1495-b4e0d3', kind: 'test', reason: null },
      { id: '1495-c0ffee', kind: 'test', reason: null },
      { id: '1495-d1e2f3', kind: 'test', reason: null },
      { id: '1495-e4f5a6', kind: 'no test', reason: 'the docs say it alone' },
    ],
    problems: [],
    section: true,
  });
  assert.deepEqual(doneIdsOf(car('- [ ] [1495-a3f9c2] one', '2. no ID'), 1495).problems, ['an item with no ID: "no ID"']);
});

// protects: every problem fix 1 names, each said once with the item it is about
test('#1509 doneIdsOf names each problem of the list', () => {
  const said = (/** @type {string[]} */ ...done) => doneIdsOf(car(...done), 1495).problems;
  assert.deepEqual(said('- [ ] An item with nothing'), ['an item with no ID: "An item with nothing"']);
  assert.deepEqual(said('- [ ] [1495-123456] digits only', '- [ ] [1495-A3F9C2] upper case', '- [ ] [abc] no car'), [
    "[1495-123456] is no ID: the car's number, a hyphen, then 6 lowercase hex characters, a letter among them",
    "[1495-A3F9C2] is no ID: the car's number, a hyphen, then 6 lowercase hex characters, a letter among them",
    "[abc] is no ID: the car's number, a hyphen, then 6 lowercase hex characters, a letter among them",
  ]);
  assert.deepEqual(said('- [ ] [1494-a3f9c2] another car'), ["[1494-a3f9c2] is #1494's ID, not #1495's"]);
  assert.deepEqual(said('- [ ] [1495-a3f9c2] one', '- [ ] [1495-a3f9c2] two'), ['[1495-a3f9c2] is on two items']);
  assert.deepEqual(said('- [ ] [1495-a3f9c2] [1495-b4e0d3] both'), ['two IDs on one item: [1495-a3f9c2], [1495-b4e0d3]']);
  assert.deepEqual(said('- [ ] [1495-a3f9c2] docs · no test:', '- [ ] [1495-b4e0d3] docs · no test: a note.'), ['[1495-a3f9c2] says "no test:" with no reason', '[1495-b4e0d3] says "no test:" with "a note", under 3 words']);
  assert.deepEqual(doneIdsOf('## What\n\nNo list.', 1495).problems, [NO_SECTION]);
  assert.deepEqual(said('- [ ] [link](https://example.com) first').map((p) => p.slice(0, 18)), ['an item with no ID']);
});

// protects: the values ingest writes, which the lint and #1510 read back
test("#1509 doneValues: the count, none, no section or the first refusal, each ID's kind, and the revision", () => {
  const at = '2026-11-23T10:00:00Z';
  assert.deepEqual(doneValues(car('- [ ] [1495-a3f9c2] one', '- [ ] [1495-b4e0d3] two · no test: the queue holds it'), 1495, at), { done_ids: '2', 'done:1495-a3f9c2': 'test', 'done:1495-b4e0d3': 'no test: the queue holds it', done_revision: at });
  assert.deepEqual(doneValues(car('- [ ] one', '- [ ] two'), 1495), { done_ids: 'none' });
  assert.deepEqual(doneValues(car(), 1495), { done_ids: 'none' });
  assert.deepEqual(doneValues('## What', 1495, at), { done_ids: 'no section', done_revision: at });
  assert.deepEqual(doneValues(car('- [ ] [1495-a3f9c2] one', '- [ ] two'), 1495), { done_ids: 'refused: an item with no ID: "two"', 'done:1495-a3f9c2': 'test' });
  for (const input of ['car:1495:done_ids', 'car:1495:done_revision', 'car:1495:done:1495-a3f9c2']) assert.match(input, DONE_INPUT);
  assert.doesNotMatch('car:1495:developer_effort', DONE_INPUT);
});

// protects: a fresh ID is well formed, random, and never one the journal held
test('#1509 --new prints a well-formed ID for the car, a different one each call, and never a taken one', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'done-ids-1509-'));
  const run = () => spawnSync(process.execPath, [path.join(systemRoot(), 'train/done-ids.mjs'), '--new', '1495'], { encoding: 'utf8', env: { ...process.env, HOME: home, RT_GCP_PROJECT: 'none' } });
  const [a, b] = [run(), run()];
  for (const r of [a, b]) {
    assert.equal(r.status, 0, r.stderr);
    const m = ID.exec(r.stdout.trim());
    assert.ok(m && m[1] === '1495' && /[a-f]/.test(m[2]), r.stdout);
  }
  assert.notEqual(a.stdout, b.stdout);
  assert.equal(spawnSync(process.execPath, [path.join(systemRoot(), 'train/done-ids.mjs'), '--new', 'x'], { encoding: 'utf8' }).status, 2);

  const draws = ['123456', 'a3f9c2', 'b4e0d3'];
  assert.equal(newId(1495, { taken: new Set(['1495-a3f9c2']), random: () => String(draws.shift()) }), '1495-b4e0d3');
  /** @type {any[]} */
  const asked = [];
  const taken = await takenIds(1495, { token: () => 't', queryImpl: async (sql, o) => (asked.push([sql, o]), [{ input: 'car:1495:done:1495-a3f9c2' }]) });
  assert.deepEqual([...taken], ['1495-a3f9c2']);
  assert.match(asked[0][0], /LIKE 'car:1495:done:%'/);
  assert.deepEqual(asked[0][1], { token: 't', from: 'write' });
});
