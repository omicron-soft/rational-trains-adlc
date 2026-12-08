import { test } from 'node:test';
import assert from 'node:assert/strict';
import { badgeOf, freshLine, healthLines, keepHub, linksView, oldReading, readLinks, ribbonSvg, stagesText, trainPane, waitsOf } from '../../hooks/train-pane.mjs';
import { SAME } from '../../train/watch/trains-line.mjs';
import { hubView } from '../../hooks/ui-kit.mjs';
import { allViews } from '../../train/ops/core/model.mjs';
import { linksOf, trainArg } from '../../train/ops/train-links.mjs';
import { cardBadge, cardCars, carsBlock, carsLine, cutTo, figuresText, mergedCars, mergedColumns, mergedLine, roadText, titleRoom, trainSvg, urlsOf } from '../../hooks/train-cars.mjs';

/** A deployment's settings as lib/config.mjs answers them; a getter that throws is a value it does not have. */
const cfgOf = (owner, board) => ({
  repoOwner: owner,
  get repoUrl() {
    if (!owner) throw new Error('The repository owner is not configured (RT_REPO_OWNER)');
    return `https://github.com/${owner}/shop`;
  },
  get boardNumber() {
    return board;
  },
});

// protects: #1647 Train Guard's address is GitHub's own for each product's board, never built from the number; no board or an unreadable one says why, never a dead link
test("#1647 the adapter gives each product its own board's address, or why there is none", () => {
  const asked = [];
  const gh = (url) => (args) => (asked.push(args.join(' ')), url);
  const acme = linksOf({ cfg: cfgOf('acme', 7), board: true, deployment: 'shop', checkout: '/work/shop', train: 16, gh: gh('https://github.com/orgs/acme/projects/7') });
  const solo = linksOf({ cfg: cfgOf('ann', 2), board: true, deployment: null, checkout: '/work/solo', train: 3, gh: gh('https://github.com/users/ann/projects/2') });
  assert.deepEqual(asked, ['project view 7 --owner acme --format json --jq .url', 'project view 2 --owner ann --format json --jq .url']);
  assert.deepEqual([acme.guard, solo.guard], [{ url: 'https://github.com/orgs/acme/projects/7', why: null }, { url: 'https://github.com/users/ann/projects/2', why: null }]);
  assert.deepEqual([acme.issue.url, solo.issue.url], ['https://github.com/acme/shop/issues/16', 'https://github.com/ann/shop/issues/3']);
  assert.deepEqual([acme.attach, solo.attach, acme.deployment, solo.deployment], ['tmux -L rt-trains-shop attach -t train-16', 'tmux -L rt-trains attach -t train-3', 'shop', '']);

  const off = linksOf({ cfg: cfgOf('acme', 7), board: false, deployment: 'shop', checkout: null, train: 16, gh: () => assert.fail('no board asks GitHub nothing') });
  assert.deepEqual(off.guard, { url: null, why: 'no board: RT_BOARD_NUMBER is none or unset' });
  const refused = linksOf({ cfg: cfgOf('acme', 7), board: true, deployment: 'shop', checkout: null, train: 16, gh: () => { throw new Error('HTTP 401: missing read:project'); } });
  assert.deepEqual(refused.guard, { url: null, why: "Train Guard's board 7 of acme could not be read from GitHub: HTTP 401: missing read:project" });
  assert.match(linksOf({ cfg: cfgOf('acme', 7), board: true, deployment: 'shop', checkout: null, train: 16, gh: () => 'https://evil.example/x' }).guard.why, /no board address/);
  const unset = linksOf({ cfg: cfgOf(null, 7), board: true, deployment: 'shop', checkout: null, train: 16, gh: gh('https://github.com/orgs/x/projects/7') });
  assert.deepEqual(unset.issue, { url: null, why: 'The repository owner is not configured (RT_REPO_OWNER)' });
  const idle = linksOf({ cfg: cfgOf('acme', 7), board: false, deployment: 'shop', checkout: null, train: null });
  assert.deepEqual([idle.issue.url, idle.attach, idle.attach_why], [null, null, 'no train is named']);
  assert.deepEqual([trainArg([]), trainArg(['--train', '16'])], [null, 16]);
  assert.throws(() => trainArg(['--train', '0']), /usage/);
});

