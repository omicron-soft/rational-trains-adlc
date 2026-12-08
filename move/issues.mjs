// @ts-check
// The move's issues, mapped. Pure: move/issues-plan.mjs reads the data over REST; nothing here calls GitHub.

export const SIDES = Object.freeze({ product: 'ratio', system: 'rational-trains' });

/** The day the side labels were made: an issue filed before it may simply predate them. */
const SIDE_LABELS_SINCE = '2026-10-16';

/** GitHub's documented secondary limit for content-creating requests. */
const WRITES_PER_HOUR = 500;
const WRITES_PER_MINUTE = 80;

const EPIC_LABELS = new Set(['epic']);

/** @param {string[]} labels @returns {'system' | 'product' | 'none' | 'both'} */
export function sideOf(labels) {
  const sys = labels.includes(SIDES.system);
  const prod = labels.includes(SIDES.product);
  if (sys && prod) return 'both';
  if (sys) return 'system';
  if (prod) return 'product';
  return 'none';
}

/** `{ repo, number }` from an issue's API URL (`…/repos/o/r/issues/12`). @param {string | null | undefined} url */
export function issueRef(url) {
  const m = /\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(String(url ?? ''));
  return m ? { repo: m[1], number: Number(m[2]) } : null;
}

const FENCE_OPEN = /^(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^(`{3,}|~{3,})[ \t]*$/;
const LIST_MARKER = /^([-+*]|\d{1,9}[.)])(?= |$)/;
const QUOTE = /^ {0,3}> ?/;
const CODE_SPAN = /(?<!`)(`+)(?!`)(?:(?!\r?\n[ \t\r]*\n)[\s\S])*?(?<!`)\1(?!`)/g;

/** A text with characters taken out: `at[k]` is the original index of `text[k]`. @typedef {{ text: string, at: number[] }} Mapped */

/**
 * Fenced code blocks out of a text, as GitHub renders them (inside list items and quotes too), each character mapped.
 * @param {string} text
 * @returns {Mapped}
 */
function withoutFences(text) {
  let out = '';
  /** @type {number[]} */
  const at = [];
  let kept = 0;
  let from = 0;
  /** @type {{ ch: string, len: number, base: number, depth: number } | null} */
  let fence = null;
  let items = /** @type {{ col: number, depth: number }[]} */ ([]);
  let blank = true;
  for (const raw of text.split('\n')) {
    const start = from;
    from += raw.length + 1;
    const line = raw.replace(/\r$/, '');
    if (fence) {
      const q = unquote(line, fence.depth);
      const { col, rest } = indentOf(q.rest);
      if (q.depth === fence.depth && (rest === '' || col >= fence.base)) {
        const close = FENCE_CLOSE.exec(rest);
        if (close && col - fence.base <= 3 && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
        continue;
      }
      // Its list item or quote ended here, and the fence with it.
      fence = null;
    }
    const q = unquote(line);
    const { col, rest } = indentOf(q.rest);
    items = items.filter((it) => it.depth <= q.depth);
    const here = () => {
      const top = items.at(-1);
      return top && top.depth === q.depth ? top : null;
    };
    const open = fenceOpen(rest);
    const marker = LIST_MARKER.exec(rest);
    if (rest !== '' && (blank || open || marker)) {
      // A lazy continuation line does not end the item: only after a blank, or a line opening a fence or an item.
      for (let top = here(); top && top.col > col; top = here()) items.pop();
      const base = here()?.col ?? 0;
      if (col - base <= 3 && open) {
        fence = { ...open, base, depth: q.depth };
        blank = false;
        continue;
      }
      if (col - base <= 3 && marker) {
        // CommonMark: past 4 spaces after the marker, the content starts after the first one.
        const c = indentOf(rest.slice(marker[1].length));
        const content = c.col >= 1 && c.col <= 4 && c.rest !== '' ? c.col : 1;
        items.push({ col: col + marker[1].length + content, depth: q.depth });
        const inner = content === c.col ? fenceOpen(c.rest) : null;
        if (inner) {
          fence = { ...inner, base: col + marker[1].length + content, depth: q.depth };
          blank = false;
          continue;
        }
      }
    }
    blank = rest === '';
    if (kept) {
      out += '\n';
      at.push(start - 1);
    }
    kept += 1;
    out += raw;
    for (let k = 0; k < raw.length; k += 1) at.push(start + k);
  }
  return { text: out, at };
}

/** A fence's opener (char, length) or null; a backtick info string with a backtick is a code span. @param {string} rest */
function fenceOpen(rest) {
  const open = FENCE_OPEN.exec(rest);
  return open && !(open[1][0] === '`' && open[2].includes('`')) ? { ch: open[1][0], len: open[1].length } : null;
}

/** A line's indentation in columns (a tab to the next multiple of four), and the rest. @param {string} s */
function indentOf(s) {
  let col = 0;
  let k = 0;
  for (; k < s.length && (s[k] === ' ' || s[k] === '\t'); k += 1) col = s[k] === '\t' ? col + 4 - (col % 4) : col + 1;
  return { col, rest: s.slice(k) };
}

/** Up to `max` blockquote markers off a line: how many, and the rest. @param {string} line @param {number} [max] */
function unquote(line, max = Infinity) {
  let depth = 0;
  let rest = line;
  while (depth < max) {
    const m = QUOTE.exec(rest);
    if (!m) break;
    rest = rest.slice(m[0].length);
    depth += 1;
  }
  return { depth, rest };
}

/** A global pattern's matches taken out of a mapped text. @param {Mapped} m @param {RegExp} re @returns {Mapped} */
function without(m, re) {
  let out = '';
  /** @type {number[]} */
  const at = [];
  let last = 0;
  const keep = (/** @type {number} */ end) => {
    out += m.text.slice(last, end);
    for (let k = last; k < end; k += 1) at.push(m.at[k]);
  };
  for (const x of m.text.matchAll(re)) {
    keep(x.index);
    last = x.index + x[0].length;
  }
  keep(m.text.length);
  return { text: out, at };
}

/** prose() mapped back: move/refs.mjs rewrites exactly the `#N` the map counts through it. @param {string} text @returns {Mapped} */
export function proseMap(text) {
  return without(without(withoutFences(String(text ?? '')), CODE_SPAN), /<!--[\s\S]*?-->/g);
}

/** Text with fenced code blocks and inline code removed: a `#12` in code is not a reference. */
export function prose(text) {
  return proseMap(text).text;
}

const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)\b/gi;
/** A bare `#N`: not after a word, `/`, `.`, `-`, `#` or `&` (`owner/repo#N`, `page.html#14`, `&#123;`). */
const BARE = /(?<![\w&/#.\-])#(\d{1,6})\b/g;
const WEB_ADDRESS = /\bhttps?:\/\/(?:[^\s<>()[\]"'`]|\([^\s<>()[\]"'`]*\))*/g;
/** A CommonMark link `[…](…)`: GitHub reads no reference in its text, and its target is an address (`(#the-summary)`). */
const LINK =
  /\[(?:[^\][\\\n]|\\[^\n]|\\(?=\n)|\[(?:[^\][\\\n]|\\[^\n])*\]|\n(?![ \t\r]*\n))*\]\([ \t]*(?:\r?\n[ \t]*)?(?:<[^<>\n]*>|(?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*)(?:[ \t]*(?:\r?\n[ \t]*)?(?<=\s)(?:"(?:[^"\\\n]|\\.|\n(?![ \t\r]*\n))*"|'(?:[^'\\\n]|\\.|\n(?![ \t\r]*\n))*'|\((?:[^()\\\n]|\\.|\n(?![ \t\r]*\n))*\)))?[ \t]*(?:\r?\n[ \t]*)?\)/g;
const HTML_ADDRESS = /\b(?:href|src)\s*=\s*(?:"[^"]*"|'[^']*')/gi;

/**
 * The bare `#N` in prose with their index; one inside a web address or a link is the link's, not a reference.
 * @param {string} p as prose() returns it
 * @returns {{ index: number, number: number }[]}
 */
function bareRefs(p) {
  const spans = [...p.matchAll(WEB_ADDRESS), ...p.matchAll(LINK), ...p.matchAll(HTML_ADDRESS)].map((x) => [x.index, x.index + x[0].length]);
  return [...p.matchAll(BARE)]
    .filter((x) => !spans.some(([a, b]) => x.index >= a && x.index < b))
    .map((x) => ({ index: x.index, number: Number(x[1]) }));
}

/** A text's bare `#N`, and those after a closing keyword. @param {string} text @returns {{ refs: number[], closing: number[] }} */
export function refsIn(text) {
  const t = prose(text);
  const refs = bareRefs(t).map((r) => r.number);
  const closing = [...t.matchAll(CLOSING)].map((m) => Number(m[1]));
  return { refs, closing };
}

/**
 * Every bare `#N` the map counts written `<repo>#N`; idempotent, as a qualified reference is not a bare one.
 * @param {string} text
 * @param {string} repo owner/name
 * @returns {{ text: string, numbers: number[] }}
 */
export function qualify(text, repo) {
  const src = String(text ?? '');
  const p = proseMap(src);
  const found = bareRefs(p.text).map((r) => ({ at: p.at[r.index], number: r.number }));
  const parts = [];
  let last = 0;
  for (const r of found) {
    if (src[r.at] !== '#') throw new Error(`a reference read at ${r.at} is not a #: the map's reader and the text disagree`);
    parts.push(src.slice(last, r.at), repo);
    last = r.at;
  }
  parts.push(src.slice(last));
  return { text: parts.join(''), numbers: found.map((r) => r.number) };
}

/** The train templates' title prefixes, so a train issue is known by its template, never a typed name. @param {string[]} templates */
export function titlePrefixes(templates) {
  const out = new Set();
  for (const text of templates) {
    const m = /^title:\s*["']?([^"'\n]*)/m.exec(String(text).split(/^---\s*$/m)[1] ?? '');
    // The colon goes too, so a "(draft)" title matches.
    const prefix = m ? m[1].split('<')[0].trim().replace(/:$/, '') : '';
    if (prefix.length >= 4) out.add(prefix);
  }
  return [...out].filter((p) => ![...out].some((o) => o !== p && p.startsWith(o))).sort();
}

/**
 * @typedef {{ number: number, title: string, state: string, labels: string[], milestone: string | null,
 *   parent: { repo: string, number: number } | null, created: string, subTotal: number, blockedBy: number }} Issue
 * @typedef {{ number: number, state: string, body: string }} Pull
 * @typedef {{ issue: number, body: string }} Comment
 * @typedef {{ issue: number, repo: string, fields: string[] }} BoardItem
 * @typedef {{ repo: string, readable: boolean, labels: string[], milestones: string[] }} Target
 */

/**
 * The whole map.
 * @param {{ repo: string, issues: (Issue & { body: string })[], pulls: Pull[], comments: Comment[],
 *   deps: Map<number, { repo: string, number: number }[]>, board: BoardItem[] | null, target: Target, trainPrefixes?: string[],
 *   pathHints?: { system: string[], product: string[] }, scope?: string, keep?: number[] }} d
 */
export function mapIssues(d) {
  const byNumber = new Map(d.issues.map((i) => [i.number, i]));
  const pullNumbers = new Set(d.pulls.map((p) => p.number));
  const side = (n) => (byNumber.has(n) ? sideOf(byNumber.get(n).labels) : 'other');
  const local = (ref) => ref && ref.repo.toLowerCase() === d.repo.toLowerCase();
  const why = scopeOf(d.issues, { scope: d.scope, keep: d.keep, deps: d.deps, local });
  const moving = d.issues.filter((i) => why.has(i.number));
  const moves = new Set(moving.map((i) => i.number));

  /** @type {Map<number, number[]>} */
  const children = new Map();
  for (const i of d.issues) {
    if (!local(i.parent)) continue;
    children.set(i.parent.number, [...(children.get(i.parent.number) ?? []), i.number]);
  }

  // A train's side says nothing of its cars', nor its cars' of the train's: no hint passes through one.
  const prefixes = d.trainPrefixes ?? [];
  const isTrain = (i) => Boolean(i) && prefixes.some((p) => i.title.startsWith(p));

  const unsided = d.issues
    .filter((i) => ['none', 'both'].includes(sideOf(i.labels)))
    .map((i) => {
      const s = sideOf(i.labels);
      /** @type {{ lean: '' | 'system' | 'product' | 'both', text: string }} */
      let h = { lean: '', text: '' };
      const ps = i.parent && local(i.parent) && !isTrain(byNumber.get(i.parent.number)) ? side(i.parent.number) : null;
      const kids = isTrain(i) ? new Set() : new Set((children.get(i.number) ?? []).map(side).filter((x) => x === 'system' || x === 'product'));
      if (ps === 'system' || ps === 'product') h = { lean: ps, text: `its parent #${i.parent.number} is ${SIDES[ps]}` };
      else if (kids.size === 1) h = { lean: [...kids][0], text: `its sub-issues are ${SIDES[[...kids][0]]}` };
      else if (kids.size === 2) h = { lean: 'both', text: 'its sub-issues are on both sides: an epic of both (its system cars move without it)' };
      else h = pathHint(`${i.title}\n${i.body}`, d.pathHints);
      const hint = h.text;
      const lean = h.lean;
      const why =
        s === 'both'
          ? 'both side labels: a transfer by label would take it, product half and all (the map counts it as staying until it has one)'
          : i.created.slice(0, 10) < SIDE_LABELS_SINCE
            ? `filed before the side labels (${SIDE_LABELS_SINCE}) and never given one`
            : 'filed after the side labels without one';
      return { number: i.number, title: i.title, state: i.state, created: i.created.slice(0, 10), side: s, hint, lean, why };
    });

  const crossing = [];
  for (const i of d.issues) {
    if (!i.parent) continue;
    const a = moves.has(i.number);
    const b = local(i.parent) ? moves.has(i.parent.number) : false;
    if (!local(i.parent)) {
      if (a) crossing.push({ kind: 'parent', from: i.number, to: `${i.parent.repo}#${i.parent.number}`, moving: 'the child', other: 'another repository' });
      continue;
    }
    if (a !== b) crossing.push({ kind: 'parent', from: i.number, to: `#${i.parent.number}`, moving: a ? 'the child' : 'the parent', other: side(a ? i.parent.number : i.number) });
  }
  for (const [n, blockers] of d.deps) {
    for (const b of blockers) {
      const a = moves.has(n);
      const bm = local(b) && moves.has(b.number);
      if (a !== bm) crossing.push({ kind: 'blocked by', from: n, to: local(b) ? `#${b.number}` : `${b.repo}#${b.number}`, moving: a ? 'the blocked' : 'the blocker', other: local(b) ? side(a ? b.number : n) : 'another repository' });
    }
  }
  crossing.sort((x, y) => x.from - y.from || x.to.localeCompare(y.to));

  const endOf = (x) => (x.moving === 'the child' || x.moving === 'the blocked' ? x.from : Number(x.to.slice(1)));
  /** @type {Map<number, number>} */
  const ends = new Map();
  for (const x of crossing) ends.set(endOf(x), (ends.get(endOf(x)) ?? 0) + 1);
  const crossingBy = [...ends]
    .map(([issue, links]) => ({ issue, links, title: byNumber.get(issue)?.title ?? '', state: byNumber.get(issue)?.state ?? '' }))
    .sort((a, b) => b.links - a.links || a.issue - b.issue);

  // GitHub keeps a label or milestone on a transfer only where the target has a namesake.
  const tally = (pick) => {
    const m = new Map();
    for (const i of moving) for (const v of pick(i)) m.set(v, (m.get(v) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  const lower = (xs) => new Set(xs.map((x) => x.toLowerCase()));
  const tLabels = lower(d.target.labels);
  const tMiles = new Set(d.target.milestones);
  const labels = tally((i) => i.labels).map(([name, count]) => ({ name, count, there: tLabels.has(name.toLowerCase()) }));
  const milestones = tally((i) => (i.milestone ? [i.milestone] : [])).map(([name, count]) => ({ name, count, there: tMiles.has(name) }));

  const onBoard = d.board ? d.board.filter((b) => local({ repo: b.repo, number: b.issue }) && moves.has(b.issue)) : null;
  const boardFields = onBoard ? tallyList(onBoard.flatMap((b) => b.fields)) : [];

  const texts = [...moving.map((i) => ({ issue: i.number, where: 'body', body: i.body })), ...d.comments.filter((c) => moves.has(c.issue)).map((c) => ({ issue: c.issue, where: 'comment', body: c.body }))];
  const kindOf = (n) => (moves.has(n) ? 'moves' : byNumber.has(n) ? 'stays' : pullNumbers.has(n) ? 'pull request' : 'nothing');
  const refKinds = { moves: 0, stays: 0, 'pull request': 0, nothing: 0 };
  let textsToEdit = 0;
  const split = { bodies: 0, comments: 0, openBodies: 0 };
  /** @type {Map<number, { refs: number, bodies: number, comments: number }>} */
  const perIssue = new Map();
  for (const t of texts) {
    const { refs } = refsIn(t.body);
    if (!refs.length) continue;
    textsToEdit += 1;
    if (t.where === 'body') {
      split.bodies += 1;
      if (byNumber.get(t.issue)?.state === 'open') split.openBodies += 1;
    } else split.comments += 1;
    for (const n of refs) refKinds[kindOf(n)] += 1;
    const e = perIssue.get(t.issue) ?? { refs: 0, bodies: 0, comments: 0 };
    e.refs += refs.length;
    if (t.where === 'body') e.bodies += 1;
    else e.comments += 1;
    perIssue.set(t.issue, e);
  }
  const refsTotal = Object.values(refKinds).reduce((a, b) => a + b, 0);

  // The source repository's own text naming a moving issue survives by GitHub's redirect: counted, not rewritten.
  let inbound = 0;
  const staying = [...d.issues.filter((i) => !moves.has(i.number)).map((i) => i.body), ...d.pulls.map((p) => p.body), ...d.comments.filter((c) => !moves.has(c.issue)).map((c) => c.body)];
  for (const body of staying) inbound += refsIn(body).refs.filter((n) => moves.has(n)).length;

  const closing = d.pulls
    .filter((p) => p.state === 'open')
    .flatMap((p) => refsIn(p.body).closing.filter((n) => moves.has(n)).map((n) => ({ pull: p.number, issue: n })));

  const order = orderOf(moving, { local, children, deps: d.deps, moves });

  const trainIssues = d.issues.filter(isTrain);
  const trainSides = { system: 0, product: 0, none: 0, both: 0 };
  for (const i of trainIssues) trainSides[sideOf(i.labels)] += 1;
  const movingTrains = new Set(moving.filter(isTrain).map((i) => i.number));
  const trains = {
    prefixes,
    sides: trainSides,
    moving: movingTrains.size,
    movingOpen: moving.filter((i) => movingTrains.has(i.number) && i.state === 'open').length,
    links: crossingBy.filter((x) => movingTrains.has(x.issue)).reduce((n, x) => n + x.links, 0),
    refs: [...perIssue].filter(([n]) => movingTrains.has(n)).reduce((s, [, e]) => s + e.refs, 0),
  };

  const missingLabels = labels.filter((l) => !l.there).length;
  const missingMiles = milestones.filter((m) => !m.there).length;
  const writes = {
    transfers: moving.length,
    labels: missingLabels,
    milestones: missingMiles,
    links: crossing.length,
    texts: textsToEdit,
    board: onBoard ? onBoard.length + onBoard.reduce((n, b) => n + b.fields.length, 0) : 0,
  };
  const must = writes.transfers + writes.labels + writes.milestones;
  const all = must + writes.links + writes.texts + writes.board;
  const hours = (n) => Math.ceil(n / (WRITES_PER_HOUR * 0.9));

  return {
    repo: d.repo,
    target: d.target,
    counts: {
      issues: d.issues.length,
      pulls: d.pulls.length,
      comments: d.comments.length,
      moving: moving.length,
      movingOpen: moving.filter((i) => i.state === 'open').length,
      staying: d.issues.filter((i) => sideOf(i.labels) === 'product').length,
    },
    unsided,
    crossing,
    crossingBy,
    trains,
    labels,
    milestones,
    board: onBoard ? { items: onBoard.length, fields: boardFields } : null,
    refs: { total: refsTotal, kinds: refKinds, textsToEdit, ...split, perIssue: [...perIssue].map(([issue, e]) => ({ issue, ...e })).sort((a, b) => b.refs - a.refs || a.issue - b.issue), inbound },
    closing,
    order,
    scope: {
      name: d.scope ?? 'labelled',
      keep: [...new Set(d.keep ?? [])].sort((a, b) => a - b),
      issues: order.numbers.map((n) => ({ number: n, title: byNumber.get(n).title, state: byNumber.get(n).state, why: why.get(n) })),
    },
    writes: { ...writes, must, all, hoursMust: hours(must), hoursAll: hours(all) },
  };
}

export const SCOPES = Object.freeze(['labelled', 'open-linked']);

/**
 * Who moves: every `rational-trains` issue, or (`open-linked`) the open ones and the closed issues they hang on as parent,
 * epic or blocker. A kept issue, one labelled with SIDES.product, and a closed sub-issue of a moving epic never move.
 * @param {Issue[]} issues
 * @param {{ scope?: string, keep?: number[], deps: Map<number, { repo: string, number: number }[]>, local: (ref: any) => boolean }} o
 * @returns {Map<number, 'labelled' | 'linked'>}
 */
function scopeOf(issues, { scope = 'labelled', keep = [], deps, local }) {
  const kept = new Set(keep);
  const byNumber = new Map(issues.map((i) => [i.number, i]));
  /** @type {Map<number, 'labelled' | 'linked'>} */
  const why = new Map();
  const openOnly = scope === 'open-linked';
  for (const i of issues) if (sideOf(i.labels) === 'system' && !kept.has(i.number) && (!openOnly || i.state === 'open')) why.set(i.number, 'labelled');
  if (!openOnly) return why;
  // An open link stops the walk unless it moves itself: a closed epic above a staying parent is not this issue's.
  const linked = (ref) => {
    const i = local(ref) ? byNumber.get(ref.number) : undefined;
    if (!i || kept.has(i.number) || i.labels.includes(SIDES.product)) return null;
    if (i.state === 'open') return why.has(i.number) ? i : null;
    if (!why.has(i.number)) why.set(i.number, 'linked');
    return i;
  };
  for (const n of [...why.keys()]) {
    for (const b of deps.get(n) ?? []) linked(b);
    const seen = new Set([n]);
    for (let p = linked(byNumber.get(n)?.parent); p && !seen.has(p.number); p = linked(p.parent)) seen.add(p.number);
  }
  return why;
}

/**
 * A side hint from the paths a text names: it leans only at two names and thrice the other side's (a list names its tool once).
 * @param {string} text
 * @param {{ system: string[], product: string[] } | undefined} hints
 * @returns {{ lean: '' | 'system' | 'product' | 'both', text: string }}
 */
export function pathHint(text, hints) {
  if (!hints) return { lean: '', text: '' };
  const t = String(text ?? '');
  const count = (prefixes) =>
    prefixes
      .map((p) => ({ p, n: t.split(p).length - 1 }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n || a.p.localeCompare(b.p));
  const sys = count(hints.system);
  const prod = count(hints.product);
  const say = (xs) => xs.slice(0, 3).map((x) => `${x.p} ${x.n}`).join(', ');
  const [ns, np] = [sys, prod].map((xs) => xs.reduce((a, x) => a + x.n, 0));
  if (!ns && !np) return { lean: '', text: '' };
  const named = [ns ? `the system's ${say(sys)}` : '', np ? `the product's ${say(prod)}` : ''].filter(Boolean).join(' against ');
  if (ns >= 2 && ns >= 3 * np) return { lean: 'system', text: `${SIDES.system}? its text names ${named}` };
  if (np >= 2 && np >= 3 * ns) return { lean: 'product', text: `${SIDES.product}? its text names ${named}` };
  return { lean: ns && np ? 'both' : '', text: `unclear: its text names ${named}` };
}

/** @param {string[]} xs */
function tallyList(xs) {
  const m = new Map();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * The transfer's order: epics, then parents and blockers first, then by number; a cycle is broken by number and named.
 * @param {Issue[]} moving
 * @param {{ local: (r: any) => boolean, children: Map<number, number[]>, deps: Map<number, { repo: string, number: number }[]>, moves: Set<number> }} o
 */
export function orderOf(moving, { local, children, deps, moves }) {
  const epic = new Set(moving.filter((i) => i.subTotal > 0 || i.labels.some((l) => EPIC_LABELS.has(l))).map((i) => i.number));
  /** @type {Map<number, Set<number>>} n -> what must go before it */
  const before = new Map(moving.map((i) => [i.number, new Set()]));
  for (const i of moving) {
    for (const c of children.get(i.number) ?? []) if (moves.has(c)) before.get(c).add(i.number);
    for (const b of deps.get(i.number) ?? []) if (local(b) && moves.has(b.number) && b.number !== i.number) before.get(i.number).add(b.number);
  }
  const rank = (n) => [epic.has(n) ? 0 : 1, n];
  const cmp = (a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x[0] - y[0] || x[1] - y[1];
  };
  const done = new Set();
  const out = [];
  const cycle = [];
  while (out.length < moving.length) {
    const ready = [...before].filter(([n, deps2]) => !done.has(n) && [...deps2].every((x) => done.has(x))).map(([n]) => n);
    let next;
    if (ready.length) next = ready.sort(cmp)[0];
    else {
      next = [...before.keys()].filter((n) => !done.has(n)).sort(cmp)[0];
      cycle.push(next);
    }
    done.add(next);
    out.push(next);
  }
  return { numbers: out, epics: out.filter((n) => epic.has(n)), cycle };
}

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const short = (text, n = 80) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const LIMIT = 60000;

/**
 * The report as Markdown, cut to fit one GitHub comment (`--json` has the lists whole).
 * @param {ReturnType<typeof mapIssues>} m
 * @param {{ at: string, reads: number }} run
 */
export function reportOf(m, run) {
  const out = [];
  const c = m.counts;
  out.push('## The move, rehearsed: the issues (#1601)', '');
  out.push(`\`${m.repo}\`, ${run.at.slice(0, 16).replace('T', ' ')} UTC, ${run.reads} REST reads. Read-only: no issue was transferred, labelled or edited, and nothing was written to \`${m.target.repo}\` or the board.`, '');
  out.push('### Who moves', '');
  const s = m.scope;
  const keptText = s.keep.length ? `, kept: ${s.keep.map((n) => `#${n}`).join(', ')}` : '';
  out.push(`- **The scope:** \`${s.name}\` (${s.name === 'open-linked' ? `the open \`${SIDES.system}\` issues and ${s.issues.filter((i) => i.why === 'linked').length} closed ones they hang on as parent, epic or blocker` : `every \`${SIDES.system}\` issue`}${keptText}).`);
  out.push(`- **${c.moving} issues move** (\`${SIDES.system}\`): ${c.movingOpen} open, ${c.moving - c.movingOpen} closed. **${c.staying} stay** (\`${SIDES.product}\`). ${c.pulls} pull requests stay: \`gh issue transfer\` moves issues only.`);
  const none = m.unsided.filter((u) => u.side === 'none');
  const both = m.unsided.filter((u) => u.side === 'both');
  out.push(`- **${m.unsided.length} need a side before the day:** ${none.length} with none (${none.filter((u) => u.state === 'open').length} open), ${both.length} with both. Not labelled here: the rehearsal writes nothing.`, '');

  out.push(`### The order (epics first, then parents and blockers before what hangs on them, then by number)`, '');
  out.push(`${m.order.epics.length} epics lead: ${m.order.epics.map((n) => `#${n}`).join(', ') || 'none'}.${m.order.cycle.length ? ` **A cycle**, broken by number at ${m.order.cycle.map((n) => `#${n}`).join(', ')}.` : ' No cycle.'}`, '');

  out.push('### What would not survive, or needs a look', '');
  out.push('| what | count | on the day |', '|---|---|---|');
  const missL = m.labels.filter((l) => !l.there);
  const missM = m.milestones.filter((x) => !x.there);
  const there = m.target.readable ? `\`${m.target.repo}\`` : `\`${m.target.repo}\` (not readable: every label and milestone counted as missing)`;
  out.push(`| labels of moving issues ${there} lacks | ${missL.length} of ${m.labels.length} | create them first, or they are dropped |`);
  out.push(`| milestones of moving issues it lacks | ${missM.length} of ${m.milestones.length} | create them first, or they are dropped (phase is the milestone) |`);
  out.push(`| links that would cross the repositories (parent, blocked by) | ${m.crossing.length} | the canary checks one; re-link or let go |`);
  out.push(`| bare \`#N\` in the moving issues' bodies and comments | ${m.refs.total} in ${m.refs.textsToEdit} texts | each points into the new repository afterwards: rewrite to \`${m.repo}#N\` or the new number |`);
  out.push(`| open pull requests closing a moving issue | ${m.closing.length} | merge before the day, or re-point the keyword |`);
  out.push(m.board ? `| moving issues on the Projects board | ${m.board.items}, ${m.board.fields.reduce((n, f) => n + f.count, 0)} field values | expected to stay (a user-owned project); the canary checks one |` : '| moving issues on the Projects board | not read | — |');
  out.push(`| bare \`#N\` in the first product's own text naming a moving issue | ${m.refs.inbound} | survive: GitHub redirects a transferred issue's old URL |`, '');

  const k = m.refs.kinds;
  out.push(`**The bare references, by what they name:** ${k.moves} a moving issue (its new number), ${k.stays} an issue that stays, ${k['pull request']} a pull request (all stay), ${k.nothing} nothing in this repository. **Where:** ${m.refs.bodies} issue bodies (${m.refs.openBodies} of open issues) and ${m.refs.comments} comments.`, '');
  const t = m.trains;
  if (t.prefixes.length) {
    out.push(`**The train issues** (control issues and close-outs, known by their templates' titles: ${t.prefixes.map((p) => `"${p}"`).join(', ')}): ${t.sides.system} carry \`${SIDES.system}\`, ${t.sides.product} \`${SIDES.product}\`, ${t.sides.none} no side. The ${t.moving} that move (${t.movingOpen} open) hold **${t.links} of the ${m.crossing.length} crossing links** (their cars are the product's) and ${t.refs} of the ${m.refs.total} bare references.`, '');
  }
  const top = m.crossingBy.slice(0, 15);
  if (top.length) {
    out.push(`**The crossing links, by the issue that moves:** ${m.crossingBy.length} issues hold the ${m.crossing.length} links. The most:`, '');
    out.push(...top.map((x) => `- #${x.issue} (${x.state}) ${cell(short(x.title))}: ${x.links}`));
    if (m.crossingBy.length > top.length) out.push(`- and ${m.crossingBy.length - top.length} more`);
    out.push('');
  }

  const w = m.writes;
  out.push('### The day\'s writes, against GitHub\'s secondary limits', '');
  out.push(`${WRITES_PER_MINUTE} content-creating requests a minute and ${WRITES_PER_HOUR} an hour (the board writes of 2026-10-07 tripped the latter). Paced at nine in ten of that:`, '');
  out.push(`- **The transfer itself:** ${w.transfers} transfers, ${w.labels} labels and ${w.milestones} milestones created first: ${w.must} writes, **${w.hoursMust} hour(s)**.`);
  out.push(`- **With every repair:** ${w.links} re-links, ${w.texts} texts rewritten, ${w.board} board writes if the items did not stay: ${w.all} writes, **${w.hoursAll} hour(s)**.`, '');

  const sections = [];
  sections.push(['Labels the new repository lacks', missL.length ? ['| label | moving issues |', '|---|---|', ...missL.map((l) => `| \`${cell(l.name)}\` | ${l.count} |`)] : ['none']]);
  sections.push(['Milestones the new repository lacks', missM.length ? ['| milestone | moving issues |', '|---|---|', ...missM.map((x) => `| ${cell(x.name)} | ${x.count} |`)] : ['none']]);
  sections.push(['Open pull requests closing a moving issue', m.closing.length ? m.closing.map((x) => `- #${x.pull} closes #${x.issue}`) : ['none']]);
  sections.push(['Links that would cross the repositories', m.crossing.length ? ['| issue | link | to | what moves | the other end |', '|---|---|---|---|---|', ...m.crossing.map((x) => `| #${x.from} | ${x.kind} | ${x.to} | ${x.moving} | ${x.other} |`)] : ['none']]);
  sections.push(['Issues with both side labels', both.length ? ['| issue | state | hint |', '|---|---|---|', ...both.map((u) => `| #${u.number} ${cell(short(u.title))} | ${u.state} | ${u.hint || '—'} |`)] : ['none']]);
  const openNone = none.filter((u) => u.state === 'open');
  sections.push(['Open issues with no side label', openNone.length ? ['| issue | filed | why | hint |', '|---|---|---|---|', ...openNone.map((u) => `| #${u.number} ${cell(short(u.title))} | ${u.created} | ${u.why} | ${u.hint || '—'} |`)] : ['none']]);
  if (m.board) sections.push(['The board fields set on moving issues', m.board.fields.length ? ['| field | items |', '|---|---|', ...m.board.fields.map((f) => `| ${cell(f.name)} | ${f.count} |`)] : ['none']]);
  sections.push(['Moving issues with the most bare references', m.refs.perIssue.length ? ['| issue | references | in the body | in comments |', '|---|---|---|---|', ...m.refs.perIssue.slice(0, 40).map((x) => `| #${x.issue} | ${x.refs} | ${x.bodies ? 'yes' : '—'} | ${x.comments} |`), ...(m.refs.perIssue.length > 40 ? ['', `and ${m.refs.perIssue.length - 40} more issues.`] : [])] : ['none']]);
  const rows = [];
  for (let i = 0; i < m.order.numbers.length; i += 25) rows.push(`- from ${i + 1}: ${m.order.numbers.slice(i, i + 25).map((n) => `#${n}`).join(' ')}`);
  sections.push(['The whole order, 25 to a line', rows.length ? rows : ['none']]);
  const closedNone = none.filter((u) => u.state !== 'open');
  const closedRows = [];
  const leans = [
    ['system', `the text or the links say \`${SIDES.system}\`: these would stay behind`],
    ['product', `the text or the links say \`${SIDES.product}\``],
    ['both', "the text names both sides' paths"],
    ['', 'no hint'],
  ];
  for (const [lean, say] of leans) {
    const of = closedNone.filter((u) => u.lean === lean).map((u) => `#${u.number}`);
    if (!of.length) continue;
    closedRows.push(`**${say}** (${of.length}):`, '');
    for (let i = 0; i < of.length; i += 25) closedRows.push(`- ${of.slice(i, i + 25).join(' ')}`);
    closedRows.push('');
  }
  sections.push(['Closed issues with no side label (closed: they move only if given the label)', closedRows.length ? closedRows : ['none']]);

  let size = out.join('\n').length;
  for (const [title, lines] of sections) {
    const head = [`<details><summary>${title}</summary>`, ''];
    const tail = ['', '</details>', ''];
    const room = LIMIT - size - head.join('\n').length - tail.join('\n').length - 200;
    const kept = [];
    let used = 0;
    for (const line of lines) {
      if (used + line.length + 1 > room) break;
      used += line.length + 1;
      kept.push(line);
    }
    if (kept.length < lines.length) kept.push('', `${lines.length - kept.length} more lines: run with --json for the whole list.`);
    out.push(...head, ...kept, ...tail);
    size = out.join('\n').length;
  }
  return out.join('\n');
}
