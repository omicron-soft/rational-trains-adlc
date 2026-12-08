import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { allViews } from '../../train/ops/core/model.mjs';

const ROOT = systemRoot();
const page = fs.readFileSync(path.join(ROOT, 'train/ops/index.html'), 'utf8');
const RAW = JSON.parse(fs.readFileSync(path.join(ROOT, 'ci/test/fixtures/ops/raw.json'), 'utf8'));

function rendered(usage) {
  const esc = page.match(/^const esc = .*$/m)?.[0];
  const ago = page.slice(page.indexOf('const ago = '), page.indexOf('const hm = '));
  const body = page.slice(page.indexOf('const until = '), page.indexOf('function renderHeader()'));
  assert.ok(esc && body.includes('function renderUsage()'), 'the page still has its esc and renderUsage');
  const box = { title: '' };
  let html = '';
  const renderUsage = new Function('V', '$', 'morph', 'hm', `${esc}\n${ago}\n${body}\nreturn renderUsage;`)({ usage }, (sel) => (sel === '#usageBox' ? box : {}), (_el, h) => (html = h), (iso) => iso ?? '—');
  renderUsage();
  return html;
}

const withWeek = (left, minutesOld = 0) => {
  const raw = structuredClone(RAW);
  const windows = raw.calls.status.data.status.machine.windows;
  windows.seven_day.left = left;
  windows.read_at = new Date(Date.now() - minutesOld * 60_000).toISOString();
  return allViews(raw).usage;
};

// protects: [1848-ab97d4] each window says its figure is what is left, and its bar shows what is used, never the other way round
test('[1848-ab97d4] the usage gauge reads `<N>% left` for each window, and its bar fills with what is used', () => {
  const html = rendered(withWeek(98));
  const [before, five, week, ...more] = html.split('<span class="gauge');
  assert.deepEqual([before, more], ['', []], html);
  assert.ok(five.endsWith('<span class="g"><i style="width:30%"></i><b style="left:85%"></b></span> 70% left</span>'), five);
  assert.ok(week.endsWith('week <span class="g"><i style="width:2%"></i><b style="left:90%"></b></span> 98% left</span>'), week);
  assert.match(week, /title="week window of default: 98% left, 2% used; the bar is what is used, its mark the reserve of 10% left/);
  assert.doesNotMatch(html, /\d%<\/span>/, 'no figure stands bare');

  const spent = rendered(withWeek(-4));
  assert.ok(spent.includes('<i style="width:100%"></i><b style="left:90%"></b></span> -4% left</span>'), 'an overdrawn window: a full bar, never past it');
  assert.ok(rendered(withWeek(100)).includes('<i style="width:0%"></i>'), 'a fresh week is an empty bar');
});

// protects: [2101-da3a81] a reading no tick refreshed looking as fresh as one read a minute ago
test('[2101-da3a81] beside the gauges, "read N min ago" once the reading is older than 25 minutes, and nothing under it', () => {
  const aged = rendered(withWeek(98, 50));
  assert.match(aged, /<\/span> <span class="faint" title="older than the dispatcher's tick: no tick or gate has read it since [^"]+; is the dispatcher's schedule running\?">read 50 min ago<\/span>$/);
  assert.doesNotMatch(rendered(withWeek(98, 24)), /read \d+ min ago|older than the dispatcher's tick/);
});