const stages = (dots) => Object.entries(dots).map(([name, d]) => ({ name, dots: [...d] }));

// protects: #1647 the ribbon: a segment per step, a <title> per stage with its words escaped, only the current stage pulsing, labels only when wide; its text twin never a ?
test('#1647 the stage ribbon and its text twin', () => {
  const p = { stages: stages({ go: ['done'], 'cars <b>': ['done', 'doing', 'todo'], checks: ['unknown'] }), done: 1.5, of: 5, pct: 30, current: 'cars <b>' };
  const wide = ribbonSvg(p, 400, true);
  assert.equal((wide.match(/<rect /g) ?? []).length, 5 + 3, 'a segment per step and a hover target per stage');
  assert.equal((wide.match(/<title>/g) ?? []).length, 3);
  assert.equal((wide.match(/<animate /g) ?? []).length, 2, 'the current stage pulses, its done step does not');
  assert.ok(wide.includes('<title>cars &#60;b&#62;: 1 of 3 done, now</title>') && !wide.includes('<b>'));
  assert.ok(wide.includes('<title>checks: 0 of 1 done, some not read</title>'));
  assert.ok(wide.includes('<text ') && !ribbonSvg(p, 200, false).includes('<text '));
  assert.match(wide, /^<svg [^>]*width="400" height="40"/);
  assert.equal(stagesText(p), 'go ● · ▸ cars <b> ●◐○ · checks ·');
});

// protects: #1647 the badge says what holds the train: a stopped car or an open gate STOP before RUNNING, a go to tick, arrived
test('#1647 the badge of each state', () => {
  const run = { n: 16, state: 'running', go_all: true };
  assert.deepEqual(badgeOf(run, { gate: null }, []), ['RUNNING', 'success']);
  assert.deepEqual(badgeOf(run, { gate: { verdict: 'STOP', open: true } }, []), ['GATE FAIL', 'error']);
  assert.deepEqual(badgeOf(run, { gate: { verdict: 'STOP', open: false } }, []), ['RUNNING', 'success'], 'a STOP whose car merged since says nothing');
  assert.deepEqual(badgeOf(run, null, [{ train: 16, wait: 'refused' }]), ['CAR STOPPED', 'error']);
  assert.deepEqual(badgeOf({ n: 22, state: 'draft', go_all: false }, null, []), ['WAITS FOR YOU', 'warning']);
  assert.deepEqual(badgeOf({ n: 22, state: 'ready', go_all: true }, null, []), ['READY', 'success']);
  assert.deepEqual(badgeOf({ n: 9, state: 'arrived', go_all: true }, null, []), ['ARRIVED', 'merged']);
  const raw = { fetched_at: '2026-11-27T12:00:00Z', calls: { status: { ok: true, data: { status: { trains: [{ train: 16, state: 'running', cars: [{ car: 15, state: 'merged' }], gate: { verdict: 'STOP', car: 15, reason: 'P2', at: null } }] } } } } };
  assert.equal(allViews(raw).details[16].gate.open, false, "the core's gate: its car merged");
});

// protects: #1647 what waits: the go once, never the to-do list's or a gate's WAIT
test('#1647 what waits for the person', () => {
  const triage = [
    { id: 'w:22:2 of 2 go boxes unticked', wait: 'go', kind: 'manual', train: 22 },
    { id: 'go:22', kind: 'decision', train: 22 },
    { id: 'go:23', kind: 'decision', train: 23 },
    { id: 'w:16:WAIT', wait: 'gate', kind: 'manual', train: 16 },
    { id: 'todo-1', kind: 'todo', train: null },
  ];
  assert.deepEqual(waitsOf(triage).map((i) => i.id), ['w:22:2 of 2 go boxes unticked', 'go:23']);
});

