import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { niceScale, niceRange, stepDigits, formatValue, barPath, renderChart, chartTable } from '../../report/charts.mjs';
import { markdown, slug, inline, html, findChromium, main, embeddedFonts } from '../../report/build.mjs';
import { FACT_PLACEHOLDERS } from '../../lib/config.mjs';

const theme = {
  name: 'Product', font: 'sans-serif', page: '#F2F2F7', paper: '#FFFFFF', light: '#E9E9EF', surface: '#FFFFFF', hairline: '#0000001a',
  text: { primary: '#111111', secondary: '#333333', muted: '#666666' }, accent: '#0040DD', grid: '#EEEEEE', axis: '#CCCCCC', muted: '#AAAAAA',
  series: ['#0040DD', '#bd6925', '#009c84'],
};

test('an axis ends on a tidy step just above the largest value', () => {
  for (const v of [0.7, 9.31, 108, 1431, 210600]) {
    const { max, step } = niceScale(v);
    assert.ok(max >= v, `${v}: the axis ends under the data (${max})`);
    const n = Math.round(max / step);
    assert.ok(n >= 3 && n <= 6, `${v}: ${n} intervals`);
    const m = step / 10 ** Math.floor(Math.log10(step));
    assert.ok([1, 2, 2.5, 5].some((x) => Math.abs(x - m) < 1e-9), `${v}: step ${step}`);
  }
  assert.deepEqual(niceScale(108), { max: 120, step: 20 });
  assert.deepEqual(niceScale(0), { max: 1, step: 0.25 });
});

test('a value is printed in the locale and form its chart asks for, and a gap as a dash', () => {
  assert.equal(formatValue(2889, { prefix: '$', digits: 0, locale: 'en-US' }), '$2,889');
  assert.equal(formatValue(88.16, { suffix: '%', digits: 1, locale: 'ru-RU' }), '88,2%');
  assert.equal(formatValue(null), '–');
  assert.equal(formatValue(0.47, { prefix: '$' }), '$0.47');
});

test('a bar is square at its baseline and rounded at its data end, and nothing when empty', () => {
  assert.equal(barPath(0, 0, 10, 0), '');
  const d = barPath(10, 20, 30, 50);
  assert.match(d, /^M10,70V24Q10,20 14,20H36Q40,20 40,24V70Z$/);
  assert.match(barPath(0, 0, 3, 50), /Q0,0 1.5,0/, 'a narrow bar rounds by half its width at most');
});

