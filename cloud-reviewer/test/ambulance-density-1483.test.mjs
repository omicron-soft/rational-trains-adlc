import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { codeLines, density, densityLine, densityOf, linesPerItem } from '../../train/ambulance-density.mjs';
import { renderList } from '../../train/ambulance.mjs';
import { SIZE_CLASSES, sizeClass } from '../../quality/pr-size.mjs';
import { productRoot } from '../../lib/system-root.mjs';

const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(productRoot(), rel), 'utf8');

// protects: over means more items than lines over the threshold; at the threshold the audits still run
test('#1483 density: under, at and over the threshold, and no items', () => {
  assert.deepEqual(density({ items: 36, lines: 18_200, per: 500 }), { items: 36, lines: 18_200, per: 500, over: false });
  assert.equal(density({ items: 40, lines: 20_000, per: 500 }).over, false, 'at');
  assert.equal(density({ items: 41, lines: 18_200, per: 500 }).over, true);
  assert.equal(density({ items: 0, lines: 0, per: 500 }).over, false);
  assert.equal(
    densityLine(density({ items: 41, lines: 18_200, per: 500 })),
    "**Backlog density:** 41 items over 18,200 code lines, 1 per 444 (the audits' threshold: 1 per 500, RT_AMBULANCE_LINES_PER_ITEM): over, so the audits that find new work do not run",
  );
  assert.equal(densityLine(density({ items: 0, lines: 900, per: 500 })), "**Backlog density:** 0 items over 900 code lines (the audits' threshold: 1 per 500, RT_AMBULANCE_LINES_PER_ITEM): at or under, so the audits run");
  assert.match(densityLine(density({ items: 1, lines: 900, per: 500 })), /1 item over 900 code lines, 1 per 900 .*: at or under/);
});

// protects: the threshold is the setting, 500 by default
test('#1483 linesPerItem reads RT_AMBULANCE_LINES_PER_ITEM', () => {
  assert.equal(linesPerItem(() => '250'), 250);
  assert.equal(linesPerItem(() => null), 500);
  assert.equal(linesPerItem(), 500, "settings.defaults.conf's value");
});

// protects: only the files git keeps that sizeClass calls code count, by their non-blank lines; ignored files and binaries none
test('#1483 codeLines counts code lines as a car size classes them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'density-'));
  try {
    const files = { 'src/a.mjs': 'one\n\n  \ntwo\nthree\n', 'docs/page.md': 'a\nb\n', 'test/a.test.mjs': 'x\ny\n', 'src/logo.png': 'a\0b\nc\n', '.gitignore': 'ignored.mjs\n', 'ignored.mjs': 'z\n' };
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
    }
    execFileSync('git', ['init', '-q', dir]);
    assert.equal(sizeClass('docs/page.md', SIZE_CLASSES), 'docs');
    assert.equal(sizeClass('test/a.test.mjs', SIZE_CLASSES), 'tests');
    assert.equal(sizeClass('.gitignore', SIZE_CLASSES), 'code');
    assert.equal(codeLines(dir, SIZE_CLASSES), 4, 'src/a.mjs and .gitignore');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the decision list prints the density under its counts line, from every section's items
test('#1483 the rendered list carries the Backlog density line', () => {
  const item = (key) => ({ key, kind: 'known', number: 7, link: '#7', created: '2026-11-01T00:00:00Z', summary: key });
  const sections = [{ id: 'B', kind: 'blocker', heading: 'blockers', items: [] }, { id: 'K7', kind: 'known', heading: 'known', items: [item('K7-a'), item('K7-b'), item('K7-c')] }];
  const d = densityOf(sections, { lines: 1000, per: 500 });
  assert.deepEqual(d, { items: 3, lines: 1000, per: 500, over: true });
  const [list] = renderList({ train: 9, sections, density: d, now: new Date('2026-11-21T00:00:00Z') });
  const lines = list.split('\n');
  const at = lines.findIndex((l) => l.startsWith('**Backlog density:**'));
  assert.match(lines[at - 1], /^\*\*3 items\*\*/, 'right under the counts');
  assert.match(lines[at], /3 items over 1,000 code lines, 1 per 333 .*: over/);
  assert.doesNotMatch(renderList({ train: 9, sections, now: new Date('2026-11-21T00:00:00Z') })[0], /Backlog density/);
});

// protects: both templates and the design page carry the brake, and the templates stay identical
test('#1483 the templates and the page carry the rule', () => {
  const template = read('.github/ISSUE_TEMPLATE/ambulance-train.md');
  assert.equal(read('train/setup/templates/ambulance-train.md'), template);
  for (const text of [template, read('docs/designs/ambulance-train.md')]) {
    assert.match(text, /The audits that find\s+new work run only while the backlog is at or under its density/i);
    assert.match(text, /`not run: backlog over 1 per <N> lines`/);
  }
  assert.match(template, /RT_AMBULANCE_LINES_PER_ITEM/);
});
