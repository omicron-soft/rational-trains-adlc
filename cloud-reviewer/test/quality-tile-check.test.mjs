import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  parseExport,
  parseDashboard,
  tileEvents,
  sqlEvents,
  readAppSource,
  readMarketingSource,
  withoutComments,
  appEvents,
  check,
  render,
  main,
  POSTHOG_SENDS,
  POSTHOG_NEVER_HERE,
  NOT_A_HOME,
  TEAM_VIEW,
  TILE_LESS,
  analyticsLanding,
  analyticsSource,
  OLD_ANALYTICS_LANDING,
  OLD_ANALYTICS_SOURCE,
  OLD_SENT_ELSEWHERE,
  sentElsewhere,
} from '../../quality/tile-check.mjs';
import { REPO_ROOT } from '../../lib/settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.resolve(HERE, '../../quality/tile-check.mjs');
const FIXTURE = path.resolve(HERE, '../../quality/fixtures/posthog-tiles-2026-10-10.txt');

const SOURCE = analyticsSource() ?? OLD_ANALYTICS_SOURCE;
const LANDING = analyticsLanding() ?? OLD_ANALYTICS_LANDING;
const esc = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const noParser = (() => {
  try {
    createRequire(path.join(REPO_ROOT, SOURCE, 'package.json')).resolve('@babel/parser');
    return false;
  } catch {
    return `@babel/parser is not installed for ${SOURCE} in this checkout`;
  }
})();

const md5 = (text) => crypto.createHash('md5').update(text, 'utf8').digest('hex');
const line = (object) => {
  const body = JSON.stringify(object);
  return `${body}|${md5(body)}`;
};
const PRODUCTION = '980670 ACME — production';
const ACCOUNTS = '990488 ACME — production — Accounts';
const PREVIEW = '980671 ACME — dev & preview';
const TEAM = '1011875 ACME — team view (internal accounts included)';

const trends = (events, { fta = true } = {}) => ({
  kind: 'InsightVizNode',
  source: { kind: 'TrendsQuery', series: events.map((event) => ({ kind: 'EventsNode', math: 'total', name: event, event })), filterTestAccounts: fta },
});
let nextId = 1;
const tile = (name, dashboards, query) => ({ id: nextId++, short_id: `s${nextId}`, name, dashboards, query });
const exportOf = (tiles) => ['tile|md5', ...tiles.map((t) => line({ n: tiles.length, ...t }))].join('\n') + '\n';
const sentFrom = (...names) => new Map(names.map((name) => [name, [`apps/web/src/${name}.js:1`]]));

const tree = (files) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tile-check-'));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
};

test('reads the export as printed: the header, then one row and its checksum per line', () => {
  const tiles = [tile('A', [PRODUCTION], trends(['a'])), tile('B', [], trends(['b']))];
  const parsed = parseExport(exportOf(tiles));
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.tiles.map((t) => t.name), ['A', 'B']);
  assert.equal(parsed.tiles[0].n, 2);
  assert.deepEqual(parseExport(exportOf(tiles).replace('tile|md5\n', '').replace(/\n/g, '\r\n\r\n')).problems, []);
});

test('a row that was changed while it was copied does not match its checksum', () => {
  const text = exportOf([tile('Signups', [PRODUCTION], trends(['signup_completed']))]);
  const { problems, tiles } = parseExport(text.replace('signup_completed', 'signup_complete'));
  assert.equal(tiles.length, 0);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /line 2 does not match its MD5/);
});

test('a row that was not copied is counted missing, and never read as a clean export', () => {
  const text = exportOf([tile('A', [PRODUCTION], trends(['a'])), tile('B', [PRODUCTION], trends(['b'])), tile('C', [PRODUCTION], trends(['c']))]);
  const short = text.split('\n').filter((l) => !l.includes('"name":"B"')).join('\n');
  assert.deepEqual(parseExport(short).problems, ['the export has 3 rows and the file holds 2: some were not copied']);
});

test('refuses a line that is not a row, a row with no checksum, two exports mixed, a row twice, an empty file', () => {
  const one = tile('A', [PRODUCTION], trends(['a']));
  assert.match(parseExport('tile|md5\nno such thing\n').problems[0], /line 2 is not a row of the export/);
  assert.match(parseExport(`${JSON.stringify({ n: 1, ...one })}\n`).problems[0], /line 1 is not a row of the export/);
  const mixed = [line({ n: 2, ...one }), line({ n: 3, ...tile('B', [], trends(['b'])) })].join('\n');
  assert.match(parseExport(mixed).problems[0], /disagree about how many there are \(2, 3\)/);
  const twice = [line({ n: 2, ...one }), line({ n: 2, ...one })].join('\n');
  assert.match(parseExport(twice).problems[0], /is in the file twice/);
  assert.deepEqual(parseExport('tile|md5\n\n').problems, ['the export holds no row']);
  assert.match(parseExport(line({ n: 1, id: 1, name: 'A' })).problems[0], /is not a tile row/);
  const notJson = '{"n":1,';
  assert.match(parseExport(`${notJson}}|${md5(`${notJson}}`)}`).problems[0], /is not JSON/);
});

test('a dashboard is its id and its name', () => {
  assert.deepEqual(parseDashboard(PRODUCTION), { id: 980670, name: 'ACME — production' });
  assert.deepEqual(parseDashboard('no id here'), { id: null, name: 'no id here' });
});

