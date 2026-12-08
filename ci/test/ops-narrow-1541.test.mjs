import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { telemetryView } from '../../train/ops/core/telemetry.mjs';
import { BUGS, DAYS, FINDINGS_TRAIN, FIXTURE, headFaults, labelFaults, reviewsFaults, SMALL, wideFaults, withDays, withFindings } from '../ops-layout.mjs';

const page = fs.readFileSync(path.join(systemRoot(), 'train/ops/index.html'), 'utf8');
const label = (l, r, shown = true, cut = false) => ({ l, r, shown, cut });
const row = (...labels) => ({ at: '#qTools', card: { l: 0, r: 300 }, labels });

// protects: a phone never scrolls sideways: the page, the triage lanes' row and a table's frame inside its card
test('#1541 nothing wider than the screen: the page, the lanes, a frame past its card', () => {
  const frame = (l, r) => ({ at: '#quality', l, r, cl: 0, cr: 390 });
  assert.deepEqual(wideFaults({ page: 390, screen: 390, lanes: { sw: 350, cw: 350 }, frames: [frame(16, 374)] }, 'w'), []);
  assert.deepEqual(wideFaults({ page: 453, screen: 390, lanes: { sw: 459, cw: 350 }, frames: [frame(16, 420)] }, '#telemetry at 390 px'), [
    '#telemetry at 390 px: the page is 453 px wide on a 390 px screen',
    "#telemetry at 390 px: the triage lanes' row scrolls, 459 px in 350 px",
    '#telemetry at 390 px: a scrolling table in #quality reaches past its card',
  ]);
  assert.ok(SMALL < 412, 'the narrowest phone under the pinned top\'s');
  assert.match(page, /\.minis\{[^}]*minmax\(min\(100%,260px\),1fr\)/);
  assert.match(page, /\.minis\.wide2\{[^}]*minmax\(min\(100%,420px\),1fr\)/);
  assert.match(page, /\.laneTabs\{display:none;flex-wrap:wrap;/);
  assert.doesNotMatch(page, /\.laneTabs\{[^}]*overflow-x/);
});

// protects: a day chart's labels are whole dates, every k-th from the newest, none touching, none past its card
test('#1541 the labels under the bars: never cut, never touching, the newest shown, inside the card', () => {
  assert.deepEqual(labelFaults([row(label(2, 30), label(20, 40, false), label(40, 70)), row(label(0, 40), label(50, 90))], 'w'), []);
  assert.deepEqual(labelFaults([row(label(0, 40), label(50, 90))], 'w'), ['w: no chart has more bars than its labels fit, so the labels went unmeasured']);
  assert.deepEqual(labelFaults([row(label(-4, 30, true, true), label(30, 60), label(70, 310, false))], '#telemetry at 390 px'), [
    "#telemetry at 390 px: the newest bar's label in #qTools is hidden",
    '#telemetry at 390 px: a label under a bar in #qTools is cut',
    '#telemetry at 390 px: two labels under the bars in #qTools touch',
    '#telemetry at 390 px: a label under a bar in #qTools runs past its card',
  ]);
  const days = telemetryView(withDays(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')))).tests.rows;
  assert.deepEqual([days.length, days[0].day, days.at(-1).day], [DAYS, '2026-11-01', '2026-11-21'], 'oldest first, as the chart draws them');
});

// protects: a wide table's column names hang under the pinned top while it passes, over its columns, gone at the top
test("#1541 the head's copy: shown under the pinned top, its cells over the table's, gone at the page's top", () => {
  const under = (o = {}) => ({ on: true, same: true, top: 196, toph: 196, off: 0, ...o });
  assert.deepEqual(headFaults({ under: under(), atTop: false }, 'w'), []);
  assert.deepEqual(headFaults(null, 'w'), ["w: no table scrolls sideways, so the head's copy went unmeasured"]);
  assert.deepEqual(headFaults({ under: under({ on: false, top: null, off: 0 }), atTop: false }, 'w'), ['w: scrolled into a wide table, no copy of its head under the pinned top']);
  assert.deepEqual(headFaults({ under: under({ top: 0, off: 120 }), atTop: true }, 'w'), [
    "w: the head's copy hangs at 0 px, the pinned top ends at 196 px",
    "w: the head's copy's cells are 120 px off the table's",
    "w: at the page's top the head's copy still shows",
  ]);
  assert.match(page, /#stickHead\{position:fixed;[^}]*pointer-events:none;background:color-mix\(in srgb,var\(--panel\) 70%,transparent\)/);
  assert.doesNotMatch(page, /#stickHead\{[^}]*(blur|backdrop)/);
  assert.match(page, /box\.setAttribute\('aria-hidden', 'true'\)/);
});

// protects: a nested table's rows under the outer table's copied head, and a fitting table's head scrolled away (#1690)
test("#1690 the head's copy of the innermost frame, and of a table that fits its frame", () => {
  const under = (o = {}) => ({ on: true, same: true, top: 196, toph: 196, off: 0, ...o });
  assert.deepEqual(headFaults({ under: under(), atTop: false }, 'w', 'nested'), []);
  assert.deepEqual(headFaults(null, 'w', 'nested'), ["w: no table sits in another's frame, so the head's copy went unmeasured"]);
  assert.deepEqual(headFaults({ under: under({ same: false }), atTop: false }, 'w', 'nested'), ["w: scrolled into a table in another's frame, the copy shows another table's head"]);
  assert.deepEqual(headFaults(null, 'w', 'fits'), ["w: no table fits its frame, so the head's copy went unmeasured"]);
  assert.deepEqual(headFaults({ under: under({ on: false, same: false, top: null }), atTop: false }, 'w', 'fits'), ['w: scrolled into a table that fits its frame, no copy of its head under the pinned top']);
  assert.ok(withFindings(withDays(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')))).calls.train_quality[FINDINGS_TRAIN].findings.data.findings.length > 3, 'the opened train has a Findings table to scroll into');
  assert.match(page, /headOf = \(w\) => \[\.\.\.w\.querySelectorAll\(':scope > table\.t > tbody > tr, :scope > table\.t > thead > tr'\)\]/);
  for (const name of ["the outer frame's head copied over a nested table's", 'no head copy for a table that fits its frame']) {
    const bug = BUGS[name];
    assert.ok(typeof bug !== 'string' && page.split(bug.from).length === 2, `${name}: its put-back finds its place once`);
  }
});

// protects: the train card's reviews table stays inside a narrow card, its last head "per real" with the long words in its tooltip
test('#1541 the reviews table on a narrow card: inside it, its last head "per real"', () => {
  assert.deepEqual(reviewsFaults({ last: 'per real', r: 360, cr: 374 }, 'w'), []);
  assert.deepEqual(reviewsFaults(null, 'w'), ['w: no train card shows its reviews table, so it went unmeasured']);
  assert.deepEqual(reviewsFaults({ last: 'per real finding', r: 411, cr: 374 }, 'w'), ["w: the train card's reviews table runs 37 px past its card", 'w: the reviews table\'s last head reads "per real finding"']);
  assert.match(page, /title="what one real finding cost: this reviewer's cost over its verified real findings"><span class="rv-lg">per real finding<\/span><span class="rv-sh">per real<\/span>/);
  assert.match(page, /@container \(max-width:560px\)\{ \.ctab \.rv-lg,\.ctab \.rvm\{display:none\} \.ctab \.rv-sh\{display:inline\} \}/);
});

// protects: each new rule has its bug put back by its own CSS, which the browser check must fail
test('#1541 the put-back bugs: the 420 px grid, the scrolling lanes, the ellipsis, the head without its copy, the long head', () => {
  const css = Object.values(BUGS).filter((b) => typeof b === 'string').join('\n');
  for (const bug of ['minmax(420px, 1fr)', '.laneTabs { flex-wrap: nowrap', 'text-overflow: ellipsis !important', '#stickHead { display: none', '.ctab .rv-sh { display: none']) assert.ok(css.includes(bug), bug);
});
