import { hash, indexOf, trainSummary } from './base.mjs';

// [the Russian title's prefix, the label, the English title's prefix]: a list in either language reads the same.
const TODO_LABEL = Object.freeze([['Как ведём', 'How the list is kept'], ['Куда мы идём', 'Where we are going'], ['Среднесрочные цели', 'Mid-term goals', 'Mid-term'], ['Следующий этап', 'Next stage: the trains', 'Next stage'], ['Ждёт', 'Waits for you', 'Waits for'], ['Кандидаты', 'Candidates for cars', 'Candidates'], ['Изучаем', 'Exploring (no decision yet)', 'Exploring'], ['Сбоку', 'On the side'], ['Архив', 'Archive']]);
const FOLDED = new Set(['How the list is kept', 'Archive']);
const PROSE = new Set(['Intro', 'How the list is kept', 'Where we are going']);

const sectionOf = (title) => ({ label: TODO_LABEL.find(([ru, label, en = label]) => title.startsWith(ru) || title.startsWith(en))?.[1] ?? title, title, paras: [], items: [] });

function proseLine(cur, last, line, n) {
  if (last && /^\s+\S/.test(line)) {
    last.md += '\n' + line.trim();
    last.end = n;
    return last;
  }
  if (line.trim()) cur.paras.push(line);
  return null;
}

/** The list's sections and items; a heading's `line`, an item's `line` and `end` are lines of `body`. */
export function parseSections(body) {
  let cur = { label: 'Intro', title: 'Intro', paras: [], items: [], line: null };
  const sections = [cur];
  let last = null;
  body.split('\n').forEach((line, n) => {
    const h = /^##\s+(.*)$/.exec(line);
    const it = h ? null : /^(\s*)- \[( |x|X)\]\s+(.*)$/.exec(line);
    if (h) {
      cur = { ...sectionOf(h[1].trim()), line: n };
      sections.push(cur);
      last = null;
    } else if (it) {
      last = { indent: it[1].length, done: it[2] !== ' ', md: it[3], line: n, end: n };
      cur.items.push(last);
    } else last = proseLine(cur, last, line, n);
  });
  return sections;
}

/** The owner's name is the list's own ("Ждёт <name>"), never one the code knows. */
export function todoParts(md, owner = null) {
  const title = (/\*\*([^*]+?)\*\*/.exec(md)?.[1] ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim() || null;
  const marks = [...md.matchAll(/\*\*Чьё:\*\*\s*([^*]+)|\*\(([^)]*)\)\*/g)].map((x) => x[1] ?? x[2] ?? '');
  const ownerWord = owner ? String(owner).toLowerCase() : null;
  const byOwner = marks.some((x) => (ownerWord && x.toLowerCase().includes(ownerWord)) || /владел|\bowner\b/i.test(x));
  const session = marks.some((x) => /сесси|session/i.test(x));
  const whose = [[byOwner && session, 'both'], [byOwner, 'owner'], [session, 'session']].find(([yes]) => yes)?.[1] ?? null;
  return { title, whose, whose_said: marks.map((x) => x.trim()).filter(Boolean).slice(0, 3) };
}

function sectionView(s, owner) {
  const items = s.items.map((i) => ({ id: 'todo:' + hash(s.title + i.md.slice(0, 140)), done: i.done, indent: i.indent, md: i.md, ...todoParts(i.md, owner) }));
  if (s.label === 'Archive') return { label: s.label, title: s.title, folded: true, paras_md: '', items: [], archived: items.length };
  return { label: s.label, title: s.title, folded: FOLDED.has(s.label), paras_md: s.paras.join('\n'), items, open: items.filter((i) => !i.done).length };
}

const READ = new Set(['listed', 'empty']);
const itemsIn = (sections = []) => sections.reduce((n, s) => n + s.items.length, 0);
const whyNot = (r, d) => d.why ?? r?.error ?? 'no answer';