test('finds the events of a trend, a group, a funnel with an exclusion, and a retention', () => {
  assert.deepEqual([...tileEvents(trends(['a', 'b'])).events], ['a', 'b']);
  const group = { kind: 'InsightVizNode', source: { kind: 'TrendsQuery', series: [{ kind: 'GroupNode', nodes: [{ kind: 'EventsNode', event: '$pageview' }, { kind: 'EventsNode', event: '$screen' }] }] } };
  assert.deepEqual([...tileEvents(group).events], ['$pageview', '$screen']);
  const funnel = {
    kind: 'InsightVizNode',
    source: { kind: 'FunnelsQuery', series: [{ kind: 'EventsNode', event: 'one' }, { kind: 'EventsNode', event: 'two' }], funnelsFilter: { exclusions: [{ kind: 'EventsNode', event: 'left' }] } },
  };
  assert.deepEqual([...tileEvents(funnel).events], ['one', 'two', 'left']);
  const retention = { kind: 'InsightVizNode', source: { kind: 'RetentionQuery', retentionFilter: { targetEntity: { id: 'came', type: 'events' }, returningEntity: { id: 'back', type: 'events' } } } };
  assert.deepEqual([...tileEvents(retention).events], ['came', 'back']);
  assert.deepEqual(tileEvents(retention).unreadable, []);
});

test('a property filter, a breakdown and a cohort are not events', () => {
  const query = trends(['a']);
  query.source.properties = [{ key: 'id', type: 'event', value: ['x'], operator: 'exact' }, { key: 'id', type: 'cohort', value: 254789 }];
  query.source.breakdownFilter = { breakdowns: [{ type: 'event', property: 'id' }], breakdown_type: 'event' };
  assert.deepEqual([...tileEvents(query).events], ['a']);
});

test('a SQL tile is read for the events it names; one that names none reads every event', () => {
  assert.deepEqual([...sqlEvents("SELECT count() FROM events WHERE event = 'a' OR events.event IN ('b', 'c') AND event != 'd'")], ['a', 'd', 'b', 'c']);
  assert.deepEqual([...sqlEvents('SELECT event, count() FROM events GROUP BY event')], []);
  const named = tileEvents({ kind: 'DataVisualizationNode', source: { kind: 'HogQLQuery', query: "SELECT count() FROM events WHERE event = 'signup_completed'" } });
  assert.deepEqual([...named.events], ['signup_completed']);
  assert.equal(named.all, false);
  const every = tileEvents({ kind: 'DataVisualizationNode', source: { kind: 'HogQLQuery', query: 'SELECT event, count() FROM events GROUP BY event' } });
  assert.deepEqual([...every.events], []);
  assert.equal(every.all, true);
  assert.deepEqual(every.unreadable, []);
});

test('a series with no event, and a paths query, read every event and name none', () => {
  const any = tileEvents({ kind: 'InsightVizNode', source: { kind: 'TrendsQuery', series: [{ kind: 'EventsNode', event: null }] } });
  assert.equal(any.all, true);
  assert.equal(any.events.size, 0);
  assert.equal(tileEvents({ kind: 'InsightVizNode', source: { kind: 'PathsQuery', pathsFilter: {} } }).all, true);
});

test('what it cannot read is said, never passed over: an action, an unknown kind, no query', () => {
  const action = tileEvents({ kind: 'InsightVizNode', source: { kind: 'TrendsQuery', series: [{ kind: 'ActionsNode', id: 7, name: 'Signed up' }] } });
  assert.match(action.unreadable[0], /an action \(Signed up\)/);
  const oldAction = tileEvents({ kind: 'InsightVizNode', source: { kind: 'RetentionQuery', retentionFilter: { targetEntity: { id: 7, type: 'actions' } } } });
  assert.match(oldAction.unreadable[0], /an action \(7\)/);
  assert.match(tileEvents({ kind: 'InsightVizNode', source: { kind: 'WebOverviewQuery' } }).unreadable[0], /a kind the check does not know \(WebOverviewQuery\)/);
  assert.deepEqual(tileEvents(null).unreadable, ['it has no query']);
  assert.deepEqual(tileEvents({}).unreadable, ['it has no query']);
});

const IMPORT = "import { track } from '../utils/analytics';\n";
const names = (code, options) => readAppSource(code, 'file.js', options).events.map((e) => e.name);
const problems = (code, options) => readAppSource(code, 'file.js', options).problems;

test('reads an event name wherever track() is called with one written there', { skip: noParser }, () => {
  assert.deepEqual(names(`${IMPORT}track('a');`), ['a']);
  assert.deepEqual(names(`${IMPORT}track("b", { on: true });`), ['b']);
  assert.deepEqual(names(`${IMPORT}track(\`c\`);`), ['c']);
  assert.deepEqual(names(`${IMPORT}track?.('d');`), ['d']);
  assert.deepEqual(names(`${IMPORT}const A = () => <button onClick={() => track('e', { id: 1 })} />;`), ['e']);
  assert.deepEqual(names(`${IMPORT}if (x) track('f'); else track('g');`), ['f', 'g']);
  assert.deepEqual(names("import * as analytics from '../utils/analytics';\nanalytics.track('h');"), ['h']);
  assert.deepEqual(names("const run = async () => (await import('../utils/analytics')).track('i');"), ['i']);
  assert.deepEqual(problems(`${IMPORT}track('a');\nconst A = () => <button onClick={() => track('e')} />;`), []);
  assert.equal(readAppSource(`${IMPORT}\n\ntrack('a');`, 'src/x.js').events[0].where, 'src/x.js:4');
});

test('a name it cannot read is a failure: a variable, a template with a hole, a choice, a sum, nothing', { skip: noParser }, () => {
  for (const call of ['track(name)', 'track(`shown_${kind}`)', "track(ok ? 'a' : 'b')", "track('a' + suffix)", 'track()', 'track(EVENTS.signup)', "analytics.track(name)", "track?.(name)"]) {
    const found = readAppSource(`${IMPORT}${call};`, 'file.js');
    assert.equal(found.events.length, 0, call);
    assert.equal(found.problems.length, 1, call);
    assert.match(found.problems[0], /^file\.js:2: track\(\) is called with a name that is not a string written there/, call);
  }
});

