// The whole train as one progress bar for train-watch, from go to the manual steps after arrival. Read only: it reads
// nothing itself; train-status-brief.mjs hands it what it read. It fits the width it is given, wrapping only between
// stages.
import { goBoxes, headOf } from '../signal.mjs';
import { compare, parse } from '../versions.mjs';
import { GROUPS, MARK, stepStates } from './train-closeout.mjs';

export const DOT = { done: '●', doing: '◐', todo: '○', unknown: '?' };
export const SHORT = { go: 'go', cars: 'car', checks: 'chk', review: 'rev', triage: 'tri', release: 'rel', stats: 'sts', retro: 'ret', arrived: 'arr', manual: 'man' };
// Read lazily, never at module load: an import cycle through train-closeout.mjs left GROUPS still being built.
const manualGroups = () => GROUPS.filter((g) => g.manual);
let ICONS = null;
const icons = () => (ICONS ??= new Set(manualGroups().map((g) => g.icon)));

// An icon counts two columns, as a terminal draws an emoji: a line wraps a column early, never clips.
export const isIcon = (c) => icons().has(c);
export const width = (s) => [...s].reduce((n, c) => n + (isIcon(c) ? 2 : 1), 0);

export function carDot(state) {
  const s = String(state ?? '').toLowerCase();
  if (/^(merged|live|closed)/.test(s)) return DOT.done;
  if (/^(open|running)/.test(s)) return DOT.doing;
  return DOT.todo;
}

export function goDot(trainBody) {
  const boxes = trainBody == null ? null : goBoxes(trainBody);
  if (!boxes || !boxes.length) return DOT.unknown;
  const ticked = boxes.filter((b) => b.ticked).length;
  return ticked === boxes.length ? DOT.done : ticked ? DOT.doing : DOT.todo;
}

/** Null when this train needs none; a step the issue says is not needed is not drawn. */
export function manualStage(steps) {
  if (!steps) return { name: 'manual', dots: DOT.todo };
  const needed = manualGroups().filter((g) => steps[g.steps[0].id] !== 'skipped');
  if (!needed.length) return null;
  // A close-out issue that could not be read has every step `missing`: one `?`, never four icons of nothing.
  if (needed.every((g) => steps[g.steps[0].id] === 'missing')) return { name: 'manual', dots: DOT.unknown };
  return { name: 'manual', dots: needed.map((g) => `${g.icon}${MARK[steps[g.steps[0].id]]}`).join('') };
}

// The phase under way is drawn ◐, from what the bar reads and never from prose; a `?` stays `?`.
const FRONTIER = ['go', 'cars', 'checks', 'review', 'triage', 'release', 'stats', 'retro'];
export const complete = (dots) => /^[●—]+$/u.test(dots);
// The manual stage's icons are passed over: its marks are the dots beside them.
const startFirst = (dots) => {
  const chars = [...dots];
  const at = chars.findIndex((c) => c !== DOT.done && c !== MARK.skipped && !isIcon(c));
  if (at >= 0 && chars[at] === DOT.todo) chars[at] = DOT.doing;
  return chars.join('');
};

function underWay(list, { running = false, arrived = false, reviewsPosted = false } = {}) {
  const out = list.map((s) => ({ ...s }));
  const by = Object.fromEntries(out.map((s) => [s.name, s]));
  if (running) {
    const front = FRONTIER.map((n) => by[n]).find((s) => s && !complete(s.dots));
    if (front && front.name !== 'go' && front.name !== 'cars') front.dots = startFirst(front.dots);
    if (reviewsPosted && by.review && !complete(by.review.dots)) by.review.dots = startFirst(by.review.dots);
    if (by.triage && complete(by.triage.dots) && by.release && !complete(by.release.dots)) by.release.dots = startFirst(by.release.dots);
  }
  // A lone ○ is a manual stage nothing is known about yet: no phase to point at.
  if (arrived && by.manual && by.manual.dots !== DOT.todo) by.manual.dots = startFirst(by.manual.dots);
  return out;
}

