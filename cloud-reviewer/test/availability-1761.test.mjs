import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { AVAILABILITY_COLUMNS, AVAILABILITY_WANT, availabilitySql } from '../../quality/check-views/availability.mjs';
import { SCORECARD_FIGURES } from '../../quality/check-views/scorecard.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const views = path.join(systemRoot(), 'quality/views');
const sql = Object.fromEntries(fs.readdirSync(views).filter((f) => f.endsWith('.sql')).map((f) => [f.replace(/\.sql$/, ''), fs.readFileSync(path.join(views, f), 'utf8')]));
const flat = (text) => text.replace(/\s+/g, ' ').trim();

test('#1761 the page and the view define an outage in the same words', () => {
  const page = fs.readFileSync(path.join(root, 'docs/designs/quality-metrics.md'), 'utf8');
  const section = page.slice(page.indexOf('### Time to restore'));
  const quote = section.match(/^> (An outage STARTS[^\n]+)$/m)?.[1];
  assert.ok(quote, 'the page quotes the rule');
  const comments = flat(sql.v_incidents.match(/^-- .*$/gm).map((line) => line.slice(3)).join(' '));
  assert.ok(comments.includes(flat(quote)), 'v_incidents.sql states the rule as the page quotes it');
  assert.match(sql.v_incidents, /WHERE s\.failed_runs >= 2\n/);
});

test('#1761 the availability fixture reads no journal table', () => {
  for (const view of Object.keys(AVAILABILITY_COLUMNS)) {
    const text = availabilitySql(sql, view);
    assert.ok(!text.includes('{{project}}.{{dataset}}'), `${view} reads the dataset`);
    assert.equal(AVAILABILITY_WANT[view][0].length, AVAILABILITY_COLUMNS[view][0].split(' ').length, `${view}: a want row per column`);
  }
});

test('#1761 the scorecard counts the outages that started in its 7 days, unmarked', () => {
  const code = sql.v_train_scorecard.replace(/^\s*--.*$/gm, '');
  assert.match(code, /WHEN 'outage' THEN w\.ts >= t\.released_at AND w\.ts < TIMESTAMP_ADD\(t\.released_at, INTERVAL 7 DAY\)/);
  assert.match(code, /SELECT repo, 'outage', [^\n]*\n\s+FROM `\{\{project\}\}\.\{\{dataset\}\}\.v_incidents`/);
  assert.match(code, /WHEN 'probe' THEN w\.ts >= TIMESTAMP_SUB\(t\.released_at, INTERVAL 15 MINUTE\) AND w\.ts < TIMESTAMP_ADD\(t\.released_at, INTERVAL 7 DAY\)/);
  assert.match(code, /FROM \(SELECT DISTINCT repo, recorded_at FROM `\{\{project\}\}\.\{\{dataset\}\}\.probe_runs_latest`\)/);
  assert.ok(code.includes("MIN(IF(kind = 'probe', ts, NULL)) AS probe_first_at"));
  assert.ok(code.includes('w.probe_runs > 0 AND w.probe_first_at <= w.train.released_at AS watched'));
  assert.ok(code.includes('IF(t.counted, ROUND(t.mttr_min, 1), NULL) AS prod_mttr_min'));
  assert.ok(code.includes('CURRENT_TIMESTAMP() < TIMESTAMP_ADD(w.train.released_at, INTERVAL 7 DAY) AS open'));
  assert.ok(code.includes("WHEN t.open THEN 'window open'"));
  assert.doesNotMatch(code, /prod_(outages|mttr_min)_worse/);
  assert.ok(!SCORECARD_FIGURES.some(([name]) => name.startsWith('prod_outages') || name.startsWith('prod_mttr')));
});