test('track under another name is a failure: the check reads calls by that name', { skip: noParser }, () => {
  assert.match(problems("import { track as send } from '../utils/analytics';\nsend('a');")[0], /track is imported as "send"/);
  assert.match(problems("export { track as send } from './analytics';")[0], /track is exported as "send"/);
  assert.match(problems("const { track: send } = await import('../utils/analytics');\nsend('a');")[0], /taken out under another name/);
  assert.match(problems("const { track: send = noop } = mod;")[0], /taken out under another name/);
  assert.deepEqual(problems("const { track } = await import('../utils/analytics');\ntrack('a');"), []);
  assert.deepEqual(problems("export { track } from './analytics';"), []);
});

test('track handed on as a value is a failure, in a file that holds it', { skip: noParser }, () => {
  for (const use of ['const send = track;', 'run(track);', 'const api = { track };', 'const api = { send: track };', 'const list = [track];', 'const A = () => <Button onPress={track} />;', 'export default track;']) {
    const found = problems(`${IMPORT}${use}`);
    assert.equal(found.length, 1, use);
    assert.match(found[0], /track is passed on as a value/, use);
  }
  assert.deepEqual(problems(`${IMPORT}const styles = { track: { opacity: 1 } };\nconst c = classes.track;\ntrack('a');`), []);
  assert.deepEqual(problems('const track = audio.getTracks()[0];\nplay(track);'), []);
});

test('the analytics module under one name is followed only through name.track(…)', { skip: noParser }, () => {
  const ns = "import * as analytics from '../utils/analytics';\n";
  assert.match(problems(`${ns}analytics['track']('a');`)[0], /the analytics module is used as a value/);
  assert.match(problems(`${ns}const send = analytics.track;`)[0], /taken off the analytics module without being called/);
  assert.match(problems(`${ns}onEvent(analytics.track);`)[0], /taken off the analytics module without being called/);
  assert.match(problems(`${ns}run(analytics);`)[0], /the analytics module is used as a value/);
  assert.match(problems(`${ns}const { track: send } = analytics;`).join('\n'), /taken out under another name/);
  assert.deepEqual(problems(`${ns}analytics.identifyReader(id);\nanalytics.track('a');`), []);
});

test('an event sent past track() is a failure everywhere but in utils/analytics.js', { skip: noParser }, () => {
  assert.match(problems("posthog.capture('sneaky');")[0], /\.capture\(\) outside utils\/analytics\.js/);
  assert.match(problems('client.captureException(error);')[0], /\.captureException\(\) outside utils\/analytics\.js/);
  assert.match(problems("posthog['capture']('sneaky');")[0], /\.capture\(\) outside utils\/analytics\.js/);
  assert.match(problems("analyticsClient().then((posthog) => posthog?.capture('sneaky'));")[0], /\.capture\(\) outside utils\/analytics\.js/);
  assert.deepEqual(names("posthog.capture('sneaky');"), []);
  assert.deepEqual(names("api['track']('a');"), ['a']);
  assert.match(problems("api['track'](name);")[0], /track\(\) is called with a name that is not a string written there/);
});

test("in utils/analytics.js: track's own call is the definition, a written name is an event, an exception is $exception", { skip: noParser }, () => {
  const analytics = `
    export function track(event, properties) {
      void ready.then((posthog) => posthog.capture(event, properties));
    }
    export function captureProblem({ level, code }) {
      void ready.then((posthog) => {
        if (level === 'warning') { posthog.capture('app_warning', {}); return; }
        posthog.captureException(new Error(code), {});
      });
    }
    export function trackPageview(pathname) {
      void ready.then((posthog) => posthog.capture('$pageview', {}));
    }`;
  const found = readAppSource(analytics, 'apps/web/src/utils/analytics.js', { isAnalytics: true });
  assert.deepEqual(found.problems, []);
  assert.deepEqual(found.events.map((e) => e.name), ['app_warning', '$exception', '$pageview']);
  assert.deepEqual(problems('export const track = (event, p) => { void ready.then((posthog) => posthog.capture(event, p)); };', { isAnalytics: true }), []);
  assert.match(problems('export function send(name) { posthog.capture(name); }', { isAnalytics: true })[0], /\.capture\(\) is called with a name that is not a string written there/);
  assert.match(problems('export function track(event) { posthog.capture(other); }', { isAnalytics: true })[0], /not a string written there/);
});

test('a comment and a string that mention track() are not calls', { skip: noParser }, () => {
  const code = `${IMPORT}// Events here are named by hand, in track().\n/* track(name) would hide it */\nconst hint = "call track(name) here";\ntrack('a');`;
  assert.deepEqual(readAppSource(code, 'file.js'), { events: [{ name: 'a', where: 'file.js:5' }], problems: [] });
});

test('a file that cannot be parsed is a failure, not an empty list', { skip: noParser }, () => {
  const broken = readAppSource("const = ;;; track('a'", 'src/broken.js');
  assert.deepEqual(broken.events, []);
  assert.equal(broken.problems.length, 1);
  assert.match(broken.problems[0], /^src\/broken\.js: could not be parsed \(.+\), so the check cannot tell what it sends$/);
  const recovered = readAppSource(`${IMPORT}const a = 1;\nconst a = 2;\ntrack('a');`, 'src/twice.js');
  assert.deepEqual(recovered.events.map((e) => e.name), ['a']);
  assert.match(recovered.problems[0], /^src\/twice\.js: parsed only with errors \(.+\), so the check may have missed a call$/);
});