test('each chart type renders, takes its colours from the theme by role, and has a table twin', () => {
  const bar = { type: 'bar', stacked: true, categories: ['W41', 'W42'], series: [{ name: 'a', values: [1, 2] }, { name: 'b', values: [3, 4] }] };
  const svg = renderChart(bar, theme);
  assert.match(svg, /^<svg[^>]+role="img"/);
  assert.ok(svg.includes(theme.series[0]) && svg.includes(theme.series[1]), 'the first two series colours, in order');
  assert.ok(svg.includes('>a<') && svg.includes('>b<'), 'a legend for two series');
  const h = renderChart({ type: 'hbar', rows: [{ label: 'base', value: 30, color: 'muted' }, { label: 'us', value: 895 }] }, theme);
  assert.ok(h.includes(theme.muted) && h.includes(theme.series[0]));
  assert.ok(!renderChart({ type: 'bar', categories: ['x'], series: [{ name: 'one', values: [5] }] }, theme).includes('>one<'), 'no legend for one series');
  assert.match(renderChart({ type: 'line', categories: ['1', '2', '3'], series: [{ name: 'l', values: [80, 81, 82] }] }, theme), /<path d="M/);
  assert.throws(() => renderChart({ type: 'pie' }, theme), /unknown chart type/);
  assert.deepEqual(chartTable(bar, String), { head: ['', 'a', 'b'], rows: [['W41', '1', '3'], ['W42', '2', '4']] });
});

test('the report Markdown renders to HTML, charts go where their line is, and comments stay out', () => {
  const toc = [];
  const out = markdown(
    [
      '<!-- a note for the editor -->',
      '## 1. Executive summary',
      'Text with **bold**, *italic*, `a <b>` and [a link](https://example.com).',
      '- one',
      '  - nested',
      '- two',
      '',
      '| a | b |',
      '|---|---:|',
      '| x | 1 |',
      '',
      '<!-- chart:c1 -->',
      '> quoted',
    ].join('\n'),
    { chart: (id) => `<figure>${id}</figure>`, toc },
  );
  assert.ok(!out.includes('note for the editor'));
  assert.match(out, /<h2 id="1-executive-summary">1\. Executive summary<\/h2>/);
  assert.match(out, /<strong>bold<\/strong>, <em>italic<\/em>, <code>a &lt;b&gt;<\/code> and <a href="https:\/\/example.com">a link<\/a>/);
  assert.match(out, /<ul><li>one<ul><li>nested<\/li><\/ul><\/li><li>two<\/li><\/ul>/);
  assert.match(out, /<th style="text-align:right">b<\/th>/);
  assert.match(out, /<figure>c1<\/figure>/);
  assert.match(out, /<blockquote><p>quoted<\/p><\/blockquote>/);
  assert.deepEqual(toc, [{ level: 2, text: '1. Executive summary', id: '1-executive-summary' }]);
  assert.equal(slug('2. How the project has developed since day one (W37–W42)'), '2-how-the-project-has-developed-since-day-one-w37w42');
  assert.equal(slug('Преамбула: что даёт каждый доллар'), 'преамбула-что-даёт-каждый-доллар');
  assert.equal(inline('**$1,11** за дефект'), '<strong>$1,11</strong> за дефект');
});

test('the document has the cover, the contents and the body, and a missing chart is an error', () => {
  const doc = html({ md: '## A\n\ntext\n\n## B\n', charts: { cover: { title: 'Week', kpis: [{ value: '895 h', label: 'per $1,000' }] }, charts: {} }, theme });
  assert.match(doc, /<span class="wm">Product<\/span>/);
  assert.match(doc, /<div class="v">895 h<\/div>/);
  assert.match(doc, /<li><a href="#a">A<\/a><\/li><li><a href="#b">B<\/a><\/li>/);
  assert.throws(() => html({ md: '<!-- chart:nope -->', charts: { charts: {} }, theme }), /no chart "nope"/);
});

test('RT_CHROMIUM names the browser that prints the PDF', () => {
  assert.equal(findChromium({ RT_CHROMIUM: '/opt/chrome' }, '/nonexistent'), '/opt/chrome');
});

test('a report with no charts file still builds, and a bare --charts is a usage error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-report-'));
  const md = path.join(dir, 'issue.md');
  const themeFile = path.join(dir, 'theme.json');
  const fake = path.join(dir, 'chrome.sh');
  fs.writeFileSync(md, '## Findings\n\nNo charts here.\n');
  fs.writeFileSync(themeFile, JSON.stringify(theme));
  fs.writeFileSync(fake, '#!/bin/sh\nfor a in "$@"; do case "$a" in --print-to-pdf=*) printf pdf > "${a#--print-to-pdf=}";; esac; done\n', { mode: 0o755 });
  const before = process.env.RT_CHROMIUM;
  const err = console.error;
  const log = console.log;
  console.error = () => {};
  console.log = () => {};
  try {
    process.env.RT_CHROMIUM = fake;
    const out = path.join(dir, 'issue.pdf');
    assert.equal(await main(['--md', md, '--theme', themeFile, '--out', out]), 0);
    assert.equal(fs.readFileSync(out, 'utf8'), 'pdf');
    assert.match(fs.readFileSync(path.join(dir, 'issue.html'), 'utf8'), /<h2 id="findings">Findings<\/h2>/);
    assert.equal(await main(['--md', md, '--theme', themeFile, '--out', out, '--charts']), 2);
  } finally {
    console.error = err;
    console.log = log;
    if (before === undefined) delete process.env.RT_CHROMIUM;
    else process.env.RT_CHROMIUM = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('flat lines, fractional steps, negative bars and asterisks in links are handled, never silently wrong', () => {
  const flat = niceRange(100, 100);
  assert.ok(flat.max > flat.min, 'a flat line still has a range');
  const line = renderChart({ type: 'line', categories: ['Mon', 'Tue', 'Wed'], series: [{ name: 'pass', values: [100, 100, 100] }] }, theme);
  assert.ok(!line.includes('NaN'), 'no NaN coordinate in a flat line');
  assert.equal(stepDigits(2.5), 1);
  assert.equal(stepDigits(0.25), 2);
  assert.equal(stepDigits(500), 0);
  const svg = renderChart({ type: 'bar', categories: ['a', 'b'], series: [{ name: 'v', values: [7.9, 3] }] }, theme);
  assert.equal(niceScale(7.9 * 1.08).step, 2.5);
  assert.match(svg, />7\.5</);
  assert.match(svg, />2\.5</);
  assert.throws(() => renderChart({ type: 'bar', title: 'net', categories: ['a'], series: [{ name: 'v', values: [-4] }] }, theme), /-4 is negative/);
  assert.throws(() => renderChart({ type: 'hbar', rows: [{ label: 'a', value: -1 }] }, theme), /-1 is negative/);
  assert.equal(inline('[q](https://example.com/q=**foo**)'), '<a href="https://example.com/q=**foo**">q</a>');
  assert.equal(inline('**[bold link](https://x.io/a)**'), '<strong><a href="https://x.io/a">bold link</a></strong>');
});

test('a link address may hold one level of balanced parentheses', () => {
  assert.equal(inline('[x](https://en.wikipedia.org/wiki/A_(b))'), '<a href="https://en.wikipedia.org/wiki/A_(b)">x</a>');
  assert.equal(inline('see ([x](https://x.io/a)).'), 'see (<a href="https://x.io/a">x</a>).');
});

test('the fonts cache keys on the whole URL and a failed fetch caches nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-fonts-'));
  const real = globalThis.fetch;
  const base = 'https://fonts.example/css2?family=' + 'A'.repeat(120);
  let status = 200;
  globalThis.fetch = async (u) => {
    const s = String(u);
    if (s.endsWith('.woff2')) return new Response(new Uint8Array([1, 2, 3]), { status });
    return new Response(`@font-face{font-weight:${s.slice(-3)};src:url(https://fonts.example/${s.slice(-3)}.woff2)}`, { status });
  };
  try {
    const light = await embeddedFonts(base + ':wght@300', dir);
    const bold = await embeddedFonts(base + ':wght@700', dir);
    assert.notEqual(light, bold, 'two URLs with one long prefix get a file each');
    status = 404;
    await assert.rejects(embeddedFonts(base + ':wght@900', dir), /HTTP 404/);
    assert.equal(fs.readdirSync(dir).length, 2, 'nothing is cached from a failed fetch');
  } finally {
    globalThis.fetch = real;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bold and links may hold a code span', () => {
  assert.equal(inline('**10-22 (`50eb554e`)**'), '<strong>10-22 (<code>50eb554e</code>)</strong>');
  assert.equal(inline('[`report-pdf`](https://x.io/a)'), '<a href="https://x.io/a"><code>report-pdf</code></a>');
  assert.equal(inline('`**not bold** <b>`'), '<code>**not bold** &lt;b&gt;</code>');
});

