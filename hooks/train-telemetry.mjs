export const TEXT_LIMIT = 100_000;
const NONE = '—';
const SPARK = '▁▂▃▄▅▆▇█';

const or = (/** @type {any} */ v, /** @type {(v: any) => string} */ f = String) => (v == null ? NONE : f(v));
const UNIT = Object.freeze({ USD: (/** @type {number} */ v) => `$${v.toFixed(2)}`, '%': (/** @type {number} */ v) => `${v}%`, h: (/** @type {number} */ v) => `${v} h`, min: (/** @type {number} */ v) => `${v} min` });
const valueOf = (/** @type {any} */ v, unit = '') => or(v, UNIT[/** @type {keyof typeof UNIT} */ (unit)] ?? String);
const shortV = (/** @type {any} */ p) => p.version ?? `#${p.n}`;
const hm = (/** @type {string | null | undefined} */ iso) => (iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toTimeString().slice(0, 5) : 'unknown');

/** A chart's text twin: one block per point, a dot where the value is unknown. @param {(number | null)[]} values */
export function spark(values) {
  const top = Math.max(0, ...values.filter((v) => v != null));
  return values.map((v) => (v == null ? '·' : SPARK[top > 0 ? Math.round(((SPARK.length - 1) * Math.max(0, v)) / top) : 0])).join('');
}

/** Every attribute value here is a number or a constant of this file, so nothing needs escaping. @param {string} name @param {Record<string, string | number>} attrs @param {string | null} [inner] */
const svgTag = (name, attrs, inner = null) => {
  const open = ['<', name, ...Object.entries(attrs).map(([k, v]) => [' ', k, '="', v, '"'].join(''))].join('');
  return inner == null ? [open, '/>'].join('') : [open, '>', inner, '</', name, '>'].join('');
};