test("the landing page: the SDK's own capture, read from the text", () => {
  const astro = '---\n---\n<script>\n  link.addEventListener("click", () => {\n    posthog.capture("landing_cta_clicked", { location });\n  });\n</script>\n';
  assert.deepEqual(readMarketingSource(astro, 'apps/site/src/components/Analytics.astro'), {
    events: [{ name: 'landing_cta_clicked', where: 'apps/site/src/components/Analytics.astro:5' }],
    problems: [],
  });
  assert.match(readMarketingSource('posthog.capture(name, {});', 'a.astro').problems[0], /^a\.astro:1: \.capture\(\) is called with a name that is not a string written there/);
  assert.match(readMarketingSource('posthog.capture(`shown_${kind}`);', 'a.astro').problems[0], /not a string written there/);
  assert.deepEqual(readMarketingSource('posthog.captureException(error);', 'a.astro').events, [{ name: '$exception', where: 'a.astro:1' }]);
  assert.deepEqual(readMarketingSource('posthog.register({ surface: "marketing" });', 'a.astro'), { events: [], problems: [] });
});

test('the landing page: a capture in a comment is not a call', () => {
  const none = { events: [], problems: [] };
  assert.deepEqual(readMarketingSource('// posthog.capture("old_event", {});', 'a.astro'), none);
  assert.deepEqual(readMarketingSource('  /* posthog.capture("old_event"); */', 'a.astro'), none);
  assert.deepEqual(readMarketingSource('/*\n * posthog.capture("old_event");\n * posthog.capture(name);\n */', 'a.astro'), none);
  assert.deepEqual(readMarketingSource('<!-- <script>posthog.capture("old_event")</script> -->', 'a.astro'), none);
  assert.deepEqual(readMarketingSource('<!--\n  posthog.capture(name);\n-->', 'a.astro'), none);
  assert.deepEqual(readMarketingSource('posthog.capture("a", {}); // fires on a click', 'a.astro').events, [{ name: 'a', where: 'a.astro:1' }]);
  assert.deepEqual(readMarketingSource('/*\n one\n two\n*/\n// three\nposthog.capture("a");\n<!-- four -->', 'a.astro').events, [{ name: 'a', where: 'a.astro:6' }]);
});

test('the landing page: it reads too much before it reads too little', () => {
  assert.deepEqual(readMarketingSource('posthog.init(key, { api_host: "https://eu.i.posthog.com" }); posthog.capture("a");', 'a.astro').events, [{ name: 'a', where: 'a.astro:1' }]);
  assert.deepEqual(readMarketingSource("const url = '//cdn.example/x.js'; posthog.capture('a');", 'a.astro').events.map((e) => e.name), ['a']);
  assert.deepEqual(readMarketingSource('<p>See https://acme.example</p><script>posthog.capture("a")</script>', 'a.astro').events.map((e) => e.name), ['a']);
  assert.deepEqual(readMarketingSource('const glob = "src/**/*.astro"; posthog.capture("a"); const other = "x/*y";', 'a.astro').events.map((e) => e.name), ['a']);
  const open = readMarketingSource('<p>one</p>\n<!-- left open\nposthog.capture("a");', 'a.astro');
  assert.deepEqual(open.events, [{ name: 'a', where: 'a.astro:3' }]);
  assert.deepEqual(open.problems, ['a.astro:2: a comment opens here and never closes, so the check read what follows it as code']);
  const source = 'a\n/* b\n c */ d // e\n<!-- f -->g\n';
  const { text, unclosedAt } = withoutComments(source);
  assert.equal(text, 'a\n    \n      d // e\n          g\n');
  assert.equal(text.length, source.length);
  assert.equal(unclosedAt, null);
  assert.deepEqual(readMarketingSource('/* note */ posthog.capture("a");', 'a.astro').events, [{ name: 'a', where: 'a.astro:1' }]);
});

test('the landing page: a regex or a URL in the middle of a line never opens a comment', () => {
  const sent = (source) => readMarketingSource(source, 'a.astro');
  const e = [{ name: 'e', where: 'a.astro:1' }];
  assert.deepEqual(sent('s.replace(/^https?:\\/\\//, ""); posthog.capture("e")'), { events: e, problems: [] });
  assert.deepEqual(sent('const a = s.replace(/\\/*$/, ""); posthog.capture("e"); /* note */'), { events: e, problems: [] });
  assert.deepEqual(sent('const a = s.replace(/\\/*$/, ""); /* x */\nposthog.capture("e", {});'), { events: [{ name: 'e', where: 'a.astro:2' }], problems: [] });
  assert.deepEqual(sent('const half = total / 2; // posthog is told below\nposthog.capture("e");').events, [{ name: 'e', where: 'a.astro:2' }]);
  // The price, paid on purpose: a call in a comment AFTER code on its line is read as sent.
  assert.deepEqual(sent('init(); // posthog.capture("old_event")').events, [{ name: 'old_event', where: 'a.astro:1' }]);
  assert.deepEqual(sent('init(); /* posthog.capture("old_event") */').events, [{ name: 'old_event', where: 'a.astro:1' }]);
});