export const TODO_ON_BRANCH = 'git origin rt/todo TODO.md';

/** #1639: the list off on purpose, and how it is turned on; `prefix` is where the system sits in the product's checkout. */
const todoOff = (prefix = 'rational-trains/') => ({
  about: 'The to-do list is one file, TODO.md, on a branch of your own repository, rt/todo, which is never merged into main. Every change to it is a commit, so each version is kept and nothing is forgotten.',
  file: 'rational-trains.env',
  line: `RT_TODO_LIST="${TODO_ON_BRANCH}"`,
  init: `node ${prefix}train/todo-list.mjs --init`,
  or: "A GitHub Discussion's address in RT_TODO_LIST works too, read and never written.",
});

/** #1298: the status MCP's `todo` answer; an unread list is never an empty one. */
export function todoRead(r, destination = null, prefix = undefined) {
  const d = (r?.ok && r.data) || {};
  const at = { destination: d.place ?? destination, source: 'the status MCP (todo)', state: d.state ?? 'unavailable', ms: r?.ms ?? 0, read_at: d.read_at ?? new Date().toISOString() };
  if (d.state === 'none') return { ...at, ok: false, error: whyNot(r, d), off: todoOff(prefix) };
  if (!READ.has(d.state)) return { ...at, ok: false, error: whyNot(r, d) };
  return { ...at, ok: true, data: { body: d.body, url: d.url, updatedAt: d.updated_at, archived: itemsIn(d.archived) } };
}

/** Whether the last good list stays over a new read: a failed read keeps it, a list turned off replaces it (#1639). */
export const todoKept = (next, last) => !next?.ok && next?.off == null && Boolean(last?.ok);

/** The to-do list by section; the archive is counted, not carried. */
export function todoView(raw) {
  const todo = raw?.todo;
  if (!todo?.ok) return { ok: false, error: todo?.error ?? 'not fetched', destination: todo?.destination ?? null, off: todo?.off ?? null, sections: [] };
  const all = String(todo.data.body ?? '').replace(/\r/g, '');
  const snap = /<!-- snapshot -->([\s\S]*?)<!-- \/snapshot -->/.exec(all)?.[1]?.trim() ?? null;
  const sections = parseSections(all.replace(/<!-- snapshot -->[\s\S]*?<!-- \/snapshot -->/, '').replace(/<!--[\s\S]*?-->/g, ''));
  const owner = sections.map((x) => /^(?:Ждёт|Waits for)\s+(\S+)/.exec(x.title)?.[1]).find(Boolean) ?? null;
  return {
    ok: true, url: todo.data.url ?? null, destination: todo.destination ?? null, updated_at: todo.data.updatedAt ?? null, snapshot_md: snap, owner, archived: Number(todo.data.archived ?? 0),
    sections: sections.filter((s) => s.items.length || s.paras.length).map((s) => sectionView(s, owner)),
  };
}