/** Bars oldest to newest, the newest solid; a dash where the value is unknown. @param {(number | null)[]} values */
export function barsSvg(values) {
  const top = Math.max(0, ...values.filter((v) => v != null)) || 1;
  const w = 100 / Math.max(1, values.length);
  const at = (/** @type {number} */ k) => (k * w).toFixed(2);
  const bar = (/** @type {number | null} */ v, /** @type {number} */ i) => {
    if (v == null) return svgTag('line', { x1: at(i + 0.1), x2: at(i + 0.9), y1: 29, y2: 29, stroke: '#888', 'stroke-width': 1 });
    const h = Math.max(1, (28 * Math.max(0, v)) / top);
    return svgTag('rect', { x: at(i + 0.1), y: (30 - h).toFixed(2), width: at(0.8), height: h.toFixed(2), fill: '#d97757', opacity: i === values.length - 1 ? 1 : 0.6 });
  };
  return svgTag('svg', { xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 100 30', preserveAspectRatio: 'none' }, values.map(bar).join(''));
}

/** At most `n` UTF-16 units; a code point is never split. @param {string} s @param {number} n */
function held(s, n) {
  if (s.length <= n) return s;
  let out = '';
  for (const ch of s) {
    if (out.length + ch.length > n - 1) break;
    out += ch;
  }
  return n > 0 ? `${out}…` : '';
}

/** A tree draws only its first 100,000 characters of text: each text takes its share of what is left. @param {any} E */
function kitOf(E) {
  let room = TEXT_LIMIT;
  const take = (/** @type {string} */ s) => {
    const t = held(String(s), room);
    room -= t.length;
    return t;
  };
  const text = (/** @type {string} */ s, o = {}) => E.Text({ size: 'footnote', wrap: 'wrap', ...o, children: take(s || ' ') });
  const head = (/** @type {string} */ s) => E.Text({ weight: 'semibold', children: take(s) });
  const chart = (/** @type {string} */ key, /** @type {(number | null)[]} */ values, /** @type {string} */ label) => {
    if (!E.Svg) return text(`${spark(values)} ${label}`, { key });
    return E.Box({ key, flexDirection: 'row', gap: 1, alignItems: 'center', children: [E.Svg({ source: barsSvg(values), alt: take(label), width: 120, height: 24 }), text(label)] });
  };
  return { text, head, chart };
}

/** @param {string} label @param {any[]} points @param {string} unit */
function trendText(label, points, unit) {
  const last = [...points].reverse().find((p) => p.v != null);
  return `${label}: ${last ? `${valueOf(last.v, unit)} · ${shortV(last)}${last.priced ? ` · ${last.priced} priced` : last.partial ? ' · partial' : ''}` : NONE}`;
}

const stageName = (/** @type {any} */ r) => `${r.who}${r.stage === 'cars' ? '' : ` ${r.stage}`}`;

/** @param {any} r */
function modelText(r) {
  const cost = [...r.per_real].reverse().find((p) => p.v != null);
  return `${stageName(r)}${r.model ? ` (${r.model})` : ''}: ${r.total_real} real over ${r.reviews} reviews · one real ${valueOf(cost?.v ?? null, 'USD')}${cost ? ` on ${shortV(cost)}` : ''}`;
}

const costOf = (/** @type {any} */ r) => `${valueOf(r.cost, 'USD')}${r.cost_unknown && r.cost != null ? ` +${r.cost_unknown} unknown` : ''}`;
const apiOf = (/** @type {any} */ r) => `${valueOf(r.api, 'USD')}${r.api_unpriced && r.api != null ? ` +${r.api_unpriced} unpriced` : ''}`;
const realFalse = (/** @type {any} */ r) => (r.real == null && r.false == null ? NONE : `${or(r.real)}/${or(r.false)}`);

/** A train side by side as words, each figure named, never a column aligned with spaces. @param {any} r @returns {[string, string]} */
function trainWords(r) {
  const figures = [`lead ${valueOf(r.lead_h, 'h')}`, `lines/h ${valueOf(r.lines_per_h)}`, `rounds ${valueOf(r.rounds)}`, `passed ${valueOf(r.passed_pct, '%')}`, `real/false ${realFalse(r)}`, `cost ${costOf(r)}`, `API ${apiOf(r)}`];
  return [[`${r.icon} #${r.n}`, r.version, r.state, `cars ${r.cars_done}/${r.cars}`].filter(Boolean).join(' · '), figures.join(' · ')];
}

/** @param {any} c @returns {[string, string]} */
export function carWords(c) {
  const figures = [`GO→ready ${valueOf(c.dev_min, 'min')}`, `ready→merged ${valueOf(c.release_min, 'min')}`, `rounds ${valueOf(c.rounds)}`, `tests ${valueOf(c.test_runs)}`, `passed ${valueOf(c.passed_pct, '%')}`, `real/false ${realFalse(c)}`, `cost ${valueOf(c.cost, 'USD')}`, `API ${valueOf(c.api, 'USD')}`];
  return [`#${c.n} · ${c.status ?? NONE}`, figures.join(' · ')];
}

/** @param {any} E @param {any} K @param {string} key @param {[string, string]} words */
const pair = (E, K, key, [top, figures]) => E.Box({ key, flexDirection: 'column', children: [K.text(top), K.text(figures, { dimColor: true })] });

/** @param {any} K @param {any} views */
function trendsBlock(K, views) {
  const finished = (/** @type {any} */ s) => s.points.filter((/** @type {any} */ p) => !p.running);
  const trends = views.quality_trends;
  const pts = trends.map(finished).find((/** @type {any[]} */ p) => p.length);
  if (!pts && views.quality.pending) return [K.text('The trends: loading, read with the journal now.', { dimColor: true })];
  if (!pts) return [K.text('It fills in as trains arrive: the trends read the last ten finished trains. No train has arrived yet.', { dimColor: true })];
  return [K.head(`Trends · the last ${pts.length} finished trains, ${shortV(pts[0])} → ${shortV(pts.at(-1))}`), ...trends.map((/** @type {any} */ s) => K.chart(`trend-${s.key ?? s.label}`, finished(s).map((/** @type {any} */ p) => p.v), trendText(s.label, finished(s), s.unit)))];
}

/** @param {any} K @param {any} RT */
function modelsBlock(K, RT) {
  const span = RT.trains.length ? `, ${shortV(RT.trains[0])} → ${shortV(RT.trains.at(-1))}` : '';
  const rows = RT.reviewers.length ? RT.reviewers.map((/** @type {any} */ r, /** @type {number} */ i) => K.chart(`model-${i}`, r.real.map((/** @type {any} */ p) => p.v), modelText(r))) : [K.text('No model has reviewed a train yet, or review_yield is not read.', { dimColor: true })];
  return [K.head(`Models over the trains · real findings per train${span}`), ...rows];
}

/** @param {any} E @param {any} K @param {any} Q */
function trainsBlock(E, K, Q) {
  const rows = Q.trains.length ? Q.trains.map((/** @type {any} */ r) => pair(E, K, `train-${r.n}`, trainWords(r))) : [K.text(Q.pending ? 'The board: loading, read with the journal now.' : 'The board is not read yet.', { dimColor: true })];
  return [K.head('Trains side by side · a dash is unknown, never 0'), ...rows];
}

/** @param {any} E @param {any} K @param {any} d */
function numbersBlock(E, K, d) {
  if (!d) return [K.text('No board data for this train.', { dimColor: true })];
  const models = d.models.map((/** @type {any} */ m) => `${stageName(m)} ${m.real}/${m.found}`).join(' · ');
  return [K.head(`#${d.n} ${d.version ?? ''} ${d.name} in numbers`), ...d.cars.map((/** @type {any} */ c) => pair(E, K, `car-${c.n}`, carWords(c))), K.text(`Models, real/found: ${models || NONE}`, { dimColor: true })];
}

/** @param {any} E @param {string} key @param {any[]} children */
const section = (E, key, children) => E.Box({ key, flexDirection: 'column', gap: 'xs', children });

/**
 * The Telemetry tab's body, as the page's Telemetry tab: the open train is `open`, else the newest arrived, else the first.
 * @param {any} E @param {any} views @param {number | null} open
 */
export function telemetryTab(E, views, open) {
  const K = kitOf(E);
  const { line, quality: Q, reviewer_trends: RT } = views;
  const m = line.meta;
  const n = open ?? Q.trains.find((/** @type {any} */ r) => r.state === 'arrived')?.n ?? Q.trains[0]?.n;
  return [
    K.text(`📈 ${m.system_name ?? m.repo ?? 'Rational Trains'} · journal read ${hm(m.read?.journal)}`, { dimColor: true }),
    section(E, 'trends', trendsBlock(K, views)),
    section(E, 'models', modelsBlock(K, RT)),
    section(E, 'trains', trainsBlock(E, K, Q)),
    ...(n == null ? [] : [section(E, 'numbers', [...numbersBlock(E, K, views.quality_detail[n]), K.text("/trains-telemetry and a train's number opens another train into its cars", { dimColor: true })])]),
  ];
}
