#!/usr/bin/env node
// node rational-trains/report/build.mjs --md report.md --theme theme.json --out report.pdf [--charts charts.json] [--html f]:
// the HTML and a PDF printed by headless Chromium (RT_CHROMIUM, else Playwright's, else the PATH's); exit 1 none, 2 usage.
// Directives in the Markdown: <!-- chart:<id> --> (charts.json's chart as a figure), <!-- pagebreak -->. No product in it.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { renderChart, chartTable, el, esc } from './charts.mjs';

/** A heading's anchor, as GitHub makes it: lower case, punctuation dropped, spaces to hyphens. */
export function slug(text) {
  return String(text)
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
}

// Code spans and link addresses are set aside, not split on: bold or a link may hold a code span, a URL an asterisk.
export function inline(text) {
  const codes = [];
  const hrefs = [];
  let s = esc(String(text).replace(/`([^`]+)`/g, (_, c) => '\u0001' + (codes.push(el('code', {}, esc(c))) - 1) + '\u0001'));
  s = s.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g, (_, t, u) => '<a href="\u0000' + (hrefs.push(u) - 1) + '\u0000">' + t + '</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?=[^*\w]|$)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => hrefs[Number(i)]).replace(/\u0001(\d+)\u0001/g, (_, i) => codes[Number(i)]);
}

const isTableSep = (line) => /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
const cells = (line) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

function list(lines) {
  const items = lines.map((l) => {
    const m = l.match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
    return m ? { indent: m[1].length, ordered: /\d/.test(m[2]), text: m[3] } : { indent: -1, text: l.trim() };
  });
  let i = 0;
  const walk = (indent) => {
    const ordered = items[i]?.ordered;
    let html = ordered ? '<ol>' : '<ul>';
    while (i < items.length && items[i].indent >= indent) {
      const it = items[i];
      if (it.indent > indent) {
        html = html.replace(/<\/li>$/, '') + walk(it.indent) + '</li>';
        continue;
      }
      i++;
      let text = it.text;
      while (i < items.length && items[i].indent === -1) text += ' ' + items[i++].text;
      html += el('li', {}, inline(text));
    }
    return html + (ordered ? '</ol>' : '</ul>');
  };
  return walk(items[0].indent);
}

/** The headings found are pushed onto `toc` ({ level, text, id }). */
export function markdown(src, { chart = () => '', toc = [] } = {}) {
  const lines = String(src).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const para = [];
  const flush = () => {
    if (para.length) out.push(el('p', {}, inline(para.join(' '))));
    para.length = 0;
  };
  while (i < lines.length) {
    const line = lines[i];
    const directive = line.trim().match(/^<!--\s*(chart:([\w-]+)|pagebreak)\s*-->$/);
    if (directive) {
      flush();
      out.push(directive[2] ? chart(directive[2]) : '<div class="pagebreak"></div>');
      i++;
      continue;
    }
    if (/^\s*<!--/.test(line)) {
      flush();
      while (i < lines.length && !/-->/.test(lines[i])) i++;
      i++;
      continue;
    }
    if (/^```/.test(line)) {
      flush();
      const body = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(el('pre', {}, esc(body.join('\n'))));
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      flush();
      const level = h[1].length;
      const text = h[2].trim();
      const id = slug(text);
      toc.push({ level, text, id });
      out.push(el('h' + level, { id }, inline(text)));
      i++;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      flush();
      out.push('<hr>');
      i++;
      continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      flush();
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : 'left'));
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      const td = (tag, c, j) => el(tag, { style: align[j] && align[j] !== 'left' ? 'text-align:' + align[j] : null }, inline(c));
      const table = el('table', {}, el('thead', {}, el('tr', {}, head.map((c, j) => td('th', c, j)))), el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c, j) => td('td', c, j))))));
      out.push(el('div', { class: head.length >= 8 ? 'table wide' : 'table' }, table));
      continue;
    }
    if (/^>\s?/.test(line)) {
      flush();
      const body = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ''));
      out.push(el('blockquote', {}, markdown(body.join('\n'), { chart, toc: [] })));
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      flush();
      const body = [];
      while (i < lines.length && (/^\s*([-*]|\d+\.)\s+/.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && body.length))) body.push(lines[i++]);
      out.push(list(body));
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    para.push(line.trim());
    i++;
  }
  flush();
  return out.join('\n');
}

