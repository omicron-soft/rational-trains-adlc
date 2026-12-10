import fs from 'node:fs';
import path from 'node:path';

import { ofRepo, TRAIN_STATES as STATES, trainStateRow } from '../quality/journal.mjs';
import { querySync } from '../quality/journal-sync.mjs';
import { record } from '../quality/record.mjs';
import { primeStatuses } from '../quality/statuses.mjs';
import { config } from '../lib/config.mjs';
import { bqIso } from '../lib/time.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { ofThisRepo } from './board-id.mjs';
import { firstLine } from './command-result.mjs';
import { label } from './signal-post.mjs';
import { compare, parse } from './versions.mjs';

/** The closed trains read for the previous-train check, the highest versions first. */
const CLOSED_READ = 10;

/** With no board, the index of trains: throws when the journal cannot be read, never an empty index. */
export function journalIndex({ read = querySync } = {}) {
  return read(`SELECT train_issue, state, state_at, kind, short_name, version FROM \`{{project}}.{{dataset}}.trains_latest\` WHERE ${ofRepo()}`);
}

const newestFirst = (a, b) => (parse(a.version) && parse(b.version) ? compare(b.version, a.version) : parse(a.version) ? -1 : parse(b.version) ? 1 : 0) || String(bqIso(b.state_at) ?? '').localeCompare(String(bqIso(a.state_at) ?? ''));

/** #2216: every page of a REST read, as gh's `--slurp` gives them; a page that fails throws, never drops a train. */
export function restPages(gh, url) {
  const pages = JSON.parse(gh(['api', '--paginate', '--slurp', url]) || 'null');
  if (!Array.isArray(pages)) throw new Error(`GitHub answered ${url.split('?')[0]} with no pages`);
  return pages;
}

/** #2216: a REST issue in the shape `trainOf` reads, with its board item when one was read; its sub-issues are read apart. */
export function restIssue(r, item = null) {
  const repo = r.repository?.full_name ?? String(r.repository_url ?? '').match(/\/repos\/([^/]+\/[^/]+)$/)?.[1];
  return { number: Number(r.number), title: r.title ?? '', state: String(r.state ?? '').toUpperCase(), body: r.body ?? '', id: r.node_id, ...(repo ? { repository: { nameWithOwner: repo } } : {}), projectItems: { nodes: item ? [item] : [] }, subIssues: { nodes: [] } };
}

/** #2216: one title search, every page; a page GitHub marks incomplete, or a count the pages did not reach (the 1,000-result cap among them), is unreadable. */
function searchAll(gh, q, order = '') {
  const pages = restPages(gh, `search/issues?q=${encodeURIComponent(q)}${order}&per_page=100`);
  const items = pages.flatMap((p) => p?.items ?? []);
  const count = Number(pages[0]?.total_count);
  const incomplete = pages.some((p) => p?.incomplete_results === true);
  if (incomplete || !Number.isFinite(count) || new Set(items.map((i) => i.number)).size < count) throw new Error(`the search ${q} was read only in part (${items.length} of ${Number.isFinite(count) ? count : 'no count'}${incomplete ? ', its results incomplete' : ''}): a train may be past it`);
  return items.filter((i) => !i.pull_request).map((i) => restIssue(i));
}

/**
 * #2216: the open title search whole; the closed one its newest `size` alone, one page and never paginated, as before:
 * an old closed train is never read by its title. `full`: that page was full, so a train may be past it.
 */
export function titleSearches(gh, title, size) {
  const open = searchAll(gh, `repo:${config().repo} is:issue is:open in:title "${title}"`);
  const q = `repo:${config().repo} is:issue is:closed in:title "${title}" sort:updated-desc`;
  const page = JSON.parse(gh(['api', `search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=${size}`]) || 'null');
  if (!Array.isArray(page?.items) || page.incomplete_results === true) throw new Error(`the search ${q} was read only in part${page?.incomplete_results ? ' (its results incomplete)' : ''}: a train may be past it`);
  const closed = page.items.filter((i) => !i.pull_request).map((i) => restIssue(i));
  return { open, closed, full: page.items.length >= size };
}

/** #2216: the open issues labelled `blocks-trains`; a pull request with the label is no blocker. */
export const restBlockers = (gh) =>
  restPages(gh, `repos/${config().repo}/issues?state=open&labels=blocks-trains&per_page=100`)
    .flat()
    .filter((i) => i?.number && !i.pull_request)
    .map((i) => ({ number: i.number }));