// protects: #1647 freshness: seconds while fresh, a warning past 90 s; health always two lines
test('#1647 the freshness line and the health lines', () => {
  const at = '2026-11-27T12:00:00.000Z';
  const m = { fetched_at: at, snapshot_at: at, sources: [] };
  assert.match(freshLine(m, Date.parse(at) + 3_000).text, /^read \d\d:\d\d:\d\d · 3 s ago$/);
  const stale = freshLine(m, Date.parse(at) + 240_000);
  assert.match(stale.text, /^⚠ stale: last read \d\d:\d\d:\d\d, 4 min ago$/);
  assert.equal(stale.color, 'warning');
  assert.equal(freshLine({ fetched_at: null }, 0).text, '⚠ not read yet');
  assert.deepEqual(healthLines({ ok: true, findings: [], checked: [{ signal: 'a', ok: true }], read_at: null }).map((l) => l.text), ['✓ all quiet · checked a', "➖ not this deployment's: none"]);
});

// protects: #1647 S1 a fresh MCP answer over an old snapshot, or a failed or old journal copy, reads as old, as the band reads it, and its badge never green
test('#1647 an old snapshot is an old reading, by the band rule', () => {
  const now = Date.parse('2026-11-27T12:00:00.000Z');
  const ago = (min) => new Date(now - min * 60_000).toISOString();
  const fresh = { fetched_at: ago(0.05), snapshot_at: ago(SAME.SNAPSHOT_STALE_MIN), sources: [{ name: 'journal', ok: true, read_at: ago(1), stale: false }] };
  assert.equal(oldReading(fresh, now), false);
  assert.equal(oldReading({ ...fresh, snapshot_at: ago(SAME.SNAPSHOT_STALE_MIN + 1) }, now), true, 'the band says ⚠ old reading past the same minutes');
  assert.equal(oldReading({ ...fresh, sources: [{ name: 'journal', ok: true, stale: true }] }, now), true);
  assert.equal(oldReading({ ...fresh, sources: [{ name: 'journal', ok: false, read_at: ago(2) }] }, now), true);
  assert.equal(oldReading({ ...fresh, snapshot_at: null }, now), true);
  const said = freshLine({ ...fresh, snapshot_at: ago(50) }, now);
  assert.match(said.text, /^⚠ old reading: read \d\d:\d\d:\d\d, the snapshot written \d\d:\d\d, 50 min ago$/);
  assert.equal(said.color, 'warning');
  const raw = { fetched_at: ago(0), calls: { status: { ok: true, data: { status: { trains: [{ train: 16, state: 'running', go: 'x', cars: [] }] }, snapshot: { at: ago(50) } } } } };
  const E = new Proxy({}, { get: (_, type) => (props) => ({ type, props }) });
  const tree = trainPane({ plugin: { root: '/p' } }, E, { views: allViews(raw), cols: 100, now, error: null, hub: hubView(), links: linksView() });
  assert.ok(JSON.stringify(tree).includes('"backgroundColor":"inactive","children":" RUNNING "'), 'RUNNING greyed');
});

// protects: #1647 C1 a train's ways are never drawn under another train's name while its own are read
test("#1647 a new train drops the last one's ways before its own read", async () => {
  let release;
  const $ = { plugin: { root: '/plugin' }, ui: { invalidate: () => undefined }, process: { run: () => new Promise((r) => (release = r)) } };
  const links = { ...linksView(), train: 16, asked: true, at: 1, data: { deployment: 'shop', checkout: null, issue: { url: 'https://github.com/acme/shop/issues/16', why: null }, guard: { url: null, why: 'x' }, attach: 'tmux -L rt-trains-shop attach -t train-16', attach_why: null } };
  const reading = readLinks($, { links, hub: hubView() }, 22, 2);
  assert.deepEqual([links.train, links.data, links.reading], [22, null, true]);
  release({ exitCode: 0, stdout: JSON.stringify({ ...links, deployment: 'shop', issue: { url: 'https://github.com/acme/shop/issues/22', why: null } }) });
  await reading;
  assert.equal(links.data.issue.url, 'https://github.com/acme/shop/issues/22');
});