function figure(id, spec, theme) {
  if (!spec) throw new Error(`charts.json has no chart ${JSON.stringify(id)}`);
  const svg = renderChart(spec, theme);
  let table = '';
  if (spec.showTable) {
    const t = chartTable(spec);
    table = el('table', { class: 'data' }, el('thead', {}, el('tr', {}, t.head.map((c) => el('th', {}, esc(c))))), el('tbody', {}, t.rows.map((r) => el('tr', {}, r.map((c) => el('td', {}, esc(c)))))));
  }
  const caption = el('figcaption', {}, el('span', { class: 'ct' }, inline(spec.title ?? '')), spec.subtitle ? el('span', { class: 'cs' }, inline(spec.subtitle)) : '');
  return el('figure', { class: 'chart', id: 'chart-' + id }, caption, svg, table, spec.note ? el('p', { class: 'cn' }, inline(spec.note)) : '');
}

// Embedded so the HTML prints the same offline afterwards.
export async function embeddedFonts(cssUrl, cacheDir = path.join(os.tmpdir(), 'rt-report-fonts')) {
  if (!cssUrl) return '';
  fs.mkdirSync(cacheDir, { recursive: true });
  const key = path.join(cacheDir, crypto.createHash('sha256').update(cssUrl).digest('hex') + '.css');
  if (fs.existsSync(key)) return fs.readFileSync(key, 'utf8');
  const ua = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36' };
  const get = async (u) => {
    const res = await fetch(u, { headers: ua });
    if (!res.ok) throw new Error(`the typeface could not be fetched: ${u} answered HTTP ${res.status}`);
    return res;
  };
  let css = await (await get(cssUrl)).text();
  const urls = [...new Set([...css.matchAll(/url\((https:[^)]+)\)/g)].map((m) => m[1]))];
  for (const u of urls) {
    const buf = Buffer.from(await (await get(u)).arrayBuffer());
    css = css.split(u).join(`data:font/woff2;base64,${buf.toString('base64')}`);
  }
  fs.writeFileSync(key, css);
  return css;
}

export function findChromium(env = process.env, home = os.homedir()) {
  if (env.RT_CHROMIUM) return env.RT_CHROMIUM;
  const cache = path.join(home, '.cache', 'ms-playwright');
  if (fs.existsSync(cache)) {
    const builds = fs
      .readdirSync(cache)
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const b of builds) for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
      const p = path.join(cache, b, sub);
      if (fs.existsSync(p)) return p;
    }
  }
  for (const name of ['chromium', 'google-chrome', 'chromium-browser']) {
    try {
      return execFileSync('which', [name], { encoding: 'utf8' }).trim() || null;
    } catch {
      /* not on the PATH */
    }
  }
  return null;
}