const plain = (md) => String(md ?? '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*|`|~~/g, '').replace(/\s+/g, ' ').trim();

function gist(i) {
  const all = plain(i.md);
  const ttl = i.title ? plain(i.title) : '';
  const rest = (ttl && all.startsWith(ttl) ? all.slice(ttl.length) : all).replace(/^[\s.:—–-]+/, '');
  return rest.length > 240 ? rest.slice(0, 237).replace(/\s+\S*$/, '') + '…' : rest;
}

const card = (i) => ({ id: i.id, title: i.title ?? plain(i.md).slice(0, 90), whose: i.whose ?? null, gist: gist(i), md: i.md, children: [] });

/** The open items drawn as cards of their own, the To-do tab's and My triage's one rule (#1834): an indented item under a done parent is one. */
export function rootsOf(items) {
  const roots = [];
  let root = -1;
  for (const i of items) {
    if (i.indent <= root) root = -1;
    if (!i.done && root < 0) {
      roots.push(i);
      root = i.indent;
    }
  }
  return roots;
}

function cardsOf(items) {
  const roots = new Set(rootsOf(items));
  const cards = [];
  let parent = null;
  for (const i of items.filter((x) => !x.done)) {
    if (roots.has(i)) cards.push((parent = card(i)));
    else parent.children.push(card(i));
  }
  return { cards, done: items.filter((x) => x.done).length };
}

const aboutOf = (s) => ({ label: s.label, title: s.title, md: [s.paras_md, ...s.items.filter((i) => !i.done).map((i) => `- ${i.md}`)].filter(Boolean).join('\n') });

/** #1578: the direction and the principles beside the to-do; one not read says why, never an empty page. */
export function directionView(raw) {
  const d = raw?.direction;
  if (!Array.isArray(d)) return { ok: false, error: d?.error ?? 'not read yet', docs: [] };
  return { ok: true, docs: d.map(({ name, variable, says, path, state, why, headings, text }) => ({ name, variable, says, path, state, why, headings: headings ?? [], md: state === 'read' ? text : null })) };
}

export function todoTasks(raw, t = todoView(raw), ix = indexOf(raw)) {
  const direction = directionView(raw);
  if (!t.ok) return { ok: false, error: t.error, destination: t.destination ?? null, off: t.off ?? null, sections: [], about: [], direction };
  const sections = [];
  let done = 0;
  for (const s of t.sections.filter((x) => x.label !== 'Archive' && !PROSE.has(x.label))) {
    const { cards, done: d } = cardsOf(s.items);
    done += d;
    const trains = s.label === 'Next stage: the trains';
    sections.push({ label: s.label, title: s.title, kind: trains ? 'trains' : 'items', plan_md: s.paras_md || null, open: cards.length, items: trains ? cards.map((c) => ({ ...c, ...planTrain(ix, c) })) : cards });
  }
  done += t.sections.filter((x) => x.label === 'Archive').reduce((n, s) => n + (s.archived ?? 0), t.archived ?? 0);
  return {
    ok: true, url: t.url, destination: t.destination ?? null, updated_at: t.updated_at, sections: sections.filter((s) => s.open || s.plan_md),
    about: t.sections.filter((x) => PROSE.has(x.label)).map(aboutOf), done_hidden: done, open: sections.reduce((n, s) => n + s.open, 0), direction,
  };
}

const norm = (x) => String(x ?? '').toLowerCase().replace(/[«»"'“”.,:;()]/g, ' ').replace(/\s+/g, ' ').trim();

/** A train named by its number in the item's title, or by an explicit "поезд #N" / "train #N"; a number a note only mentions names none. */
function trainByNumber(ix, c) {
  const first = (text, re) => [...String(text ?? '').matchAll(re)].map((m) => ix.trainOf.get(Number(m[1]))).find(Boolean) ?? null;
  return first(c.title, /(?:rt)?#(\d{2,5})\b/g) ?? first(c.md, /(?:поезд\S*|train)\s+\[?(?:rt)?#(\d{2,5})\b/gi);
}

export function planTrain(ix, c) {
  const order = /^(\d+[a-zа-яё]?)\.\s+/i.exec(c.title ?? '')?.[1] ?? null;
  const name = order ? c.title.replace(/^\d+[a-zа-яё]?\.\s+/i, '') : c.title;
  const cars = /(~?\s?\d+(?:\s?[–-]\s?\d+)?)\s*ваго/i.exec(c.md)?.[1]?.replace(/\s/g, '') ?? null;
  const usd = /~?\$\s?(\d[\d,.]*)/.exec(c.md)?.[0]?.replace(/\s/g, '') ?? null;
  const byNumber = trainByNumber(ix, c);
  const t = byNumber ?? ix.trains.find((x) => x.short_name && norm(x.short_name).length > 4 && norm(name).includes(norm(x.short_name))) ?? null;
  return { order, name, estimate: { cars, usd }, train: t ? { ...trainSummary(ix, t), matched: byNumber ? 'number' : 'name' } : null };
}