export function stages({ cars = [], trainBody = null, closeOutBody = null, head = trainBody == null ? null : headOf(trainBody), go = goDot(trainBody), steps = closeOutBody == null ? null : stepStates(closeOutBody), mainVersion = null, reviewsPosted = false }) {
  const arrived = head?.state === 'arrived' || head?.state === 'closed';
  // Before the close-out issue exists, its steps are all still to come: drawn open. A step it says is not needed is not drawn.
  const byName = Object.fromEntries(GROUPS.map((g) => [g.name, g]));
  const dotsOf = (name) => byName[name].steps.filter((s) => steps?.[s.id] !== 'skipped').map((s) => MARK[steps ? steps[s.id] : 'open']).join('');
  const group = (name) => (dotsOf(name) ? { name, dots: dotsOf(name) } : null);
  const reached = parse(head?.version) && parse(mainVersion) ? compare(mainVersion, head.version) >= 0 : null;
  const onMain = arrived || reached ? DOT.done : reached === false ? DOT.todo : DOT.unknown;
  const merged = cars.filter((c) => carDot(c.state) === DOT.done).length;
  const manual = manualStage(steps);
  const list = [
    { name: 'go', dots: go },
    { name: 'cars', dots: cars.map((c) => carDot(c.state)).join('') || DOT.unknown, count: `${merged}/${cars.length}` },
    group('checks'),
    group('review'),
    group('triage'),
    { name: 'release', dots: `${dotsOf('release')}${onMain}` },
    group('stats'),
    group('retro'),
    { name: 'arrived', dots: head?.state == null ? DOT.unknown : arrived ? DOT.done : DOT.todo },
    manual,
  ].filter(Boolean);
  return underWay(list, { running: head?.state === 'running', arrived, reviewsPosted });
}

/** A stage wider than `cols` on its own has a line to itself, which the view clips. */
export function barLines(list, cols = 80) {
  const text = (s, short) => `${short ? SHORT[s.name] ?? s.name : s.name} ${s.dots}${s.count ? ` ${s.count}` : ''}`;
  for (const [short, sep] of [[false, ' ─ '], [false, ' '], [true, ' ']]) {
    const line = list.map((s) => text(s, short)).join(sep);
    if (width(line) <= cols) return [line];
  }
  const lines = [];
  for (const cell of list.map((s) => text(s, true))) {
    if (lines.length && width(`${lines.at(-1)} ${cell}`) <= cols) lines[lines.length - 1] += ` ${cell}`;
    else lines.push(cell);
  }
  return lines;
}

const WORTH = { [DOT.done]: 1, [DOT.doing]: 0.5, [DOT.todo]: 0, [DOT.unknown]: 0 };
const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];

/** ● 1, ◐ ½, ○ and ? 0; an icon and — are no step. */
export function countOf(list) {
  const dots = list.flatMap((s) => [...s.dots].filter((c) => Object.hasOwn(WORTH, c)));
  const done = dots.reduce((n, c) => n + WORTH[c], 0);
  const share = dots.length ? done / dots.length : 0;
  // #1821: 100 × done is exact, done counting halves.
  return { done, of: dots.length, pct: dots.length ? Math.floor((100 * done) / dots.length) : 0, share };
}

/** The stage line's dots as one bar, filled left to right; `cols` wide with its text. */
export function fillLine(list, cols = 80) {
  const { done, of, pct, share } = countOf(list);
  const text = ` ${pct}% · ${done} of ${of} steps`;
  const room = Math.max(1, cols - width(text));
  const eighths = Math.round(share * room * 8);
  const full = Math.floor(eighths / 8);
  const part = EIGHTHS[eighths % 8];
  return `${'█'.repeat(full)}${part}${'░'.repeat(room - full - (part ? 1 : 0))}${text}`;
}