function css(theme) {
  const t = theme;
  return `
@page { size: A4; margin: 16mm 15mm 18mm 15mm;
  @bottom-left { content: "${esc(t.footer ?? t.name)}"; font: 400 8pt ${t.font}; color: ${t.text.muted}; }
  @bottom-right { content: counter(page) " / " counter(pages); font: 400 8pt ${t.font}; color: ${t.text.muted}; } }
@page :first { margin: 0; @bottom-left { content: none } @bottom-right { content: none } }
html { background: ${t.paper}; }
body { margin: 0; font-family: ${t.font}; font-size: 10pt; line-height: 1.45; color: ${t.text.primary}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
a { color: ${t.accent}; text-decoration: none; }
h1, h2, h3, h4 { font-weight: 600; line-height: 1.2; color: ${t.text.primary}; break-after: avoid; }
h2 { font-size: 17pt; margin: 0 0 10pt; padding-top: 4pt; border-top: 2px solid ${t.text.primary}; break-before: page; }
h3 { font-size: 12.5pt; margin: 16pt 0 6pt; }
h4 { font-size: 11pt; margin: 12pt 0 4pt; }
p { margin: 0 0 7pt; }
ul, ol { margin: 0 0 8pt; padding-left: 16pt; } li { margin: 1.5pt 0; }
strong { font-weight: 600; }
code { font-family: ${t.mono ?? 'monospace'}; font-size: 8.6pt; background: ${t.light}; padding: 0 2pt; border-radius: 2px; }
pre { font-family: ${t.mono ?? 'monospace'}; font-size: 8pt; background: ${t.paper}; padding: 8pt; border-radius: 4px; box-shadow: 0 0 0 1px ${t.hairline}; white-space: pre-wrap; }
hr { border: 0; height: 0; margin: 10pt 0; }
blockquote { margin: 0 0 10pt; padding: 8pt 12pt; background: ${t.paper}; border-left: 3px solid ${t.accent}; border-radius: 4px; box-shadow: 0 0 0 1px ${t.hairline}; }
blockquote p:last-child { margin: 0; }
.table { background: ${t.paper}; border-radius: 6px; box-shadow: 0 0 0 1px ${t.hairline}; margin: 0 0 10pt; }
tr { break-inside: avoid; } thead { display: table-header-group; }
.table.wide table { font-size: 7.6pt; } .table.wide th, .table.wide td { padding: 3pt 3.5pt; }
table { border-collapse: collapse; width: 100%; font-size: 8.8pt; }
th { text-align: left; font-weight: 600; color: ${t.text.secondary}; background: ${t.light}; padding: 4pt 6pt; }
td { padding: 3.5pt 6pt; border-top: 1px solid ${t.light}; vertical-align: top; }
.chart { background: ${t.paper}; border-radius: 8px; box-shadow: 0 1px 2px ${t.hairline}, 0 0 0 1px ${t.hairline}; padding: 10pt 12pt 8pt; margin: 4pt 0 12pt; break-inside: avoid; }
.chart figcaption { margin-bottom: 6pt; } .chart .ct { display: block; font-weight: 600; font-size: 11pt; }
.chart .cs { display: block; color: ${t.text.secondary}; font-size: 9pt; }
.chart .cn { color: ${t.text.muted}; font-size: 8pt; margin: 4pt 0 0; }
.chart table.data { margin-top: 6pt; font-size: 8pt; }
.pagebreak { break-after: page; }
.cover { height: 296mm; box-sizing: border-box; padding: 24mm 20mm 18mm; background: ${t.paper}; display: flex; flex-direction: column; break-after: page; }
.brand { display: flex; align-items: center; gap: 10pt; color: ${t.text.primary}; }
.brand svg { width: 34pt; height: 34pt; } .brand .wm { font-size: 22pt; font-weight: 600; letter-spacing: 0.18em; }
.brand .sub { color: ${t.text.muted}; font-size: 10pt; letter-spacing: 0.04em; margin-left: 4pt; }
.cover h1 { font-size: 30pt; font-weight: 300; margin: 34mm 0 6pt; letter-spacing: -0.01em; border: 0; }
.cover .subtitle { font-size: 13pt; color: ${t.text.secondary}; max-width: 150mm; }
.cover .period { margin-top: 10pt; color: ${t.text.muted}; font-size: 10pt; }
.kpis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8pt; margin-top: auto; }
.kpi { background: ${t.paper}; border-radius: 10px; padding: 10pt 12pt; box-shadow: 0 1px 2px ${t.hairline}, 0 0 0 1px ${t.hairline}; }
.kpi .v { font-size: 20pt; font-weight: 600; color: ${t.accent}; line-height: 1.1; }
.kpi .l { font-size: 9pt; color: ${t.text.primary}; margin-top: 2pt; } .kpi .n { font-size: 8pt; color: ${t.text.muted}; margin-top: 2pt; }
.cover .prepared { margin-top: 12pt; color: ${t.text.muted}; font-size: 8.5pt; }
.toc { background: ${t.paper}; border-radius: 8px; padding: 12pt 16pt; box-shadow: 0 0 0 1px ${t.hairline}; break-after: page; }
.toc h2 { break-before: auto; border: 0; padding: 0; } .toc ul { list-style: none; padding-left: 0; } .toc li { margin: 4pt 0; font-size: 10.5pt; }
`;
}

