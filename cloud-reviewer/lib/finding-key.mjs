// @ts-check
// #1584: file, claim and the code at the place are evidence, never the identity: the key is the first report's, saved and
// reused; only a verifier's link joins or parts, and only a verdict naming its verifier and head moves a status.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';

import { LETTERS } from '../../lib/reviewers.mjs';
import { carColumn } from '../../lib/car-issue.mjs';
import { couldBeAuthor, fileOf, lineOf, placed, WINDOW } from './report-findings.mjs';
import { sameText, scrubPosted } from './scrub.mjs';

export { noveltyOf } from './ladder.mjs';

/** @typedef {{ where?: string, title?: string, anchor?: string, model?: string, key?: string, [k: string]: any }} Saved */
/** @typedef {{ f: Saved, id: string, round: number, head: string, ref: string, label: string, pr: number, key?: string }} Report */
/** @typedef {{ from: string, to: string, verdict: 'same' | 'apart', by: any, head: string, at: string, merged?: string[], owners?: Record<string, string[]> }} Link */

const SAME = 0.5;
const NEAR = 0.75;
const MAYBE = 0.2;
const SHA = /^[0-9a-f]{40}$/;
const STOP = new Set('a an and are as at be but by can could does for from has have if in into is it its may might no not of on or so than that the then this to was when which while will with'.split(' '));
const stem = (/** @type {string} */ w) => (w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, '') : w);

/** @param {unknown} title */
export const claimOf = (title) => [...new Set(String(title ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)).map(stem))];

/** @param {string[]} a @param {string[]} b */
export const likeness = (a, b) => (a.length + b.length ? (2 * a.filter((w) => b.includes(w)).length) / (a.length + b.length) : 0);