// protects: #1647 the ways are read once per train and hand the hub its key, the hub read once a minute; a failed read retried only after its wait, never in a loop of redraws
test('#1647 the links read once, the hub each minute', async () => {
  let answer = { deployment: 'shop', checkout: '/work/shop', issue: { url: 'u', why: null }, guard: { url: null, why: 'no board' }, attach: 'a', attach_why: null };
  const runs = [];
  const $ = {
    plugin: { root: '/plugin' },
    ui: { invalidate: () => undefined },
    process: { run: async (argv) => (runs.push(argv.slice(1).join(' ')), argv.some((a) => a.endsWith('train-links.mjs')) ? { exitCode: answer ? 0 : 2, stdout: JSON.stringify(answer) } : { exitCode: 0, stdout: '{"state":"no-hub","url":null,"why":"none"}' }) },
  };
  const links = linksView();
  const hub = hubView();
  await keepHub($, { links, hub }, 0);
  await readLinks($, { links, hub }, 16, 1000);
  await readLinks($, { links, hub }, 16, 2000);
  for (const now of [0, 30_000, 61_000]) await keepHub($, { links, hub }, now);
  assert.deepEqual(runs, ['/plugin/train/ops/train-links.mjs --train 16', '/plugin/train/ops/hub-address.mjs --deployment shop', '/plugin/train/ops/hub-address.mjs --deployment shop']);
  assert.deepEqual([hub.key, hub.checkout, hub.link.state], ['shop', '/work/shop', 'no-hub']);
  answer = null;
  runs.length = 0;
  await readLinks($, { links, hub }, null, 3000);
  await readLinks($, { links, hub }, null, 4000);
  assert.deepEqual(runs, ['/plugin/train/ops/train-links.mjs'], 'a failed read waits');
  await readLinks($, { links, hub }, null, 3000 + 5 * 60_000);
  assert.equal(runs.length, 2);
});

const car = (n, state, o = {}) => ({ n, state, title: `Car ${n}`, place: n, lane: null, merged_at: null, rounds: null, dev_review_usd: null, findings: null, road: { steps: [], queue: null }, depends: [], ...o });

// protects: #1648 the summary counts merged, riding and waiting; the train's Svg a segment per car with its <title> escaped, only the moving ones pulsing
test('#1648 the cars line and the train Svg', () => {
  const cars = [car(1, 'merged'), car(2, 'review', { lane: '1', title: 'a <b>' }), car(3, 'blocked'), car(4, 'planned'), car(5, 'closed')];
  assert.equal(carsLine(cars), 'Cars 1/5 merged · 2 riding · 1 waiting · 1 closed');
  const svg = trainSvg(cars, 300);
  assert.equal((svg.match(/<rect /g) ?? []).length, 5);
  assert.equal((svg.match(/<animate /g) ?? []).length, 1, 'the blocked car does not pulse');
  assert.ok(svg.includes('<title>#2 a &#60;b&#62; · lane 1 · review</title>') && !svg.includes('<b>'));
  assert.match(svg, /^<svg [^>]*width="300" height="12"/);
});

