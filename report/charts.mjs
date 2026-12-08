// The weekly report's charts as static SVG strings, no dependencies. One axis per chart, never two scales.
// Markup only through `el`, never a template string: `esc` on every attribute and text keeps a label from becoming markup.

/** @typedef {{ name: string, values: (number|null)[], color?: string }} Series */

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const VOID = new Set(['rect', 'line', 'circle', 'path', 'br', 'hr', 'meta', 'img']);

/** `attrs` are escaped (null, undefined, false left out); `children` must be markup already. */
export function el(name, attrs = {}, ...children) {
  const a = Object.entries(attrs)
    .filter(([, v]) => v != null && v !== false)
    .map(([k, v]) => ' ' + k + '="' + esc(v) + '"')
    .join('');
  const body = children.flat().join('');
  return VOID.has(name) && !body ? '<' + name + a + '/>' : '<' + name + a + '>' + body + '</' + name + '>';
}

export function formatValue(v, fmt = {}) {
  if (v == null || Number.isNaN(v)) return '–';
  const { prefix = '', suffix = '', digits, locale = 'en-US' } = fmt;
  const d = digits ?? (Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2);
  const n = new Intl.NumberFormat(locale, { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
  return prefix + n + suffix;
}

/** Of the 1, 2, 2.5, 5 × 10^k steps giving 3 to 6 intervals, the one ending nearest above `max`. */
export function niceScale(max, ticks = 4) {
  if (!(max > 0)) return { max: 1, step: 0.25 };
  let best = null;
  const k0 = Math.floor(Math.log10(max)) - 2;
  for (let k = k0; k <= k0 + 3; k++) {
    for (const m of [1, 2, 2.5, 5]) {
      const step = m * 10 ** k;
      const end = Math.ceil(max / step - 1e-9) * step;
      const n = Math.round(end / step);
      if (n < 3 || n > 6) continue;
      if (!best || end < best.max - 1e-9 || (Math.abs(end - best.max) < 1e-9 && Math.abs(n - ticks) < Math.abs(Math.round(best.max / best.step) - ticks))) best = { max: end, step };
    }
  }
  return best ?? { max, step: max / ticks };
}

export function niceRange(min, max, ticks = 4) {
  const { step } = niceScale(max - min || Math.abs(max) || 1, ticks);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  // A flat line still needs a height: a zero range would be NaN.
  return { min: lo, max: hi > lo ? hi : lo + step, step };
}

export function stepDigits(step) {
  for (let d = 0; d < 6; d++) if (Math.abs(Math.round(step * 10 ** d) - step * 10 ** d) < 1e-9) return d;
  return 6;
}

// A bar draws from zero: a negative value is refused loudly, never a dropped bar.
function refuseNegative(values, what) {
  const bad = values.find((v) => v != null && v < 0);
  if (bad !== undefined) throw new Error(`${what}: ${bad} is negative, and a bar chart draws from zero; use a line chart or show the value in a table`);
}

export function barPath(x, y, w, h, r = 4, horizontal = false) {
  if (w <= 0 || h <= 0) return '';
  if (!horizontal) {
    const rr = Math.min(r, w / 2, h);
    return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
  }
  const rr = Math.min(r, h / 2, w);
  return `M${x},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h - rr}Q${x + w},${y + h} ${x + w - rr},${y + h}H${x}Z`;
}

function colorOf(theme, s, i) {
  if (s.color === 'muted') return theme.muted;
  if (s.color === 'accent') return theme.series[0];
  return s.color || theme.series[i % theme.series.length];
}

const text = (attrs, content) => el('text', attrs, esc(content));

function frame(theme, width, height, inner, label) {
  return el('svg', { xmlns: 'http://www.w3.org/2000/svg', viewBox: `0 0 ${width} ${height}`, width: '100%', role: 'img', 'aria-label': label, 'font-family': theme.font }, inner);
}

function legend(theme, series, x, y, maxWidth) {
  let cx = x;
  let cy = y;
  const items = [];
  for (const [i, s] of series.entries()) {
    const w = 16 + s.name.length * 6.4 + 18;
    if (cx + w > x + maxWidth) {
      cx = x;
      cy += 18;
    }
    items.push(el('rect', { x: cx, y: cy - 9, width: 10, height: 10, rx: 2, fill: colorOf(theme, s, i) }));
    items.push(text({ x: cx + 15, y: cy, 'font-size': 11.5, fill: theme.text.secondary }, s.name));
    cx += w;
  }
  return items.join('');
}

function yGrid(theme, out, { left, right, width, y, from, to, step, format }) {
  // A non-finite bound or a step that does not advance would never end the loop below.
  if (![from, to, step].every(Number.isFinite) || !(step > 0)) throw new Error(`chart axis: no finite range (${from} to ${to}, step ${step})`);
  for (let t = from; t <= to + 1e-9; t += step) {
    out.push(el('line', { x1: left, x2: width - right, y1: y(t), y2: y(t), stroke: theme.grid, 'stroke-width': 1 }));
    out.push(text({ x: left - 8, y: y(t) + 4, 'font-size': 11, 'text-anchor': 'end', fill: theme.text.muted }, formatValue(t, { ...format, digits: format.axisDigits ?? stepDigits(step) })));
  }
}

/** spec: { categories, series, stacked?, format?, width?, height?, labels? } */
export function barChart(spec, theme) {
  const { categories, series, stacked = false, format = {}, width = 720, height = 300 } = spec;
  const many = series.length > 1;
  const top = many ? 34 : 14;
  const left = 56;
  const right = 12;
  const bottom = 40;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  refuseNegative(series.flatMap((s) => s.values), `bar chart "${spec.title ?? ''}"`);
  const totals = categories.map((_, ci) => (stacked ? series.reduce((a, s) => a + (s.values[ci] ?? 0), 0) : Math.max(...series.map((s) => s.values[ci] ?? 0))));
  const { max, step } = niceScale(Math.max(...totals) * 1.08);
  const y = (v) => top + plotH - (v / max) * plotH;
  const out = [];
  yGrid(theme, out, { left, right, width, y, from: 0, to: max, step, format });
  const slot = plotW / categories.length;
  const groupW = Math.min(slot * 0.72, many && !stacked ? 30 * series.length : 46);
  const showLabels = spec.labels ?? categories.length * (stacked ? 1 : series.length) <= 14;
  for (const [ci, cat] of categories.entries()) {
    const gx = left + slot * ci + (slot - groupW) / 2;
    if (stacked) {
      let acc = 0;
      // A stack with a null part has no total: never label a known subtotal as the whole.
      const unknown = series.filter((s) => s.values[ci] == null).length;
      for (const [si, s] of series.entries()) {
        const v = s.values[ci] ?? 0;
        if (v <= 0) continue;
        const y0 = y(acc + v);
        const h = Math.max(y(acc) - y0 - (acc > 0 ? 2 : 0), 0);
        const isTop = series.slice(si + 1).every((t) => !(t.values[ci] > 0));
        const fill = colorOf(theme, s, si);
        out.push(isTop ? el('path', { d: barPath(gx, y0, groupW, h), fill }) : el('rect', { x: gx, y: y0, width: groupW, height: h, fill }));
        acc += v;
      }
      const label = unknown === series.length ? formatValue(null) : (unknown ? '≥ ' : '') + formatValue(acc, format);
      if (showLabels) out.push(text({ x: gx + groupW / 2, y: y(acc) - 6, 'font-size': 11, 'text-anchor': 'middle', fill: theme.text.primary }, label));
    } else {
      const bw = (groupW - 2 * (series.length - 1)) / series.length;
      for (const [si, s] of series.entries()) {
        const v = s.values[ci];
        if (v == null) continue;
        const bx = gx + si * (bw + 2);
        out.push(el('path', { d: barPath(bx, y(v), bw, y(0) - y(v)), fill: colorOf(theme, s, si) }));
        if (showLabels) out.push(text({ x: bx + bw / 2, y: y(v) - 6, 'font-size': many ? 10 : 11, 'text-anchor': 'middle', fill: theme.text.primary }, formatValue(v, format)));
      }
    }
    out.push(text({ x: left + slot * ci + slot / 2, y: height - bottom + 18, 'font-size': 11, 'text-anchor': 'middle', fill: theme.text.secondary }, cat));
  }
  out.push(el('line', { x1: left, x2: width - right, y1: y(0), y2: y(0), stroke: theme.axis, 'stroke-width': 1 }));
  if (many) out.push(legend(theme, series, left, 16, plotW));
  return frame(theme, width, height, out.join(''), spec.title ?? '');
}

/** spec: { rows: [{ label, value, color?: 'muted' | 'accent', note? }], format?, width?, labelWidth? } */
export function hbarChart(spec, theme) {
  const { rows, format = {}, width = 720 } = spec;
  const rowH = 30;
  const labelW = spec.labelWidth ?? 250;
  const right = 96;
  const top = 6;
  const height = top + rows.length * rowH + 8;
  const plotW = width - labelW - right;
  refuseNegative(rows.map((r) => r.value), `bar chart "${spec.title ?? ''}"`);
  const max = Math.max(...rows.map((r) => r.value)) || 1;
  const out = [];
  for (const [i, r] of rows.entries()) {
    const cy = top + i * rowH;
    const w = Math.max((r.value / max) * plotW, r.value > 0 ? 3 : 0);
    const color = r.color === 'muted' ? theme.muted : r.color === 'accent' || !r.color ? theme.series[0] : r.color;
    out.push(text({ x: labelW - 10, y: cy + 18, 'font-size': 12, 'text-anchor': 'end', fill: theme.text.primary }, r.label));
    out.push(el('path', { d: barPath(labelW, cy + 6, w, rowH - 12, 4, true), fill: color }));
    const note = r.note ? el('tspan', { 'font-weight': 400, fill: theme.text.muted }, esc(' ' + r.note)) : '';
    out.push(el('text', { x: labelW + w + 8, y: cy + 18, 'font-size': 12, 'font-weight': 600, fill: theme.text.primary }, esc(formatValue(r.value, format)), note));
  }
  out.push(el('line', { x1: labelW, x2: labelW, y1: top, y2: height - 8, stroke: theme.axis, 'stroke-width': 1 }));
  return frame(theme, width, height, out.join(''), spec.title ?? '');
}

/** spec: { categories, series, format?, min?, max?, width?, height? } */
export function lineChart(spec, theme) {
  const { categories, series, format = {}, width = 720, height = 280 } = spec;
  const many = series.length > 1;
  const top = many ? 34 : 14;
  const left = 56;
  const right = 64;
  const bottom = 40;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const vals = series.flatMap((s) => s.values).filter((v) => v != null);
  // Never Math.min of no values: Infinity is an axis that never ends.
  const lo = spec.min ?? (vals.length ? Math.min(...vals) : Math.min(0, spec.max ?? 0));
  const r = niceRange(lo, spec.max ?? (vals.length ? Math.max(...vals) : lo + 1));
  const y = (v) => top + plotH - ((v - r.min) / (r.max - r.min)) * plotH;
  const x = (i) => left + (categories.length === 1 ? plotW / 2 : (i / (categories.length - 1)) * plotW);
  const out = [];
  yGrid(theme, out, { left, right, width, y, from: r.min, to: r.max, step: r.step, format });
  const every = Math.ceil(categories.length / 8);
  categories.forEach((c, i) => {
    if (i % every === 0 || i === categories.length - 1) out.push(text({ x: x(i), y: height - bottom + 18, 'font-size': 11, 'text-anchor': 'middle', fill: theme.text.secondary }, c));
  });
  for (const [si, s] of series.entries()) {
    const color = colorOf(theme, s, si);
    const pts = s.values.map((v, i) => (v == null ? null : [x(i), y(v)]));
    let d = '';
    pts.forEach((p, i) => {
      if (!p) return;
      d += (d && pts[i - 1] ? 'L' : 'M') + p[0].toFixed(1) + ',' + p[1].toFixed(1);
    });
    out.push(el('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    if (categories.length <= 16) for (const p of pts) if (p) out.push(el('circle', { cx: p[0], cy: p[1], r: 4, fill: color, stroke: theme.surface, 'stroke-width': 2 }));
    const lastI = s.values.map((v) => v != null).lastIndexOf(true);
    if (lastI >= 0) out.push(text({ x: x(lastI) + 8, y: y(s.values[lastI]) + 4, 'font-size': 11, fill: theme.text.primary }, formatValue(s.values[lastI], format)));
  }
  if (many) out.push(legend(theme, series, left, 16, plotW));
  return frame(theme, width, height, out.join(''), spec.title ?? '');
}

export function renderChart(spec, theme) {
  if (spec.type === 'bar') return barChart(spec, theme);
  if (spec.type === 'hbar') return hbarChart(spec, theme);
  if (spec.type === 'line') return lineChart(spec, theme);
  throw new Error('unknown chart type ' + JSON.stringify(spec.type));
}

export function chartTable(spec, fmt = (v) => formatValue(v, spec.format)) {
  if (spec.type === 'hbar') return { head: ['', spec.valueLabel ?? ''], rows: spec.rows.map((r) => [r.label, fmt(r.value)]) };
  return { head: ['', ...spec.series.map((s) => s.name)], rows: spec.categories.map((c, i) => [c, ...spec.series.map((s) => fmt(s.values[i]))]) };
}