/** @param {string} head @param {string} file @returns {string[] | null} */
function gitLines(head, file) {
  try {
    return execFileSync('git', ['show', `${head}:${file}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).split('\n');
  } catch {
    return null;
  }
}

function cachedReader(read = gitLines) {
  /** @type {Map<string, string[] | null>} */
  const seen = new Map();
  return (/** @type {string} */ head, /** @type {string} */ file) => {
    const key = `${head}:${file}`;
    if (!seen.has(key)) seen.set(key, read(head, file));
    return seen.get(key) ?? null;
  };
}

/** The line and the two beside it, hashed: lines inserted above move nothing. */
export function anchorOf(/** @type {string | undefined} */ where, /** @type {string} */ head, read = gitLines) {
  if (!placed(where) || !SHA.test(String(head))) return null;
  const at = lineOf(where) - 1;
  const lines = read(head, fileOf(where)) ?? [];
  const near = lines.slice(Math.max(0, at - 1), at + 2).map((l) => l.replace(/\s+/g, ' ').trim());
  return at < lines.length && near.join('') ? crypto.createHash('sha256').update(near.join('\n')).digest('hex').slice(0, 16) : null;
}

/** @param {Saved} r @param {Saved} f @returns {'same' | 'maybe' | 'apart'} */
export function matchOf(r, f) {
  if (!placed(r.where) || !placed(f.where) || !sameText(fileOf(r.where), fileOf(f.where))) return 'apart';
  const anchored = Boolean(r.anchor) && r.anchor === f.anchor;
  if (!anchored && Math.abs(lineOf(r.where) - lineOf(f.where)) > WINDOW) return 'apart';
  const like = likeness(claimOf(scrubPosted(r.title)), claimOf(scrubPosted(f.title)));
  if (like >= (anchored ? SAME : NEAR)) return 'same';
  return like >= MAYBE ? 'maybe' : 'apart';
}

/** `ref` is the journal's (head, finding_id), `label` the id a verdict takes at `head`. @param {any[]} rounds @param {string | null} head @param {number} pr @returns {Report[]} */
function reportsOf(rounds, head, pr) {
  return rounds.flatMap((round, i) =>
    [...(round.findings ?? []).map((/** @type {Saved} */ f) => ({ f, id: f.id })), ...(round.lateFindings ?? []).map((/** @type {Saved} */ f) => ({ f, id: `R${i + 1}${f.id}` })), ...(round.known ?? []).map((/** @type {Saved} */ f) => ({ f, id: f.id }))].map(({ f, id }) => ({
      f,
      id,
      round: i,
      head: round.head,
      ref: `${round.head}:${id}`,
      label: round.head === head || id.startsWith('R') ? id : `R${i + 1}${id}`,
      pr,
    })),
  );
}

const linked = (/** @type {Link[]} */ links, /** @type {string} */ a, /** @type {string} */ b, /** @type {string} */ verdict) => links.some((l) => l.verdict === verdict && ((l.from === a && l.to === b) || (l.from === b && l.to === a)));
const RANK = ['apart', 'maybe', 'same'];

/** @param {Report} r @param {Report[]} members @param {Link[]} links */
function matchGroup(r, members, links) {
  if (members.some((m) => (m.head === r.head && m.f.model === r.f.model) || linked(links, m.ref, r.ref, 'apart'))) return 'apart';
  return members.map((m) => matchOf(r.f, m.f)).reduce((a, b) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a), 'apart');
}

/** @param {string} text */
export const keyOfText = (text) => `F${crypto.createHash('sha256').update(text).digest('hex').slice(0, 15)}`;

/** The claim and place are in it: an id a rerun reuses for another defect is another key. @param {Report} r */
const newKey = (r) => keyOfText(`${r.pr}:${r.ref}:${r.f.title}:${r.f.where}`);

/** A saved key wins over the evidence unless an `apart` link parts it; each `same` link then merges both whole keys, the earlier kept. @param {Report[]} reports @param {Link[]} [links] */
function assignKeys(reports, links = []) {
  /** @type {Map<string, Report[]>} */
  const groups = new Map();
  /** @type {{ r: Report, keys: string[] }[]} */
  const open = [];
  for (const r of reports) {
    const seen = [...groups].map(([key, members]) => ({ key, match: matchGroup(r, members, links) }));
    const parted = Boolean(r.f.key) && (groups.get(String(r.f.key)) ?? []).some((m) => linked(links, m.ref, r.ref, 'apart'));
    const same = seen.filter((s) => s.match === 'same');
    const key = r.f.key && !parted ? String(r.f.key) : same.length === 1 ? same[0].key : newKey(r);
    r.key = key;
    groups.set(key, [...(groups.get(key) ?? []), r]);
    const near = seen.filter((s) => s.match !== 'apart').map((s) => s.key);
    if (near.length && !near.includes(key)) open.push({ r, keys: near });
  }
  const find = mergeLinked(reports, links);
  for (const r of reports) r.key = find(String(r.key));
  const label = (/** @type {string} */ key) => reports.find((x) => x.key === find(key))?.label ?? key;
  return { pending: open.filter((p) => !p.keys.map(find).includes(String(p.r.key))).map((p) => ({ label: p.r.label, with: p.keys.map(label) })) };
}

/** Union of the keys each `same` link names, never across an `apart` link; a key merged away is kept on its link. @param {Report[]} reports @param {Link[]} links */
function mergeLinked(reports, links) {
  /** @type {Map<string, string>} */
  const into = new Map();
  const find = (/** @type {string} */ k) => (into.has(k) ? find(String(into.get(k))) : k);
  const keyOf = (/** @type {string} */ ref) => find(String(reports.find((r) => r.ref === ref)?.key));
  const first = (/** @type {string} */ k) => reports.findIndex((r) => find(String(r.key)) === k);
  const known = (/** @type {Link} */ l) => [l.from, l.to].every((ref) => reports.some((r) => r.ref === ref));
  const pair = (/** @type {string} */ a, /** @type {string} */ b) => [a, b].sort().join();
  const parts = (/** @type {string} */ a, /** @type {string} */ b) => links.some((l) => l.verdict === 'apart' && known(l) && pair(keyOf(l.from), keyOf(l.to)) === pair(a, b));
  for (const l of links.filter((x) => x.verdict === 'same' && known(x))) {
    const [a, b] = [keyOf(l.from), keyOf(l.to)];
    if (a === b || parts(a, b)) continue;
    const [keep, gone] = first(a) <= first(b) ? [a, b] : [b, a];
    l.owners = { ...l.owners, [gone]: reports.filter((r) => find(String(r.key)) === gone).map((r) => r.ref) };
    into.set(gone, keep);
    l.merged = [...new Set([...(l.merged ?? []), gone])];
  }
  return find;
}

const LINK = new RegExp(`^((?:R\\d+)?[${LETTERS}][DSK]?\\d+)=(same|apart):((?:R\\d+)?[${LETTERS}][DSK]?\\d+)$`);
/** @param {unknown} arg */
const isLink = (arg) => LINK.test(String(arg));
export const notLink = (/** @type {unknown} */ arg) => !isLink(arg);

function takeLinks(/** @type {string[]} */ args, /** @type {{ reports: Report[], rounds: any[], head: string, by: any, authors: any[], at: string }} */ { reports, rounds, head, by, authors, at }) {
  for (const arg of args) {
    const [, from, verdict, to] = /** @type {RegExpExecArray} */ (LINK.exec(arg));
    const [a, b] = [from, to].map((label) => reports.find((r) => r.label === label));
    if (!a || !b) throw new Error(`${a ? to : from} is no report of this car's rounds, so ${arg} links nothing`);
    if (!authors.length) throw new Error(`${arg}: the car's authors are not recorded, so no link is known to come from a session that did not write it (#1720): nothing recorded; record its developer (execution-identity.mjs --author, with the car's issue)`);
    if (couldBeAuthor(authors, by)) throw new Error(`${arg}: a link is a verifier's, and this session names none or could be the car's author (#1574): nothing recorded`);
    for (const round of rounds) if (round.links) round.links = round.links.filter((/** @type {Link} */ l) => [l.from, l.to].sort().join() !== [a.ref, b.ref].sort().join());
    const round = rounds[a.round];
    round.links = [...(round.links ?? []), { from: a.ref, to: b.ref, verdict, by, head, at }];
  }
}

/** A late rerun's own findings it replaces, whose keys its rows take. @param {any} round @param {string} model @returns {Saved[]} */
export const ofModel = (round, model) => [...(round.findings ?? []), ...(round.known ?? [])].filter((f) => f.model === model);

/** @param {Saved[] | undefined} before @param {Saved[]} after */
export function withSaved(before, after) {
  for (const f of after) {
    const was = (before ?? []).find((x) => x.model === f.model && sameText(x.title, f.title) && sameText(x.where, f.where));
    if (was?.key) Object.assign(f, { key: was.key, ...(was.anchor ? { anchor: was.anchor } : {}) });
  }
  return after;
}

/** #1598, #1720: the authors given, else the ones the rounds carry, so a host with no authors file keeps an author's link and verdict out too. @param {any[] | null} authors @param {any[]} rounds */
export const writersOf = (authors, rounds) => (authors?.length ? authors : rounds.flatMap((r) => r.authors ?? []));

/** #1720: a merge whose link reads as none now goes back: the group's earliest report keeps the key, a key the link merged away returns to the reports that carried it (by its own key, for a link saved before `owners`), the rest are matched again. @param {Report[]} reports @param {Link[]} dropped */
function unmerge(reports, dropped) {
  for (const l of dropped.filter((x) => x.verdict === 'same' && x.merged?.length)) {
    const [a, b] = [l.from, l.to].map((ref) => reports.find((r) => r.ref === ref));
    if (!a?.f.key || a.f.key !== b?.f.key) continue;
    const ownerOf = (/** @type {Report} */ r) => Object.keys(l.owners ?? {}).find((gone) => l.owners?.[gone].includes(r.ref)) ?? (l.merged?.includes(newKey(r)) ? newKey(r) : undefined);
    for (const r of reports.filter((x) => x.f.key === a.f.key).slice(1)) r.f.key = ownerOf(r);
  }
}

/**
 * Mutates `rounds`: the head's rebuilt round takes its saved copy's keys and links from `own`.
 * @param {{ pr: number, rounds: any[], own?: any, args?: string[], head: string, by?: any, authors?: any[] | null, at: string, read?: (head: string, file: string) => string[] | null }} o
 */
export function keyRounds({ pr, rounds, own = null, args = [], head, by = null, authors = null, at, read = cachedReader() }) {
  const mine = rounds.find((r) => r.head === own?.head && r !== own);
  if (mine) Object.assign(mine, { findings: withSaved(own.findings, mine.findings ?? []), known: withSaved(own.known, mine.known ?? []), ...(own.links ? { links: own.links } : {}), ...(own.authors && !mine.authors ? { authors: own.authors } : {}) });
  const reports = reportsOf(rounds, head, pr);
  const writers = writersOf(authors, rounds);
  takeLinks(args.filter(isLink), { reports, rounds, head, by, authors: writers, at });
  const before = JSON.stringify(reports.map((r) => [r.f.key, r.f.anchor]));
  for (const r of reports.filter((x) => !x.f.anchor)) {
    const anchor = anchorOf(r.f.where, r.head, read);
    if (anchor) r.f.anchor = anchor;
  }
  const all = rounds.flatMap((r) => r.links ?? []);
  const links = all.filter((/** @type {Link} */ l) => !couldBeAuthor(writers, l.by));
  unmerge(reports, all.filter((l) => !links.includes(l)));
  const { pending } = assignKeys(reports, links);
  for (const r of reports) r.f.key = r.key;
  const { rows: statuses, unverified } = statusRows({ pr, rounds, head, recordedAt: at, authors });
  return { reports: reports.length, keys: new Set(reports.map((r) => r.key)).size, pending, unverified, statuses, unread: reports.filter((r) => placed(r.f.where) && !r.f.anchor).map((r) => r.label), changed: args.some(isLink) || JSON.stringify(reports.map((r) => [r.f.key, r.f.anchor])) !== before };
}

/** @param {ReturnType<typeof keyRounds>} o */
export function identityLine({ reports, keys, pending, unverified, unread }) {
  if (!reports) return '';
  const waits = pending.map((p) => `${p.label} ~ ${p.with.join(', ')}`).join('; ');
  return [
    `**Findings by identity** (#1584): ${reports} report${reports === 1 ? '' : 's'}, ${keys} finding${keys === 1 ? '' : 's'}.`,
    pending.length ? ` Kept apart until a verifier links them: ${waits} (\`--verdict ${pending[0].label}=same:${pending[0].with[0]}\`, or \`=apart:\`).` : '',
    unverified.length ? ` A status waits for a verifier: ${unverified.join(', ')} (its newest verdict names none, no head, or a session that could be the car's author).` : '',
    unread.length ? ` The code at ${unread.join(', ')} was not read here: matched by file and line alone.` : '',
  ].join('');
}

const STATUS_RANK = { other: 0, false: 1, known: 2, open: 3, fixed: 4 };
const OTHER = ['design', 'test', 'unchecked'];
const statusOf = (/** @type {Saved} */ f) => (OTHER.includes(f.verdict) ? 'other' : f.verdict === 'false' ? 'false' : f.verdict !== 'real' ? null : f.kind === 'known' || f.severity === 'P3' ? 'known' : 'open');

/** A fix at a head no round reviewed sits after the rounds saved before it, before the ones after. @param {any} fix @param {any[]} rounds */
const fixOrder = (fix, rounds) => (rounds.some((x) => x.head === fix.head) ? rounds.findIndex((x) => x.head === fix.head) : rounds.filter((x) => !x.recordedAt || !fix.at || x.recordedAt <= fix.at).length - 0.5);

/** @param {Report} r @param {any[]} rounds */
function eventsOf(r, rounds) {
  const status = statusOf(r.f);
  const fix = r.f.fixed;
  return [...(status ? [{ r, status, order: r.round, by: r.f.by, head: r.head }] : []), ...(fix ? [{ r, status: 'fixed', order: fixOrder(fix, rounds), by: fix.by, head: fix.head }] : [])];
}

/** Each key a verifier's `same` link merged away, closed as `merged` into the key its reports carry now; a key a report still carries is open (#1720). @param {Report[]} reports @param {any[]} rounds @param {any[]} authors */
function mergedRows(reports, rounds, authors) {
  const carried = new Set(reports.map((r) => String(r.f.key)));
  return rounds
    .flatMap((x) => x.links ?? [])
    .filter((/** @type {Link} */ l) => l.merged?.length && !couldBeAuthor(authors, l.by))
    .flatMap((/** @type {Link} */ l) => {
      const from = reports.find((r) => r.ref === l.from);
      return from ? (l.merged ?? []).filter((gone) => !carried.has(gone)).map((gone) => ({ finding_key: gone, status: 'merged', into_key: String(from.f.key), head: l.head, report_head: from.head, finding_id: from.id, by: l.by })) : [];
    });
}

/**
 * A key's status is its newest event a non-author verifier gave at a named head; a newer one without is `unverified`.
 * @param {{ pr: number, car?: number | null, rounds: any[], head?: string | null, recordedAt: string, source?: string, authors?: any[] | null }} o
 */
export function statusRows({ pr, car = null, rounds, head = null, recordedAt, source = 'car-report', authors = null }) {
  const writers = writersOf(authors, rounds);
  const reports = reportsOf(rounds, head, pr);
  /** @type {Map<string, ReturnType<typeof eventsOf>>} */
  const byKey = new Map();
  for (const r of reports.filter((x) => x.f.key)) byKey.set(String(r.f.key), [...(byKey.get(String(r.f.key)) ?? []), ...eventsOf(r, rounds)]);
  const set = [];
  const unverified = [];
  for (const [key, events] of byKey) {
    events.sort((a, b) => b.order - a.order || STATUS_RANK[b.status] - STATUS_RANK[a.status]);
    const newest = events.find((e) => SHA.test(String(e.head)) && !couldBeAuthor(writers, e.by));
    if (events[0] && events[0] !== newest) unverified.push(events[0].r.label);
    if (newest) set.push({ finding_key: key, status: newest.status, into_key: null, head: newest.head, report_head: newest.r.head, finding_id: newest.r.id, by: newest.by });
  }
  const row = (/** @type {Record<string, any>} */ { by, ...e }) => ({ ...e, recorded_at: recordedAt, source, pr, verifier: String(by.id ?? `${by.host}:${by.session}`), verifier_model: by.model ?? null, ...carColumn(car) });
  return { rows: [...set, ...mergedRows(reports, rounds, writers)].map(row), unverified };
}

/** @param {number} pr @param {any[]} rounds @param {{ recordedAt: string, source?: string, recordImpl: (tables: object) => Promise<any>, car?: number | null }} o */
export async function recordStatus(pr, rounds, { recordedAt, source = 'car-report', recordImpl, car = null }) {
  const { rows } = statusRows({ pr, car, rounds, recordedAt, source });
  return rows.length ? recordImpl({ finding_status: rows }) : null;
}
