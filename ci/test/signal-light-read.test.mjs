// @ts-check
// #2216: the signal reads every train through REST, page by page: GitHub refused the one GraphQL query of them all.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../../lib/config.mjs';
import { FIELDS, readAll, signal, UNREADABLE } from '../../train/signal.mjs';
import { restOf, restTrains } from './fixtures/rest-trains.mjs';

const BOARD = 'PVT_kwDOexampleboard2';
const GO = "## Before the start: the owner's go\n\n- [x] **Authority** as below.\n- [x] **The cars:** linked.";
/** @param {{ kind?: string, version: string, state?: string, name?: string }} o */
const head = ({ kind, version, state, name = 'Train' }) => [kind ? `**Kind:** ${kind}` : '', `**Short name:** ${name}`, `**Version:** ${version}`, state ? `**State:** ${state}` : '', '', GO].join('\n');

/**
 * An issue in the shape the fixtures write: its item on the board with these values, unless `item` is false.
 * @param {number} number @param {string} body
 * @param {{ state?: string, fields?: Record<string, string>, cars?: number[], title?: string, item?: boolean, repo?: string }} [o]
 */
const issue = (number, body, { state = 'OPEN', fields = {}, cars = [], title = `Autopilot train: #${number}`, item = true, repo = config().repo } = {}) => ({
  id: `I_${number}`,
  number,
  title,
  state,
  body,
  repository: { nameWithOwner: repo },
  projectItems: { nodes: item ? [{ id: `item-${number}`, project: { id: BOARD }, fieldValues: { nodes: Object.entries(fields).map(([name, v]) => ({ name: v, ...(name === 'Status' ? { updatedAt: '2026-12-08T10:00:00Z' } : {}), field: { id: FIELDS[name], name } })) } }] : [] },
  subIssues: { nodes: cars.map((n) => ({ number: n, state: n % 2 ? 'CLOSED' : 'OPEN' })) },
});

/**
 * A GitHub that answers REST alone: a GraphQL query fails the test; `fail` makes the matching URL's read fail.
 * @param {Parameters<typeof restTrains>[0]} w @param {{ fail?: RegExp }} [o]
 */
function world(w, { fail } = {}) {
  /** @type {string[]} */
  const urls = [];
  const rest = restTrains({ boardNode: BOARD, asked: urls, ...w });
  /** @param {string[]} args */
  const gh = (args) => {
    if (args.includes('graphql')) assert.fail(`a GraphQL query: ${args.join(' ').slice(0, 120)}`);
    const url = String(args.find((a, i) => i > 0 && !String(a).startsWith('-')));
    if (fail?.test(url)) throw Object.assign(new Error(`Command failed: gh api ${url}\nHTTP 502: Bad Gateway`), { status: 1 });
    const answer = rest(args);
    if (answer == null) assert.fail(`unexpected gh ${args.join(' ').slice(0, 160)}`);
    return answer;
  };
  return { gh, urls, paths: () => urls.map((u) => u.split('?')[0]) };
}

const READY = issue(708, head({ kind: 'cart', version: '0.5.3', state: 'ready', name: 'Cart' }), { fields: { 'Train state': 'ready', Status: 'Todo', Version: '0.5.3' }, cars: [458, 459] });
const CLOSED = issue(504, head({ version: '0.5.1', name: 'Watchlist' }), { state: 'CLOSED', fields: { 'Train state': 'closed', Status: 'Done', Version: '0.5.1' }, cars: [500] });

test('[2216-d83ff0] the read of all trains makes no GraphQL query: the board, the searches, the blockers and the sub-issues come from REST', () => {
  const pr = { number: 951, pull_request: { url: 'https://api.github.com/repos/x/pulls/951' } };
  const w = world({ board: [READY, CLOSED], open: [READY], closed: [CLOSED], blockers: [{ number: 950 }, pr] });
  const r = readAll({ gh: w.gh, board: BOARD });
  const own = `${config().repoOwner}/projectsV2/${config().boardNumber}`;
  assert.deepEqual(w.paths(), [`users/${config().repoOwner}`, `users/${own}/fields`, `users/${own}/items`, 'search/issues', 'search/issues', `repos/${config().repo}/issues`, `repos/${config().repo}/issues/708/sub_issues`]);
  assert.deepEqual(r.blockers, [{ number: 950 }], 'a pull request labelled blocks-trains is no blocker');
  assert.deepEqual(r.trains.map((t) => [t.number, t.state, t.cars]), [[708, 'ready', [{ number: 458, open: true }, { number: 459, open: false }]], [504, 'closed', []]], "the sub-issues of the vehicles the signal counts; a closed train's are never read");
});