export function html({ md, charts, theme, logoSvg = '', fontCss = '' }) {
  const toc = [];
  const body = markdown(md, { chart: (id) => figure(id, charts.charts?.[id], theme), toc });
  const c = charts.cover ?? {};
  const kpis = (c.kpis ?? []).map((k) => el('div', { class: 'kpi' }, el('div', { class: 'v' }, esc(k.value)), el('div', { class: 'l' }, inline(k.label)), k.note ? el('div', { class: 'n' }, inline(k.note)) : ''));
  const tocItems = toc.filter((h) => h.level === 2).map((h) => el('li', {}, el('a', { href: '#' + h.id }, inline(h.text))));
  const head = el('head', {}, el('meta', { charset: 'utf-8' }), el('title', {}, esc(c.title ?? theme.name)), el('style', {}, fontCss + css(theme)));
  const cover = el(
    'section',
    { class: 'cover' },
    el('div', { class: 'brand' }, logoSvg, el('span', { class: 'wm' }, esc(theme.name)), el('span', { class: 'sub' }, esc(theme.tagline ?? ''))),
    el('h1', {}, inline(c.title ?? '')),
    el('div', { class: 'subtitle' }, inline(c.subtitle ?? '')),
    el('div', { class: 'period' }, inline(c.period ?? '')),
    el('div', { class: 'kpis' }, kpis),
    el('div', { class: 'prepared' }, inline(c.prepared ?? '')),
  );
  const nav = el('nav', { class: 'toc' }, el('h2', {}, esc(theme.tocTitle ?? 'Contents')), el('ul', {}, tocItems));
  return '<!doctype html>' + el('html', { lang: theme.lang ?? 'en' }, head, el('body', {}, cover, nav, el('main', {}, body)));
}

function args(argv) {
  const a = {};
  // A flag with no value after it is `true`, never `undefined`.
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[i + 1] === undefined || argv[i + 1].startsWith('--') ? true : argv[++i];
  return a;
}

export async function main(argv = process.argv.slice(2)) {
  const a = args(argv);
  if ([a.md, a.theme, a.out].some((v) => typeof v !== 'string') || a.charts === true) {
    console.error('usage: build.mjs --md <report.md> --theme <theme.json> --out <report.pdf> [--charts <charts.json>] [--html <report.html>]');
    return 2;
  }
  const charts = a.charts ? JSON.parse(fs.readFileSync(a.charts, 'utf8')) : {};
  const theme = { ...JSON.parse(fs.readFileSync(a.theme, 'utf8')), ...(charts.theme ?? {}) };
  const themeDir = path.dirname(path.resolve(a.theme));
  const logoSvg = theme.logo ? fs.readFileSync(path.resolve(themeDir, theme.logo), 'utf8').replace(/<\?xml[^>]*>/, '') : '';
  const fontCss = await embeddedFonts(theme.fontCss);
  const doc = html({ md: fs.readFileSync(a.md, 'utf8'), charts, theme, logoSvg, fontCss });
  const htmlOut = a.html ?? a.out.replace(/\.pdf$/i, '.html');
  fs.writeFileSync(htmlOut, doc);
  const chrome = findChromium();
  if (!chrome) {
    console.error(`no Chromium found: set RT_CHROMIUM. The HTML is at ${htmlOut}`);
    return 1;
  }
  execFileSync(chrome, ['--headless', '--disable-gpu', '--no-pdf-header-footer', '--virtual-time-budget=20000', `--print-to-pdf=${path.resolve(a.out)}`, pathToFileURL(path.resolve(htmlOut)).href], { stdio: ['ignore', 'ignore', 'pipe'] });
  console.log(`${a.out} (${Math.round(fs.statSync(a.out).size / 1024)} KB), ${htmlOut}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