/** Over REST (#2216): the index's trains by number, the title searches and the blockers; `named` keeps what the title alone found. */
export function journalTrains({ gh, read, title, size, named }) {
  const index = journalIndex({ read });
  const rows = new Map(index.map((r) => [Number(r.train_issue), r]).filter(([n]) => Number.isInteger(n) && n > 0));
  const closed = [...rows.values()].filter((r) => r.state === 'closed').sort(newestFirst);
  const wanted = [...[...rows.values()].filter((r) => r.state !== 'closed'), ...closed.slice(0, CLOSED_READ)].map((r) => Number(r.train_issue));
  const searched = titleSearches(gh, title, size);
  const blockers = restBlockers(gh);
  const titledAll = [...searched.open, ...searched.closed];
  const byNumber = new Map(titledAll.map((n) => [n.number, n]));
  const found = new Map();
  for (const n of wanted) {
    // An index train no search brought is read by its number; a pull request of that number is none.
    const r = byNumber.has(n) ? null : JSON.parse(gh(['api', `repos/${config().repo}/issues/${n}`]));
    const node = byNumber.get(n) ?? (r && !r.pull_request ? restIssue(r) : null);
    if (node?.number && ofThisRepo(node)) found.set(node.number, node);
  }
  const titled = titledAll.filter((n) => !found.has(n.number) && named(n));
  for (const n of titled) found.set(n.number, n);
  primeStatuses([...found.keys()], { read });
  return { rows, found, byTitle: new Set(titled.map((n) => n.number)), cut: null, whole: closed.length <= CLOSED_READ && !searched.full, blockers, journal: index.journal };
}

/** Never rejects, so no caller has to guard it. */
export function journalState(train, state, t, { force = false, write = record, warn = (line) => process.stderr.write(`== journal: ${line}\n`) } = {}) {
  try {
    const from = STATES.includes(t?.state) ? t.state : null;
    // `--force` to a state not above the line's is the explicit "this is the truth now": forced.
    const back = Boolean(force) && (from == null || STATES.indexOf(state) <= STATES.indexOf(from));
    const row = trainStateRow({ train: Number(train), state, from, forced: back, kind: t?.kind ?? null, shortName: t?.shortName ?? null, version: t?.version ?? null, source: 'signal' });
    return Promise.resolve()
      .then(() => write({ trains: [row] }))
      .catch((error) => {
        warn(`#${train} -> ${state} not written (${String(error?.message ?? error).slice(0, 200)}); the State line stands`);
        return { ok: false, error: String(error?.message ?? error) };
      });
  } catch (error) {
    warn(`#${train} -> ${state} not written (${String(error?.message ?? error).slice(0, 200)}); the State line stands`);
    return Promise.resolve({ ok: false, error: String(error?.message ?? error) });
  }
}

/** How a move's answer names its row. @param {{ ok?: boolean, skipped?: boolean } | null | undefined} j */
const journalSaid = (j) => (j?.skipped ? 'off (RT_QUALITY_OFF)' : j?.ok ? 'written' : 'not written');
/** #1990: the row is there, or this deployment keeps no journal. */
const KEPT = /\bthe journal (?:written|off \(RT_QUALITY_OFF\))/;

/**
 * #1990: `--set-state`'s answer. A move the journal did not record failed, with a board too: the dispatcher's start
 * reads the exit and launches no conductor on a row that is not there.
 * @param {number} train @param {{ from?: string | null, to: string, line: boolean, board: string }} r @param {{ ok?: boolean, skipped?: boolean, error?: string } | null | undefined} j
 */
export function moveLine(train, r, j) {
  if (j?.ok) return { ok: true, line: `== #${train}: ${r.from ?? 'no state'} -> ${r.to} (the State line${r.line ? '' : ' already said so'}; ${r.board}; the journal ${journalSaid(j)})` };
  if (r.board === 'no board') return { ok: false, line: `== #${train}: the State line moved; the journal, which is the index with no board, did not record it: run it again` };
  return { ok: false, line: `== #${train}: the State line moved (${r.board}); the journal did not record ${r.to}${j?.error ? ` (${String(j.error).replace(/\s+/g, ' ').slice(0, 200)})` : ''}: run it again` };
}

/** A board that failed after the line moved: the answer says what became of the row. @param {number} train @param {string} why @param {object | null | undefined} j */
export const boardFailed = (train, why, j) => (j === undefined ? `== #${train} not moved: ${why}` : `== #${train}: the State line moved, the board did not (${why}); the journal ${journalSaid(j)}`);

/**
 * #1990: a start's `--set-state <n> running`, judged by its exit, its answer and the line read again. It goes on only
 * once the answer says the row is written, or the journal is off here; a line moved with no row leaves the start
 * unlaunched, which the next tick finishes.
 * @param {{ status: number | null, stdout?: string, stderr?: string, error?: string | null }} set @param {() => string | null} lineNow @param {number} n
 * @returns {{ go: boolean, notes: string[], release?: boolean, line?: string, report?: string }}
 */