// protects: #1648 the merged table: the first merged on top, its summary from the real findings and the development-plus-review price, unknown said with its cars, columns by width, the title cut by the code
test('#1648 the merged table: order, summary, columns by width and the title room', () => {
  const cars = [car(7, 'merged', { merged_at: '2026-11-27T12:00:00Z', findings: { P1: 0, P2: 1, backlog: [] } }), car(6, 'merged', { merged_at: '2026-11-27T10:00:00Z', findings: { P1: 0, P2: 0, backlog: [] } }), car(8, 'working')];
  assert.deepEqual(mergedCars(cars).map((c) => c.n), [6, 7]);
  assert.equal(mergedLine({ cars, findings_read: true, merged_price: { cars: 2, usd: 21.4, unpriced: [] } }), 'Merged (2) · 1 with real findings · $21.40 at API prices');
  assert.equal(mergedLine({ cars, findings_read: false, merged_price: { cars: 2, usd: null, unpriced: [6, 7, 9, 10, 11] } }), 'Merged (2) · real findings not read yet · API price unknown: #6, #7, #9 and 2 more unpriced');
  assert.equal(mergedLine({ cars: [car(8, 'working')], findings_read: true, merged_price: { cars: 0, usd: null, unpriced: [] } }), 'Merged (0)');
  assert.deepEqual([mergedColumns(30), mergedColumns(40), mergedColumns(56), mergedColumns(72)], [['usd'], ['real', 'rnd', 'usd'], ['real', 'rnd', 'usd', 'pr'], ['real', 'rnd', 'usd', 'pr', 'lines', 'rg']]);
  for (const cols of [40, 56, 72, 100]) {
    const room = titleRoom(cols, mergedColumns(cols), 1648);
    assert.ok(room >= 1 && room + '#1648 '.length + 6 + mergedColumns(cols).length <= cols, `${cols}: the cells and the title fit`);
  }
  assert.deepEqual([cutTo('a long title', 6), cutTo('short', 6)], ['a lon…', 'short']);
  assert.deepEqual([urlsOf('https://github.com/acme/shop/issues/16').issue(31), urlsOf('https://github.com/acme/shop/issues/16').pull(40), urlsOf(null).issue(31)], ['https://github.com/acme/shop/issues/31', 'https://github.com/acme/shop/pull/40', null]);
});

// protects: #1648 cards: the just merged whose lane holds it above the working, the stopped too; the badge from the recorded state, a passed gate or a queue stop never MERGED
test('#1648 the cards: MERGED above WORKING, a queue stop STOPPED, the road and the figures as words', () => {
  const gate = { steps: [{ name: 'build', mark: 'done' }, { name: 'tests', mark: 'done', count: '12/12' }, { name: 'Sonnet', mark: 'doing' }, { name: 'Codex', mark: 'todo' }, { name: 'gate', mark: 'done' }], queue: null };
  const cars = [car(1, 'merged'), car(2, 'ready', { lane: '1', road: gate }), car(3, 'merged', { lane: '2' }), car(4, 'ready', { road: { ...gate, queue: { step: 'tests', at: null } } }), car(5, 'planned')];
  assert.deepEqual(cardCars(cars).map((c) => [c.n, cardBadge(c)[0]]), [[3, 'MERGED'], [2, 'WORKING'], [4, 'STOPPED']]);
  assert.equal(roadText(gate), 'build ● tests ● 12/12 Sonnet ◐ Codex ○ gate ●');
  assert.equal(figuresText({ files_read: 4, files_of: 5, tests_total: 12, tests_passed: 12, dev_review_usd: 0.18 }), 'files read 4/5 · tests 12/12 passed · cost $0.18');
  assert.equal(figuresText({ files_read: null, files_of: null, tests_total: 12, tests_passed: 11, dev_review_usd: null }), 'tests 11/12 passed · not read yet: files read, cost');
});

// protects: #1648 Next waits only for what is not done: a prerequisite closed by hand is done, as the gate reads it; a known issue links only the address its filing recorded
test('#1648 Next and the backlog link', () => {
  const E = new Proxy({}, { get: (_, type) => (props) => ({ type, props }) });
  const d = { findings_read: true, merged_price: { cars: 1, usd: 1, unpriced: [] }, cars: [car(1, 'closed'), car(2, 'planned', { depends: [1] }), car(3, 'planned', { depends: [2] }), car(4, 'merged', { findings: { P1: 0, P2: 2, backlog: [{ severity: 'P2', issue: 31, link: 'https://github.com/acme/system/issues/31' }, { severity: 'P2', issue: 32, link: null }] } })] };
  const said = JSON.stringify(carsBlock({ plugin: { root: '/p' } }, E, d, { cols: 72, issueUrl: 'https://github.com/acme/shop/issues/16', hub: hubView() }));
  assert.ok(said.includes('"waits for #2"') && !said.includes('waits for #1'));
  assert.ok(said.includes('{"href":"https://github.com/acme/system/issues/31","label":"→#31"}'));
  assert.ok(said.includes('"children":"→#32"') && !said.includes('issues/32'), 'no address recorded: plain text, never a guessed link');
});