test('a line chart whose series hold no value builds an empty chart, never an endless axis', () => {
  const url = new URL('../../report/charts.mjs', import.meta.url).href;
  const script = `const { renderChart } = await import(${JSON.stringify(url)});
    const theme = ${JSON.stringify(theme)};
    process.stdout.write(renderChart({ type: 'line', categories: ['Mon', 'Tue'], series: [{ name: 'n', values: [null, null] }] }, theme));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.error?.code, undefined, 'the chart did not finish: ' + (r.error?.code ?? ''));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^<svg/);
  assert.ok(!/NaN|Infinity/.test(r.stdout), 'no NaN or Infinity coordinate');
});

test('a stacked bar with an unknown part labels its total as a floor, and one with no part known as a dash', () => {
  const svg = renderChart({ type: 'bar', stacked: true, categories: ['all', 'part', 'none'], series: [{ name: 'reviews', values: [12, 12, null] }, { name: 'tests', values: [3, null, null] }] }, theme);
  const labels = [...svg.matchAll(/<text[^>]*font-size="11" text-anchor="middle" fill="#111111">([^<]*)<\/text>/g)].map((m) => m[1]);
  assert.deepEqual(labels, ['15.0', '≥ 12.0', '–']);
});

const QUERIES = fs.readFileSync(new URL('../../report/queries.sql', import.meta.url), 'utf8');
const query = (n) => {
  const part = QUERIES.split(/\n(?=-- \d+\. )/).find((p) => p.startsWith(`-- ${n}. `));
  assert.ok(part, `query ${n} exists`);
  return part
    .split('\n')
    .filter((l) => !l.startsWith('--'))
    .join('\n')
    .replace(/\{\{product_folders\}\}/g, () => FACT_PLACEHOLDERS.product_folders(() => null));
};

test('query 7 leaves out release PRs and unmerged cars', () => {
  assert.match(query(7), /WHERE NOT release_pr AND merged_at IS NOT NULL/);
});

test("query 8 classifies paths by the boundary's sides", () => {
  const arms = [...query(8).matchAll(/WHEN REGEXP_CONTAINS\(path, r'([^']+)'\) THEN (?:IF\(REGEXP_CONTAINS\(path, r'([^']+)'\), '([^']+)', '([^']+)'\)|'([^']+)')/g)];
  assert.ok(arms.length >= 4, 'the CASE arms were read');
  const area = (path) => {
    for (const [, re, testRe, ifTest, ifNot, plain] of arms) {
      if (!new RegExp(re).test(path)) continue;
      return plain ?? (new RegExp(testRe).test(path) ? ifTest : ifNot);
    }
    return 'other';
  };
  assert.equal(area('tools/qa/sweep-lib.mjs'), 'product code');
  assert.equal(area('tools/qa/test/flows.test.mjs'), 'product tests');
  assert.equal(area('ci/cloud-test.sh'), 'system code');
  assert.equal(area('ci/test/weekly-report-1221.test.mjs'), 'system tests');
  assert.equal(area('tools/cloud-reviewer/claude-pr.mjs'), 'system code', 'a system folder from before #950');
  const out = new RegExp(query(8).match(/WHERE path IS NOT NULL AND NOT REGEXP_CONTAINS\(path, r'([^']+)'\)/)[1]);
  assert.deepEqual(['rational-trains/report/charts.mjs', 'rational-trains.copy', 'apps/rational-trains/a.js'].map((p) => out.test(p)), [true, true, false], "a product's copy of the system is in no area (rt#407)");
  assert.match(query(9), /\|\^rational-trains\/\|\^rational-trains\\\.copy\$'\)/);
  assert.equal(area('apps/web/src/App.jsx'), 'product code');
  assert.equal(area('docs/README.md'), 'docs');
});

test('query 9 counts every merged car PR and says how many have no recorded diff', () => {
  const q = query(9);
  assert.match(q, /FROM cars c LEFT JOIN recorded rc USING \(pr\) LEFT JOIN lines l USING \(pr\)/);
  assert.match(q, /COUNTIF\(rc\.pr IS NULL\) prs_unrecorded/);
  assert.doesNotMatch(q, /car_diffs_latest` d JOIN/);
});