function startMove(set, lineNow, n) {
  // #1990: the child's warnings, the journal's reason among them, go on to the cron log.
  if (set.stderr) process.stderr.write(set.stderr.endsWith('\n') ? set.stderr : `${set.stderr}\n`);
  const first = firstLine(set);
  const out = String(set.stdout ?? '');
  const off = out.includes('the journal off (RT_QUALITY_OFF)') ? [`the journal is off here (RT_QUALITY_OFF=1): no running row is written for #${n}`] : [];
  if (set.status === 0 && !/\bthe journal not written\b/.test(out)) return { go: true, notes: off };
  const state = lineNow();
  if (state === 'ready') return { go: false, notes: [], release: true, line: `not started: --set-state failed (${first}); the lock released, the next tick tries again` };
  if (state !== 'running') return { go: false, notes: [], line: `not started: --set-state failed (${first}) and #${n} reads ${state == null ? 'unreadable' : state === 'none' ? 'no **State:** line' : state}; the lock stays, reported as stale if it is` };
  if (KEPT.test(out)) return { go: true, notes: [`--set-state warned (${first}), but the State line says running`, ...off] };
  const why = `#${n}'s State line says running, but the journal has no running row from this start (${out.trim().split('\n').at(-1) || first}): no conductor launched; the next tick writes the row, then launches it`;
  const report = `**The dispatcher's start of #${n} is not finished:** ${why}. #${n} is not reported as started until its row is written. To stop it instead, move #${n} back (\`${systemPrefix()}train/signal.mjs --set-state ${n} ready --force\`): the next tick releases the lock.`;
  return { go: false, notes: [], line: `not started: ${why}`, report };
}

/**
 * #1990: the start's lock and its move, one step. The lock is taken `launched: false` (`resume`: the same start's,
 * already held) and loses the mark once the row is written, before tmux is asked: a crash past that leaves a stale
 * lock, never a second conductor.
 * @param {{ file: string, held: string, resume: { startedAt?: string } | null, n: number, move: () => { status: number | null, stdout?: string, stderr?: string, error?: string | null }, lineNow: () => string | null, report: (text: string) => string }} o
 * @returns {{ go: boolean, notes: string[], line?: string }}
 */
export function lockedMove({ file, held, resume, n, move, lineNow, report }) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, held.replace(/}\n$/, ',"launched":false}\n'), resume ? {} : { flag: 'wx' });
  } catch (error) {
    const e = /** @type {NodeJS.ErrnoException} */ (error);
    return { go: false, notes: [], line: `not started: the lock could not be taken (${e.code === 'EEXIST' ? 'it is held' : e.message})` };
  }
  const moved = startMove(move(), lineNow, n);
  if (moved.release) fs.rmSync(file, { force: true });
  if (!moved.go) return { ...moved, line: moved.report && !resume ? `${moved.line}; ${report(moved.report)}` : moved.line };
  fs.writeFileSync(file, held);
  return { go: true, notes: [...(resume ? [`the start of ${resume.startedAt} finished once its running row was written`] : []), ...moved.notes] };
}

/** #1336: the warning a stale local copy of the index earns, or null. @param {{ journal?: { stale?: boolean, synced_at?: string | null, why?: string | null } | null } | null} index */
export const staleNote = (index) => staleText(index?.journal);
/** @param {{ stale?: boolean, synced_at?: string | null, why?: string | null } | null | undefined} journal */
const staleText = (journal) => (journal?.stale ? `the journal's trains were read from a stale local copy (${journal.why ?? `synced ${journal.synced_at ?? 'never'}`}): a train's state may be behind` : null);

/** With no board, a train whose State line is ahead of its journal row, or has none, gets one row from its line. */
export function journalLines(trains, arrivals, { post, write }) {
  const warnings = [];
  const rows = [];
  const ahead = (t) => t.boardState == null || STATES.indexOf(t.state) > STATES.indexOf(t.boardState);
  for (const t of trains.filter((x) => x.stateFrom === 'line' && ahead(x) && !arrivals.includes(x.number))) {
    if (!post) {
      warnings.push(`${label(t)}: its State line says ${t.state}, but the journal's trains say ${t.boardState ?? 'nothing'} (--post records its line)`);
      continue;
    }
    rows.push(journalState(t.number, t.state, { ...t, state: t.boardState }, { write }));
    warnings.push(`${label(t)}: the journal's trains said ${t.boardState ?? 'nothing'}; a row from its line, ${t.state}, is written`);
  }
  return { warnings, rows };
}