test('[2216-1a366c] the board\'s vehicles come from the Projects REST items, `q=has:train-state` with their fields, every page, on a user\'s and an organisation\'s board', () => {
  for (const [type, root] of [['User', 'users'], ['Organization', 'orgs']]) {
    const w = world({ board: [READY], type });
    const r = readAll({ gh: w.gh, board: BOARD });
    const items = w.urls.find((u) => u.includes('/items?'));
    assert.equal(items, `${root}/${config().repoOwner}/projectsV2/${config().boardNumber}/items?q=has:train-state&fields=9100,9101,9102,9103,9104&per_page=100`, type);
    assert.deepEqual(r.trains.map((t) => [t.number, t.boardState, t.status, t.statusSince, t.version, t.itemId]), [[708, 'ready', 'Todo', '2026-12-08T10:00:00Z', '0.5.3', 'item-708']], type);
  }

  // Another board: its own REST ids, "Train state" renamed but its node id kept, the Status found by its name; two pages.
  const fields = [
    { id: 71, node_id: 'PVTF_title', name: 'Title' },
    { id: 72, node_id: FIELDS['Train state'], name: 'Zug Zustand' },
    { id: 73, node_id: 'PVTSSF_another_status', name: 'Status' },
    { id: 74, node_id: 'PVTF_another_version', name: 'Version' },
  ];
  const item = (/** @type {number} */ n, /** @type {string} */ state) => ({ node_id: `PVTI_${n}`, content_type: 'Issue', updated_at: '2026-12-08T11:00:00Z', content: restOf(issue(n, head({ version: `0.5.${n - 700}` }))), fields: [{ id: 72, name: 'Zug Zustand', value: { name: { raw: state } } }, { id: 73, name: 'Status', value: { name: { raw: 'In Progress' } } }, { id: 74, name: 'Version', value: { raw: `0.5.${n - 700}` } }] });
  /** @type {string[][]} */
  const asked = [];
  const empty = restTrains({});
  /** @param {string[]} args */
  const gh = (args) => {
    asked.push(args);
    const url = String(args.at(-1));
    if (url.includes('/fields?')) return JSON.stringify([fields.slice(0, 2), fields.slice(2)]);
    if (url.includes('/items?')) return JSON.stringify([[item(707, 'running')], [item(709, 'draft')]]);
    return empty(args) ?? assert.fail(`unexpected gh ${args.join(' ')}`);
  };
  const r = readAll({ gh, board: BOARD });
  const items = asked.find((a) => String(a.at(-1)).includes('/items?'));
  assert.deepEqual(items?.slice(0, 3), ['api', '--paginate', '--slurp'], 'every page');
  assert.match(String(items?.at(-1)), /\/items\?q=has:zug-zustand&fields=72,73,74&per_page=100$/);
  assert.deepEqual(r.trains.map((t) => [t.number, t.state, t.stateFrom, t.status, t.version, t.itemId]), [[707, 'running', 'board', 'In Progress', '0.5.7', 'PVTI_707'], [709, 'draft', 'board', 'In Progress', '0.5.9', 'PVTI_709']]);
});