test("reads a checkout's app and landing page, and not its tests", { skip: noParser }, () => {
  const root = tree({
    [`${SOURCE}/utils/analytics.js`]: "export function track(event, p) { posthog.capture(event, p); }\nexport function warn() { posthog.capture('app_warning'); }\n",
    [`${SOURCE}/pages/Login.js`]: "import { track } from '../utils/analytics';\ntrack('signup_started');\n",
    [`${SOURCE}/pages/Other.jsx`]: "import { track } from '../utils/analytics';\ntrack('signup_started');\ntrack('signup_completed');\n",
    [`${SOURCE}/test/analytics.test.js`]: "track('only_in_a_test');\ntrack(name);\n",
    [`${SOURCE}/pages/Login.test.js`]: "track('only_in_a_test');\n",
    [`${SOURCE}/pages/__tests__/x.js`]: "track('only_in_a_test');\n",
    [`${LANDING}/components/Analytics.astro`]: '<script>posthog.capture("landing_cta_clicked", {});</script>\n',
  });
  const { sent, problems: found } = appEvents({ root });
  assert.deepEqual(found, []);
  assert.deepEqual([...sent.keys()].sort(), ['app_warning', 'landing_cta_clicked', 'signup_completed', 'signup_started']);
  assert.deepEqual(sent.get('signup_started'), [`${SOURCE}/pages/Login.js:2`, `${SOURCE}/pages/Other.jsx:2`]);
  assert.match(appEvents({ root: tree({ 'README.md': 'nothing' }) }).problems[0], /the app's source is not there/);
});

test('#1596 the second source is RT_ANALYTICS_LANDING: another folder, none, or unset the old one', { skip: noParser }, () => {
  const root = tree({
    [`${SOURCE}/utils/analytics.js`]: "export function track(event, p) { posthog.capture(event, p); }\n",
    [`${OLD_ANALYTICS_LANDING}/components/Analytics.astro`]: '<script>posthog.capture("landing_old", {});</script>\n',
    'site/src/index.astro': '<script>posthog.capture("landing_new", {});</script>\n',
  });
  const names = (options) => [...appEvents({ root, source: SOURCE, ...options }).sent.keys()].sort();
  assert.deepEqual(names({ landing: analyticsLanding(() => null) }), ['landing_old'], 'unset: the old folder');
  assert.deepEqual(names({ landing: analyticsLanding(() => 'site/src') }), ['landing_new'], 'the folder the product names');
  assert.deepEqual(names({ landing: analyticsLanding(() => 'none') }), [], 'none: no second folder');
  assert.equal(analyticsLanding(() => null), OLD_ANALYTICS_LANDING, 'unset reads the old folder, as the code names it');
});

test('#1633 a landing folder that is not there fails the check; none reads none', { skip: noParser }, () => {
  const root = tree({
    'apps/web/src/utils/analytics.js': "export function track(event, p) { posthog.capture(event, p); }\n",
    'apps/web/src/pages/Login.js': "import { track } from '../utils/analytics';\ntrack('signup_completed');\n",
    'apps/site/src/components/Analytics.astro': '<script>posthog.capture("landing_cta_clicked", {});</script>\n',
    '.rational/analytics-elsewhere.json': JSON.stringify(OLD_SENT_ELSEWHERE),
  });
  const problems = (landing) => appEvents({ root, source: 'apps/web/src', landing }).problems;
  assert.deepEqual(problems('apps/site/src'), [], 'the folder that is there');
  assert.deepEqual(problems(null), [], 'none: no second folder, nothing to be missing');
  const [missing, ...rest] = problems('apps/site/scr');
  assert.deepEqual(rest, []);
  assert.match(missing, /^apps\/site\/scr: the landing page's source is not there: RT_ANALYTICS_LANDING .*none/);
  assert.match(problems('apps/site/src/components/Analytics.astro')[0], /the landing page's source is not there/);
  const export_ = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tile-export-')), 'tiles.txt');
  fs.writeFileSync(export_, exportOf([tile('Signups', [PRODUCTION], trends(['signup_completed']))]));
  const run = (landing) => {
    const lines = [];
    const fact = (key) => ({ analyticsLanding: landing, analyticsSource: 'apps/web/src', analyticsElsewhere: '.rational/analytics-elsewhere.json' })[key] ?? null;
    return { code: main(['--tiles', export_, '--root', root], { out: (l) => lines.push(l), err: (l) => lines.push(l), fact }), text: lines.join('\n') };
  };
  const misspelt = run('apps/site/scr');
  assert.equal(misspelt.code, 1, misspelt.text);
  assert.match(misspelt.text, /apps\/site\/scr: the landing page's source is not there/);
  assert.doesNotMatch(misspelt.text, /tile check: OK/);
  const right = run('apps/site/src');
  assert.equal(right.code, 1, 'the real folder: its event is read, and has no tile');
  assert.match(right.text, /landing_cta_clicked, sent from apps\/site\/src\/components\/Analytics\.astro:1: no tile/);
  assert.equal(run('none').code, 0, 'none: the second folder is not read');
});

test('#1596 events sent elsewhere are RT_ANALYTICS_ELSEWHERE: the old catalogue, none, a file, or a refusal', () => {
  assert.deepEqual(Object.keys(sentElsewhere({ fact: () => null })).sort(), ['ai_tool_called', 'survey sent']);
  assert.equal(sentElsewhere({ fact: () => null }), OLD_SENT_ELSEWHERE);
  assert.deepEqual(sentElsewhere({ fact: () => 'none' }), {});
  const root = tree({ 'conf/elsewhere.json': JSON.stringify({ worker_sent: 'the Worker, after each call' }), 'conf/bad.json': '["worker_sent"]', 'conf/broken.json': '{' });
  assert.deepEqual(sentElsewhere({ root, fact: () => 'conf/elsewhere.json' }), { worker_sent: 'the Worker, after each call' });
  for (const file of ['conf/bad.json', 'conf/broken.json', 'conf/missing.json']) assert.throws(() => sentElsewhere({ root, fact: () => file }), /RT_ANALYTICS_ELSEWHERE names conf\//, file);
  const tiles = [tile('Worker calls', [PRODUCTION], trends(['worker_sent']))];
  assert.equal(check({ tiles, sent: new Map(), elsewhere: sentElsewhere({ root, fact: () => 'conf/elsewhere.json' }) }).ok, true);
  assert.equal(check({ tiles, sent: new Map(), elsewhere: {} }).failures[0].kind, 'stranger');
  const err = [];
  const code = main(['--tiles', path.join(root, 'none.txt'), '--root', root], { out: () => {}, err: (l) => err.push(l), fact: (k) => (k === 'analyticsElsewhere' ? 'conf/broken.json' : null) });
  assert.equal(code, 2);
  assert.match(err.join('\n'), /RT_ANALYTICS_ELSEWHERE names conf\/broken\.json/);
});

test("a TypeScript file of the app is read like a JavaScript one (#1139)", { skip: noParser }, () => {
  const ts = "import { track } from '../utils/analytics';\ntype P = { id: string };\nconst n = <number>(1 as number);\nexport function go(p: P): void { track('ts_sent', { id: p.id }); }\n";
  assert.deepEqual(readAppSource(ts, 'a.ts'), { events: [{ name: 'ts_sent', where: 'a.ts:4' }], problems: [] });
  const tsx = "import { track } from '../utils/analytics';\nexport const B = (p: { label: string }) => <button onClick={() => track('tsx_sent')}>{p.label}</button>;\n";
  assert.deepEqual(readAppSource(tsx, 'b.tsx'), { events: [{ name: 'tsx_sent', where: 'b.tsx:2' }], problems: [] });
  assert.match(readAppSource(ts, 'a.js').problems[0], /could not be parsed/);
  const root = tree({
    [`${SOURCE}/utils/analytics.ts`]: "export function track(event: string, p?: object): void { posthog.capture(event, p); }\n",
    [`${SOURCE}/pages/Typed.ts`]: ts,
    [`${SOURCE}/pages/Button.tsx`]: tsx,
    [`${SOURCE}/pages/Typed.test.ts`]: "track('only_in_a_test');\n",
  });
  const { sent, problems: found } = appEvents({ root, landing: null });
  assert.deepEqual(found, []);
  assert.deepEqual([...sent.keys()].sort(), ['ts_sent', 'tsx_sent']);
});

const run = (tiles, sent, extra = {}) => check({ tiles: tiles.map((t) => ({ n: tiles.length, ...t })), sent, tileLess: {}, ...extra });
const kinds = (result) => result.failures.map((f) => f.kind);

test('passes when every event has a tile and every tile an event', () => {
  const result = run([tile('Signups', [PRODUCTION], trends(['signup_completed'])), tile('Views', [ACCOUNTS], trends(['$pageview']))], sentFrom('signup_completed'));
  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.counts, { insights: 2, onDashboards: 2, placements: 2, events: 1 });
  assert.match(render(result), /== tile check: OK$/);
});

test('an event the app sends with no tile fails, and says where it is sent from', () => {
  const result = run([tile('Signups', [PRODUCTION], trends(['signup_completed']))], sentFrom('signup_completed', 'install_accepted'));
  assert.equal(result.ok, false);
  assert.deepEqual(kinds(result), ['no-tile']);
  assert.match(result.failures[0].text, /^install_accepted, sent from apps\/web\/src\/install_accepted\.js:1: no tile/);
  const text = render(result);
  assert.match(text, /install_accepted\s+!! NONE/);
  assert.match(text, /!! an event the app sends has no tile \(1\):/);
  assert.match(text, /!! tile check: FAILED \(1\)$/);
});

test('a tile on the team view, on dev & preview, or on no dashboard is not the tile of an event', () => {
  for (const dashboards of [[TEAM], [PREVIEW], [TEAM, PREVIEW], []]) {
    const result = run([tile('Installs', dashboards, trends(['install_accepted']))], sentFrom('install_accepted'));
    assert.deepEqual(kinds(result), ['no-tile'], JSON.stringify(dashboards));
  }
  assert.equal(run([tile('Installs', [TEAM, PRODUCTION], trends(['install_accepted']))], sentFrom('install_accepted')).ok, true);
  assert.deepEqual(Object.keys(NOT_A_HOME).map(Number).sort(), [980671, TEAM_VIEW].sort());
});

test('a SQL tile is the tile of an event only when it names it', () => {
  const sql = (query) => ({ kind: 'DataVisualizationNode', source: { kind: 'HogQLQuery', query } });
  const everything = run([tile('What is arriving', [PRODUCTION], sql('SELECT event, count() FROM events GROUP BY event'))], sentFrom('install_accepted'));
  assert.deepEqual(kinds(everything), ['no-tile']);
  const named = run([tile('Installs', [PRODUCTION], sql("SELECT count() FROM events WHERE event = 'install_accepted'"))], sentFrom('install_accepted'));
  assert.equal(named.ok, true);
});

test('a tile on an event nobody sends fails: a typo, a renamed event', () => {
  const result = run([tile('Signups', [PRODUCTION], trends(['signup_completed', 'signup_complete']))], sentFrom('signup_completed'));
  assert.deepEqual(kinds(result), ['stranger']);
  assert.match(result.failures[0].text, /"Signups" \(s\d+\) on ACME — production counts signup_complete: neither the app nor PostHog sends an event of that name/);
  assert.match(render(result), /!! a tile counts an event nobody sends \(1\):/);
  assert.deepEqual(kinds(run([tile('T', [TEAM], trends(['nope'])), tile('S', [PRODUCTION], trends(['signup_completed']))], sentFrom('signup_completed'))), ['stranger']);
});

test("a tile on one of PostHog's events this configuration never sends fails, with why", () => {
  const result = run([tile('Taps that went nowhere', [PRODUCTION], trends(['$dead_click', '$rageclick']))], new Map());
  assert.deepEqual(kinds(result), ['stranger']);
  assert.match(result.failures[0].text, /counts \$rageclick: never sent here\. posthog-js sends it only inside autocapture, which is off/);
  for (const event of Object.keys(POSTHOG_NEVER_HERE)) {
    assert.equal(event in POSTHOG_SENDS, false, `${event} is in both lists`);
    assert.deepEqual(kinds(run([tile('X', [PRODUCTION], trends([event]))], new Map())), ['stranger'], event);
  }
  assert.equal(run([tile('Screens', [PRODUCTION], trends(['$screen']))], sentFrom('$screen')).ok, true);
});

test("PostHog's own events may be on a tile and need none", () => {
  const result = run(Object.keys(POSTHOG_SENDS).map((event) => tile(event, [PRODUCTION], trends([event]))), new Map());
  assert.equal(result.ok, true);
  assert.equal(run([], new Map()).ok, true);
});

test('a saved insight on no dashboard is a note, whatever it counts', () => {
  const result = run([tile('Visit to interaction funnel', [], trends(['$pageview', '$autocapture'])), tile('Old', [], trends(['gone']))], new Map());
  assert.equal(result.ok, true);
  assert.equal(result.notes.length, 2);
  assert.match(result.notes[0], /on no dashboard, so not a tile: "Visit to interaction funnel" \(s\d+\) \[\$autocapture: autocapture is off/);
  assert.match(result.notes[1], /\[gone: nobody sends it\]/);
  assert.match(render(result), /Notes, none of them a failure:/);
});

test('a tile it cannot read fails', () => {
  const action = { kind: 'InsightVizNode', source: { kind: 'TrendsQuery', series: [{ kind: 'ActionsNode', id: 7, name: 'Signed up' }] } };
  const result = run([tile('By action', [PRODUCTION], action)], new Map());
  assert.deepEqual(kinds(result), ['unreadable']);
  assert.match(render(result), /!! a tile the check cannot read \(1\):/);
});

test('an event name the source reader could not follow fails the check on its own', () => {
  const result = run([], new Map(), { sourceProblems: ['apps/web/src/x.js:3: track() is called with a name that is not a string written there (Identifier)'] });
  assert.deepEqual(kinds(result), ['source']);
  assert.match(render(result), /!! an event name the check cannot read in the source \(1\):\n {3}- apps\/web\/src\/x\.js:3/);
});

test('TILE_LESS is an argument, not a mute: it allows what it names, and fails when it is no longer true', () => {
  const allowed = run([], sentFrom('relay_probe'), { tileLess: { relay_probe: 'a one-off probe of the relay, never charted' } });
  assert.equal(allowed.ok, true);
  assert.match(render(allowed), /relay_probe\s+none, on purpose: a one-off probe of the relay, never charted/);
  const hasOne = run([tile('Probes', [PRODUCTION], trends(['relay_probe']))], sentFrom('relay_probe'), { tileLess: { relay_probe: 'x' } });
  assert.deepEqual(kinds(hasOne), ['allowance']);
  assert.match(hasOne.failures[0].text, /relay_probe is in TILE_LESS and has a tile now/);
  const gone = run([], new Map(), { tileLess: { relay_probe: 'x' } });
  assert.deepEqual(kinds(gone), ['allowance']);
  assert.match(gone.failures[0].text, /the app no longer sends it/);
  assert.deepEqual(TILE_LESS, {});
});

test('notes a real-readers tile with no copy on the team view, once there is a team view', () => {
  const real = tile('Signups', [PRODUCTION], trends(['signup_completed'], { fta: true }));
  const none = run([real], sentFrom('signup_completed'));
  assert.deepEqual(none.notes, []);
  const other = tile('Installs · team view', [TEAM], trends(['install_accepted'], { fta: false }));
  const missing = run([real, tile('Installs', [PRODUCTION], trends(['install_accepted'])), other], sentFrom('signup_completed', 'install_accepted'));
  assert.equal(missing.ok, true);
  assert.equal(missing.notes.length, 1);
  assert.match(missing.notes[0], /filters internal accounts and has no "· team view" copy: "Signups"/);
  const open = run([tile('Problems', [PRODUCTION, TEAM], trends(['app_warning'], { fta: false }))], sentFrom('app_warning'));
  assert.deepEqual(open.notes, []);
});

// Pinned, so that this test is about the export: the live source is read by the test above.
const AUDITED = [
  '$exception', '$pageview', 'app_warning', 'confirmation_code_failed', 'confirmation_code_resent', 'confirmation_code_shown',
  'email_confirmed', 'explanation_opened', 'explanations_switched', 'install_accepted', 'install_prompt_shown', 'landing_cta_clicked',
  'password_reset_completed', 'password_reset_requested', 'signed_out_unasked', 'signup_completed', 'signup_started',
  'terms_accepted', 'terms_gate_shown', 'terms_gate_signed_out', 'watchlist_group_created', 'watchlist_item_added',
];

test('the export of the audit is whole, and passes against what the app sent that day', () => {
  const parsed = parseExport(fs.readFileSync(FIXTURE, 'utf8'));
  assert.deepEqual(parsed.problems, []);
  assert.equal(parsed.tiles.length, 48);
  const result = check({ tiles: parsed.tiles, sent: sentFrom(...AUDITED), tileLess: {} });
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.counts, { insights: 48, onDashboards: 40, placements: 48, events: 22 });
  assert.equal(result.notes.length, 8);
  assert.ok(result.notes.every((note) => note.startsWith('on no dashboard, so not a tile:')));
  const team = parsed.tiles.filter((t) => t.dashboards.some((d) => parseDashboard(d).id === TEAM_VIEW));
  assert.equal(team.length, 22);
  assert.ok(team.every((t) => t.query.source.filterTestAccounts === false));
});

test('it would have caught what the audit found: four events with no tile, and a series nobody sends', () => {
  const parsed = parseExport(fs.readFileSync(FIXTURE, 'utf8'));
  const before = parsed.tiles
    .filter((t) => !/^(Install prompt shown|Confirmation codes)/.test(t.name))
    .map((t) => (t.short_id === 'fz9c5wlY' ? { ...t, query: trends(['$dead_click', '$rageclick']) } : t));
  const result = check({ tiles: before, sent: sentFrom(...AUDITED), tileLess: {} });
  assert.equal(result.ok, false);
  assert.deepEqual(result.failures.filter((f) => f.kind === 'no-tile').map((f) => f.text.split(',')[0]), ['confirmation_code_failed', 'confirmation_code_resent', 'install_accepted', 'install_prompt_shown']);
  assert.deepEqual(result.failures.filter((f) => f.kind === 'stranger').length, 1);
  const [home] = parsed.tiles.find((t) => t.short_id === 'fz9c5wlY').dashboards.map((d) => parseDashboard(d).name);
  assert.match(result.failures.find((f) => f.kind === 'stranger').text, new RegExp(`"Taps that went nowhere" \\(fz9c5wlY\\) on ${esc(home)} counts \\$rageclick`));
});

test('the committed export holds insight names, queries and ids, and nothing of a person or a key', () => {
  const text = fs.readFileSync(FIXTURE, 'utf8');
  for (const row of parseExport(text).tiles) assert.deepEqual(Object.keys(row), ['n', 'id', 'short_id', 'name', 'dashboards', 'query']);
  assert.doesNotMatch(text, /@/, 'an address');
  assert.doesNotMatch(text, /ph[a-z]_[A-Za-z0-9]{20,}/, 'a PostHog key');
  assert.doesNotMatch(text, /"(distinct_id|created_by|last_modified_by|email|first_name|last_name|api_token)"\s*:/, 'who made it');
  assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/, 'a uuid');
});

const quiet = () => {
  const lines = [];
  return { out: (text) => lines.push(text), err: (text) => lines.push(text), lines };
};
const APP_TREE = {
  [`${SOURCE}/utils/analytics.js`]: 'export function track(event, p) { posthog.capture(event, p); }\n',
  [`${SOURCE}/pages/Login.js`]: "import { track } from '../utils/analytics';\ntrack('signup_completed');\n",  // The product's file of events sent elsewhere is read under --root, as every source is.
  '.rational/analytics-elsewhere.json': JSON.stringify(OLD_SENT_ELSEWHERE),
  [`${LANDING}/pages/index.astro`]: '<h1>ACME</h1>\n',
};
const saved = (tiles) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tile-export-')), 'tiles.txt');
  fs.writeFileSync(file, exportOf(tiles));
  return file;
};

test('exit 0 when it all holds, 1 when it found something, 2 when it could not run', { skip: noParser }, () => {
  const root = tree(APP_TREE);
  const good = saved([tile('Signups', [PRODUCTION], trends(['signup_completed']))]);
  const ok = quiet();
  assert.equal(main(['--tiles', good, '--root', root], ok), 0);
  assert.match(ok.lines.join('\n'), /signup_completed\s+s\d+\n\n== tile check: OK/);

  const gap = quiet();
  assert.equal(main(['--tiles', saved([tile('Views', [PRODUCTION], trends(['$pageview']))]), '--root', root], gap), 1);
  assert.match(gap.lines.join('\n'), new RegExp(`signup_completed, sent from ${esc(SOURCE)}/pages/Login\\.js:2: no tile`));

  const dynamic = quiet();
  assert.equal(main(['--tiles', good, '--root', tree({ ...APP_TREE, [`${SOURCE}/pages/Bad.js`]: "import { track } from '../utils/analytics';\ntrack(name);\n" })], dynamic), 1);
  assert.match(dynamic.lines.join('\n'), new RegExp(`${esc(SOURCE)}/pages/Bad\\.js:2: track\\(\\) is called with a name that is not a string written there`));

  const usage = quiet();
  assert.equal(main([], usage), 2);
  assert.match(usage.lines.join('\n'), /usage: node rational-trains\/quality\/tile-check\.mjs --tiles/);
  const missing = quiet();
  assert.equal(main(['--tiles', path.join(os.tmpdir(), 'no-such-export.txt')], missing), 2);
  assert.match(missing.lines.join('\n'), /cannot read .*no-such-export\.txt \(ENOENT\)/);
  const cut = quiet();
  const cutFile = saved([tile('A', [PRODUCTION], trends(['a'])), tile('B', [PRODUCTION], trends(['b']))]);
  fs.writeFileSync(cutFile, fs.readFileSync(cutFile, 'utf8').split('\n').slice(0, 2).join('\n'));
  assert.equal(main(['--tiles', cutFile, '--root', root], cut), 2);
  assert.match(cut.lines.join('\n'), /is not a whole export[\s\S]*the export has 2 rows and the file holds 1/);
  const help = quiet();
  assert.equal(main(['--help'], help), 0);
});

test('run as a command, it exits with the same code', { skip: noParser }, () => {
  const root = tree(APP_TREE);
  const good = spawnSync(process.execPath, [TOOL, '--tiles', saved([tile('Signups', [PRODUCTION], trends(['signup_completed']))]), '--root', root], { encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /== tile check: OK/);
  const bad = spawnSync(process.execPath, [TOOL, '--tiles', saved([tile('Typo', [PRODUCTION], trends(['signup_complete']))]), '--root', root], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /!! tile check: FAILED \(2\)/);
  assert.equal(spawnSync(process.execPath, [TOOL], { encoding: 'utf8' }).status, 2);
});

test('it reads no key, no environment of its own and no network: the tiles are a file', () => {
  const source = fs.readFileSync(TOOL, 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /process\.env/);
  assert.doesNotMatch(code, /\bfetch\s*\(|node:https?|node:net|node:dns|XMLHttpRequest|child_process/);
  assert.doesNotMatch(source, /ph[a-z]_[A-Za-z0-9]{20,}/);
  assert.doesNotMatch(code, /posthog\.com|\.claude\b|homedir|credentials/i);
  assert.deepEqual([...code.matchAll(/fs\.(\w+)\(/g)].map((m) => m[1]).sort(), ['existsSync', 'existsSync', 'readFileSync', 'readFileSync', 'readFileSync', 'readFileSync', 'readdirSync', 'statSync']);
});
