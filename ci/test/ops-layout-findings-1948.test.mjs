import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { allViews } from '../../train/ops/core/model.mjs';
import { DETAILS, FINDINGS_TRAIN, FIXTURE, withFindings } from '../ops-layout.mjs';

// protects: [1948-7b1505] the nested layout case opens the findings train by identity, independent of table order
test('[1948-7b1505] Telemetry opens the findings train by its row key whatever the table order', () => {
  const views = allViews(withFindings(JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))));
  const first = views.quality.trains[0];
  assert.notEqual(first.n, FINDINGS_TRAIN, 'the running train sorts ahead of the findings train');
  assert.equal(views.quality_detail[first.n].findings, null, 'opening the first train exposes no findings table');
  assert.ok(views.quality.trains.some((r) => r.n === FINDINGS_TRAIN && !r.earlier), 'the findings train has a visible row');
  assert.ok(views.quality_detail[FINDINGS_TRAIN].findings.rows.length > 3, 'its nested table has enough rows for the layout measurement');

  const selector = DETAILS.telemetry.row;
  assert.match(selector, new RegExp(`tr\\.qrow\\[(?:data-q=["']?${FINDINGS_TRAIN}["']?|data-key=["']q:${FINDINGS_TRAIN}["'])\\]`),
    'the clicked row must name the findings train through its data-q or data-key, so sorting cannot select another train');
});