test('[2216-f2a9d2] readAll returns the same trains, states, items and warnings as before', () => {
  const B707 = head({ version: '0.5.2', state: 'running', name: 'Train Ops' });
  const running = issue(707, B707, { state: 'CLOSED', fields: { Status: 'Done', Version: '0.5.2' } });
  // Ready by its line, on the board with no Train state and a Status In Progress: started, held, said loudly.
  const held = issue(710, head({ kind: 'cart', version: '0.5.4', state: 'ready', name: 'Held' }), { fields: { Status: 'In Progress', Version: '0.5.4' }, cars: [720] });
  const template = issue(492, 'An issue template, with no State line.', { state: 'CLOSED', item: false });
  const theirs = issue(708, head({ version: '9.9.9', state: 'running' }), { fields: { 'Train state': 'running' }, repo: 'other-owner/other-repo' });
  const w = world({ board: [CLOSED, READY, theirs], items: [CLOSED, READY, theirs, running, held], open: [READY, held], closed: [CLOSED, running, template] });
  const r = readAll({ gh: w.gh, board: BOARD });
  const said = r.trains.map((t) => [t.number, t.state, t.stateFrom, t.boardState, t.foundBy, t.open, t.kind, t.version, t.status, t.itemId, t.cars.length]);
  assert.deepEqual(said, [
    [504, 'closed', 'board', 'closed', 'board', false, 'standard', '0.5.1', 'Done', 'item-504', 0],
    [708, 'ready', 'line', 'ready', 'board', true, 'cart', '0.5.3', 'Todo', 'item-708', 2],
    [710, 'ready', 'line', null, 'title', true, 'cart', '0.5.4', 'In Progress', 'item-710', 1],
    [707, 'running', 'line', null, 'title', false, 'standard', '0.5.2', 'Done', 'item-707', 0],
  ]);
  assert.deepEqual([r.cut, r.whole], [null, true]);
  assert.ok(w.urls.some((u) => /\/items\?q=Autopilot&fields=/.test(u)), "the title's vehicles' items, Train state or not");

  const s = signal({ trains: r.trains, comments: () => [], tails: () => [], issues: () => ({}), gate: () => ({ go: true, text: 'GO' }) });
  assert.equal(s.outcome, 'red');
  assert.match(s.line, /#710 \(Held 0\.5\.4\) says ready, but its board Status is In Progress: it has started/);
  assert.match(s.line, /#707 \(Train Ops 0\.5\.2\) is running \(released, but no comment opens with `## Retrospective` yet/);
  assert.ok(s.notes.some((n) => n.startsWith('!! #710 (Held 0.5.4) is ready') && n.includes('its board "Train state" is unset')), s.notes.join('\n'));
});

test('[2216-f2a9d2] the closed title search reads its newest 50 alone, in one request never paginated, and a full page is not whole', () => {
  // Newest first, as GitHub sorts by update: 50 closed reports, then an old train whose line still says running.
  const recent = Array.from({ length: 50 }, (_, i) => issue(6000 + i, 'A closed report, no State line.', { state: 'CLOSED', item: false }));
  const old = issue(300, head({ version: '0.1.0', state: 'running', name: 'Old' }), { state: 'CLOSED', item: false });
  /** @type {string[][]} */
  const asked = [];
  const rest = restTrains({ board: [READY], open: [READY], closed: [...recent, old] });
  const gh = (/** @type {string[]} */ args) => (asked.push(args), rest(args) ?? assert.fail(`unexpected gh ${args.join(' ')}`));
  const full = readAll({ gh, board: BOARD });
  assert.deepEqual(full.trains.map((t) => t.number), [708], 'the old train past the newest 50 is never read');
  assert.equal(full.whole, false, 'a full closed page: a train may be past it');
  const closedReads = asked.filter((a) => a.some((x) => String(x).startsWith('search/issues?') && String(x).includes('is%3Aclosed')));
  assert.deepEqual(closedReads.map((a) => [a.length, a.includes('--paginate'), new URLSearchParams(String(a[1]).split('?')[1]).get('per_page')]), [[2, false, '50']], 'one request, no --paginate');

  const room = readAll({ gh: world({ board: [READY], open: [READY], closed: recent.slice(1) }).gh, board: BOARD });
  assert.equal(room.whole, true, 'a closed page with room is whole');
  // With no board, the same bounded closed search.
  const none = readAll({ gh: world({ open: [], closed: [...recent, old] }).gh, board: null, read: journal([]) });
  assert.deepEqual([none.trains.length, none.whole], [0, false]);
});

test('[2216-9d86fe] a failed page makes the signal unreadable, never drops a train', () => {
  const w = { board: [READY, CLOSED], open: [READY], closed: [CLOSED] };
  for (const fail of [/\/fields\?/, /\/items\?/, /^search\/issues\?q=[^&]*is%3Aopen/, /^search\/issues\?q=[^&]*is%3Aclosed/, /labels=blocks-trains/, /\/sub_issues\?/, /^users\/[^/]+$/]) {
    assert.throws(() => readAll({ gh: world(w, { fail }).gh, board: BOARD }), /HTTP 502/, String(fail));
  }
  // A page GitHub answered, but in part: incomplete, or short of its count (the search's 1,000-result cap among them).
  assert.throws(() => readAll({ gh: world({ ...w, incomplete: { open: true } }).gh, board: BOARD }), /is:open in:title "Autopilot" was read only in part \(1 of 1, its results incomplete\)/);
  assert.throws(() => readAll({ gh: world({ ...w, count: { open: 1200 } }).gh, board: BOARD }), /is:open in:title "Autopilot" was read only in part \(1 of 1200\)/);
  assert.throws(() => readAll({ gh: world({ ...w, incomplete: { closed: true } }).gh, board: BOARD }), /is:closed in:title "Autopilot" sort:updated-desc was read only in part \(its results incomplete\)/);
  const noCount = (/** @type {string[]} */ args) => (String(args.at(-1)).startsWith('search/') ? JSON.stringify([{ incomplete_results: false, items: [] }]) : world(w).gh(args));
  assert.throws(() => readAll({ gh: noCount, board: BOARD }), /read only in part \(0 of no count\)/);
  const noPages = (/** @type {string[]} */ args) => (String(args.at(-1)).includes('/items?') ? '{"message":"Bad credentials"}' : world(w).gh(args));
  assert.throws(() => readAll({ gh: noPages, board: BOARD }), /GitHub answered users\/\S+\/items with no pages/);
});

/** The journal's index, a stand-in. @param {Record<string, any>[]} trains */
const journal = (trains) => (/** @type {string} */ sql) => (sql.includes('.trains_latest`') ? trains : []);
/** @param {number} train @param {string} state @param {string} version */
const row = (train, state, version) => ({ train_issue: String(train), state, state_at: '2026-12-01T10:00:00Z', kind: 'standard', short_name: `#${train}`, version });

test('[2216-e9f574] journalTrains reads through REST the same way, with no board', () => {
  const next = issue(9800, head({ version: '0.7.20', state: 'ready', name: 'Next' }), { item: false, cars: [9802] });
  // An index train no title search finds is read by its number.
  const before = issue(9707, head({ version: '0.7.19', state: 'arrived', name: 'Before' }), { state: 'CLOSED', item: false, title: 'Release 0.7.19' });
  const titled = issue(9900, head({ version: '0.7.21', state: 'draft', name: 'Titled' }), { item: false });
  const pr = { number: 951, pull_request: { url: 'https://api.github.com/repos/x/pulls/951' } };
  const w = world({ open: [next, titled], issues: [next, before, titled], blockers: [{ number: 950 }, pr] });
  const r = readAll({ gh: w.gh, board: null, read: journal([row(9800, 'ready', '0.7.20'), row(9707, 'arrived', '0.7.19')]) });
  assert.deepEqual(r.trains.map((t) => [t.number, t.state, t.foundBy, t.cars.length]), [[9800, 'ready', 'journal', 1], [9707, 'arrived', 'journal', 0], [9900, 'draft', 'title', 0]]);
  assert.deepEqual(r.blockers, [{ number: 950 }], 'a pull request labelled blocks-trains is no blocker here either');
  assert.ok(!w.urls.some((u) => /projectsV2|^users\//.test(u)), 'no board read');
  assert.deepEqual(w.paths().filter((p) => p === 'search/issues').length, 2, 'the open and the closed searches apart');
  assert.ok(w.paths().includes(`repos/${config().repo}/issues/9707`));
  assert.throws(() => readAll({ gh: world({ open: [next] }, { fail: /labels=blocks-trains/ }).gh, board: null, read: journal([row(9800, 'ready', '0.7.20')]) }), /HTTP 502/);
});

test('[2216-37e959] a CLOSED issue indexed as closed whose State says running, or an invalid word, reads as its body says', () => {
  const running = issue(707, head({ version: '0.5.2', state: 'running' }), { state: 'CLOSED', fields: { 'Train state': 'closed', Version: '0.5.2' } });
  const paused = issue(706, head({ version: '0.5.1', state: 'paused (Owner, 2026-12-08)' }), { state: 'CLOSED', fields: { 'Train state': 'closed', Version: '0.5.1' } });
  const board = readAll({ gh: world({ board: [running, paused], closed: [running, paused] }).gh, board: BOARD }).trains;
  assert.deepEqual(board.map((t) => [t.number, t.open, t.boardState, t.state]), [[707, false, 'closed', 'running'], [706, false, 'closed', UNREADABLE]]);

  const plain = (/** @type {any} */ i) => ({ ...i, projectItems: { nodes: [] } });
  const indexed = readAll({ gh: world({ closed: [plain(running), plain(paused)] }).gh, board: null, read: journal([row(707, 'closed', '0.5.2'), row(706, 'closed', '0.5.1')]) }).trains;
  assert.deepEqual(indexed.map((t) => [t.number, t.open, t.boardState, t.state]), [[707, false, 'closed', 'running'], [706, false, 'closed', UNREADABLE]]);
});

test('[2216-dc5178] a closed Ambulance before another Ambulance still holds it without the override', () => {
  // Its kind is on its body alone: a closed vehicle's body is read too.
  const last = issue(960, head({ kind: 'ambulance', version: '0.5.10', name: 'Ambulance #9' }), { state: 'CLOSED', fields: { 'Train state': 'closed', Status: 'Done', Version: '0.5.10' } });
  const next = issue(970, head({ kind: 'ambulance', version: '0.5.11', state: 'ready', name: 'Ambulance #10' }), { fields: { 'Train state': 'ready', Status: 'Todo', Version: '0.5.11' }, cars: [972] });
  const { trains } = readAll({ gh: world({ board: [last, next], closed: [last], open: [next] }).gh, board: BOARD });
  assert.deepEqual(trains.map((t) => [t.number, t.state, t.kind]), [[960, 'closed', 'ambulance'], [970, 'ready', 'ambulance']]);
  const s = signal({ trains, comments: () => [], tails: () => [], issues: () => ({}), gate: () => ({ go: true, text: 'GO' }) });
  assert.equal(s.outcome, 'red');
  assert.match(s.line, /the last train to run, #960 \(Ambulance #9 0\.5\.10\), was an Ambulance: tick "Ambulance after Ambulance: yes" on #970/);
});