test("query 12 counts this deployment's nightly coverage builds, the FAILED ones and the longest red streak", () => {
  const q = query(12);
  assert.match(q, /FROM `\{\{project\}\}\.\{\{dataset\}\}\.test_runs_latest`\s+WHERE coverage_build AND label = 'coverage-daily' AND verdict IN \('PASSED', 'FAILED'\) AND repo = '\{\{journal_repo\}\}'/);
  assert.match(q, /COUNTIF\(NOT red\) OVER \(ORDER BY started_at ROWS UNBOUNDED PRECEDING\) island/);
  assert.match(q, /SELECT wk, SUM\(builds\) builds, SUM\(reds\) failed, MAX\(reds\) longest_red FROM streaks GROUP BY 1 ORDER BY 1;/);
});

test('query 13 counts car runs stopped by gate, and FAILED runs with no gate recorded', () => {
  const q = query(13);
  assert.match(q, /FROM `\{\{project\}\}\.\{\{dataset\}\}\.test_runs_latest` LEFT JOIN UNNEST\(failed_gates\) gate/);
  assert.match(q, /IFNULL\(gate, '\(not recorded\)'\) gate, COUNT\(DISTINCT run_id\) runs/);
  assert.match(q, /WHERE verdict = 'FAILED' AND NOT IFNULL\(coverage_build, FALSE\) AND .* AND repo = '\{\{journal_repo\}\}'/);
  const car = new RegExp(q.match(/REGEXP_CONTAINS\(IFNULL\(branch, ''\), r'([^']+)'\)/)[1]);
  assert.deepEqual(['feat/1701-failed-gates', 'fix/1543', 'train/0.5.34.3', 'main', 'feat/x-1701'].map((b) => car.test(b)), [true, true, false, false, false]);
});
