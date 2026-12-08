import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

import { ConfigError, ENV_FILE, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { loadFacts } from '../../lib/product.mjs';
import { createRequire } from 'node:module';

import { bannedInWhatsNew, DOCTRINE_TEXT_CHECK, loadReleaseTextCheck, OLD_TEXT_CHECK, trainRelease, whatsNewRefusal } from '../../train/train-release.mjs';
import { analyticsSource, appEvents, main as tileCheck, OLD_ANALYTICS_LANDING, OLD_ANALYTICS_SOURCE } from '../../quality/tile-check.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { notHeld, oneSide, PRODUCT, productSettings } from '../../ci/test/fixtures/product.mjs';
import { loadReleaseFiles } from '../../train/release-files.mjs';
import { isAllowed } from '../../ci/test/fixtures/product/apps/web/src/test/doctrine/allowlist.js';
import { BANNED_TERMS, matchesTerm } from '../../ci/test/fixtures/product/apps/web/src/test/doctrine/blockedWords.js';

const ROOT = productRoot();
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const unset = () => null;
const factOf = (values) => (key) => values[key] ?? null;
const DOCTRINE = { terms: BANNED_TERMS, matches: matchesTerm, allowed: isAllowed };
const BESIDE = { prefix: 'rational-trains/', release: loadReleaseFiles({ fact: (key) => productSettings().get(key) ?? null }) };
// The first product's app folder: where its checkout installs the parser these made-up trees borrow.
const OLD_APP = path.dirname(OLD_ANALYTICS_SOURCE);
const parserFor = (source) => {
  try {
    createRequire(path.join(ROOT, source, 'package.json')).resolve('@babel/parser');
    return false;
  } catch {
    return `@babel/parser is not installed for ${source} in this checkout`;
  }
};

const FIRST_504 = [
  '- **ACME opens in one step.** The top bar and the menu appear at once, and a single ACME mark, in your own light or dark theme, shows while your page loads.',
  "- **Easier to tap on a phone.** The Help panel's title and its close button are no longer hidden under the top bar.",
].join('\n');
const CLEAN = '- **Easier to tap on a phone.** Small buttons now respond to a fingertip around them.';

function doctrineModule(dir, { exportAs = 'check' } = {}) {
  const url = (f) => pathToFileURL(path.join(PRODUCT, f)).href;
  const file = path.join(dir, 'product/release-text.mjs');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    [
      `import { isAllowed } from '${url('apps/web/src/test/doctrine/allowlist.js')}';`,
      `import { BANNED_TERMS, matchesTerm } from '${url('apps/web/src/test/doctrine/blockedWords.js')}';`,
      `${exportAs === 'default' ? 'export default function' : 'export function check'}(text) {`,
      '  const hits = [];',
      "  for (const line of String(text ?? '').split('\\n')) {",
      '    for (const { term, why } of BANNED_TERMS) {',
      "      if (!matchesTerm(line, term) || isAllowed(term, line.trim(), 'apps/web/src/content/release-notes.md')) continue;",
      '      const sentence = line.trim().split(/(?<=[.!?])\\s+/).find((s) => matchesTerm(s, term)) ?? line.trim();',
      '      hits.push({ term, sentence, why });',
      '    }',
      '  }',
      '  return hits;',
      '}',
      '',
    ].join('\n'),
  );
  return 'product/release-text.mjs';
}

function standIn(whatsNew) {
  const calls = [];
  const lines = [];
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    const a = args.join(' ');
    if (cmd !== 'git') throw new Error(`${cmd} ran`);
    if (a === 'status --porcelain --untracked-files=all' || a.startsWith('fetch ') || a.startsWith('log --merges') || a.startsWith('log --reverse')) return '';
    if (a === 'rev-parse --abbrev-ref HEAD') return 'train/0.5.1\n';
    if (a === 'rev-parse HEAD' || a === 'rev-parse origin/train/0.5.1') return 'c0ffee\n';
    if (a === 'show origin/main:VERSION') return '0.5.0.2\n';
    if (a === 'merge-base --is-ancestor origin/main HEAD') return '';
    throw new Error(`git ${a} ran`);
  };
  const body = `**Short name:** Watchlist\n**Version:** 0.5.1\n\n| # | car |\n|---|---|\n| 1 | #500: data |\n\n## What's new\n\n${whatsNew}\n\n## Rules\n`;
  return {
    calls,
    lines,
    args: {
      train: 504,
      dryRun: true,
      sh,
      lowerImpl: () => ({ run: 'stand-in', lowered: [], files: [], didNotRun: [], above: [], invalid: [] }),
      readTrainImpl: () => ({ title: 'Autopilot train: Watchlist', body, cars: [500] }),
      listDir: (d) => (d === 'changelog.d' ? ['500.md'] : []),
      readFile: (f) => {
        if (f === 'changelog.d/500.md') return '- **The watchlist** (#500).\n';
        throw new Error(`${f} read`);
      },
      writeFile: (f) => {
        throw new Error(`${f} written`);
      },
      today: () => '2026-10-24',
      log: (l) => lines.push(l),
    },
  };
}

const refusalOf = (fn) => {
  try {
    fn();
    return null;
  } catch (error) {
    return error.message;
  }
};

test('#1549 unset, or the facts off: the doctrine checks the What\'s new, as before', { skip: notHeld(...OLD_TEXT_CHECK) }, async () => {
  const unsetCheck = await loadReleaseTextCheck({ fact: unset, load: () => assert.fail('nothing is loaded for an unset key') });
  assert.equal(unsetCheck, DOCTRINE_TEXT_CHECK);
  assert.deepEqual(unsetCheck.check(FIRST_504), bannedInWhatsNew(FIRST_504));
  assert.deepEqual(unsetCheck.check(FIRST_504).map((h) => h.term), ['top', 'top']);
  const before = refusalOf(() => trainRelease(standIn(FIRST_504).args));
  assert.equal(before, whatsNewRefusal(bannedInWhatsNew(FIRST_504)), "the default is the old path: today's refusal, word for word");
  assert.equal(refusalOf(() => trainRelease({ ...standIn(FIRST_504).args, textCheck: unsetCheck })), before);

  const dir = tmp('rt-1549-off-');
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    fs.writeFileSync(path.join(dir, PRODUCT_FILE), 'RT_RELEASE_TEXT_CHECK=product/release-text.mjs\nRT_ANALYTICS_SOURCE=none\n');
    fs.writeFileSync(path.join(dir, ENV_FILE), 'RT_PRODUCT_FACTS=off\n');
    const settings = loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null } });
    const facts = loadFacts({ env: {}, settings });
    assert.equal(facts.on, false);
    assert.equal(await loadReleaseTextCheck({ fact: facts.get, root: dir, load: () => assert.fail('off loads nothing') }), DOCTRINE_TEXT_CHECK);
    assert.equal(analyticsSource(facts.get), OLD_ANALYTICS_SOURCE, 'and the tile check reads the old folder');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#1549 set to the product's module: the same What's new refused, the same hits", { skip: oneSide() }, async () => {
  const dir = tmp('rt-1549-module-');
  try {
    for (const exportAs of ['check', 'default']) {
      const file = doctrineModule(dir, { exportAs });
      const set = await loadReleaseTextCheck({ fact: factOf({ releaseTextCheck: file }), root: dir, load: (f) => import(`${pathToFileURL(f).href}?${exportAs}`) });
      assert.equal(set.by, file);
      assert.deepEqual(set.check(FIRST_504), bannedInWhatsNew(FIRST_504, DOCTRINE), `${exportAs}: the doctrine's own hits`);
      const run = standIn(FIRST_504);
      const message = refusalOf(() => trainRelease({ ...run.args, dryRun: false, textCheck: set }));
      assert.match(message, /^the train issue's What's new uses words the product's release text check forbids \(product\/release-text\.mjs, RT_RELEASE_TEXT_CHECK\): /);
      assert.match(message, /"top" in "- \*\*Easier to tap on a phone\.\*\* The Help panel's title and its close button are no longer hidden under the top bar\." \(Ranks instruments/);
      assert.doesNotMatch(message, /\n/, 'one line, as the CLI prints it');
      assert.ok(!run.calls.some(([cmd, sub]) => cmd === 'gh' || ['commit', 'push', 'rm', 'add'].includes(sub)), 'refused before anything is written');
      const clean = standIn(CLEAN);
      assert.equal(trainRelease({ ...clean.args, textCheck: set }).whatsNew, CLEAN);
      assert.ok(!clean.lines.some((l) => /not checked/.test(l)));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1549 none: nothing is checked, and the release says so', { skip: oneSide() }, async () => {
  const none = await loadReleaseTextCheck({ fact: factOf({ releaseTextCheck: 'none' }), load: () => assert.fail('none loads nothing') });
  assert.equal(none.check, null);
  const run = standIn(FIRST_504);
  const out = trainRelease({ ...run.args, textCheck: none });
  assert.equal(out.whatsNew, FIRST_504);
  assert.deepEqual(run.lines.filter((l) => /not checked/.test(l)), ["== the What's new is not checked: RT_RELEASE_TEXT_CHECK is none, the product forbids no words in its release text"]);
  const quiet = standIn(FIRST_504);
  const release = { version: 'VERSION', manifest: null, changelog: 'CHANGELOG.md', client: null, generate: null, generated: null, list: ['VERSION', 'CHANGELOG.md'] };
  const never = { check: () => assert.fail('no client notes, no check'), by: 'product/release-text.mjs' };
  assert.equal(trainRelease({ ...quiet.args, release, textCheck: never }).whatsNew, null);
  assert.ok(!quiet.lines.some((l) => /not checked/.test(l)));
});

test('#1549 a check that cannot answer refuses the release, never passes it', async () => {
  const dir = tmp('rt-1549-bad-');
  const write = (name, text) => {
    fs.writeFileSync(path.join(dir, name), text);
    return name;
  };
  const load = (file) => loadReleaseTextCheck({ fact: factOf({ releaseTextCheck: file }), root: dir });
  try {
    await assert.rejects(load('nowhere.mjs'), /^Error: RT_RELEASE_TEXT_CHECK names nowhere\.mjs, which could not be loaded \(.*\): the release refuses rather than check nothing$/);
    await assert.rejects(load(write('nothing.mjs', 'export const words = [];\n')), /exports neither check\(text\) nor a default function/);
    const answers = {
      'promise.mjs': ['export async function check() { return []; }\n', /answered check\(text\) with a promise/],
      'strings.mjs': ["export function check() { return ['top']; }\n", /answered check\(text\) with a list with an entry that is not \{ term, sentence, why \}/],
      'object.mjs': ['export function check() { return { hits: [] }; }\n', /answered check\(text\) with object, not a list/],
      'silent.mjs': ['export function check() {}\n', /answered check\(text\) with undefined, not a list/],
    };
    for (const [name, [text, refusal]] of Object.entries(answers)) {
      const check = await load(write(name, text));
      assert.throws(() => trainRelease({ ...standIn(CLEAN).args, ...BESIDE, textCheck: check }), refusal, name);
      assert.throws(() => check.check(CLEAN), /the release refuses rather than read it as nothing forbidden/, name);
    }
    assert.deepEqual((await load(write('empty.mjs', 'export const check = () => [];\n'))).check(FIRST_504), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#1549 the release imports nothing of the product's statically, and its command reads the key", () => {
  const source = read(`${systemPrefix()}train/train-release.mjs`);
  assert.doesNotMatch(source, /^import [^;]*from '(?:\.\.\/)+apps\//m);
  const entry = source.slice(source.indexOf('if (isMain(import.meta.url))'));
  assert.match(entry, /const textCheck = await loadReleaseTextCheck\(\);/);
  assert.match(entry, /trainRelease\(\{[^}]*\btextCheck \}\)/);
  assert.ok(entry.indexOf('loadReleaseTextCheck') > entry.indexOf('try {'), 'a refusal of the key is the CLI\'s one printed line, inside its try');
});

const md5 = (text) => crypto.createHash('md5').update(text, 'utf8').digest('hex');
const row = (object) => {
  const body = JSON.stringify(object);
  return `${body}|${md5(body)}`;
};
const trends = (events) => ({ kind: 'InsightVizNode', source: { kind: 'TrendsQuery', series: events.map((event) => ({ kind: 'EventsNode', event })), filterTestAccounts: true } });
const saved = (tiles) => {
  const file = path.join(tmp('rt-1549-tiles-'), 'tiles.txt');
  fs.writeFileSync(file, ['tile|md5', ...tiles.map((t, i) => row({ n: tiles.length, id: i + 1, short_id: `s${i + 1}`, ...t }))].join('\n') + '\n');
  return file;
};
const tree = (files) => {
  const root = tmp('rt-1549-tree-');
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
};
const capture = () => {
  const lines = [];
  return { lines, out: (l) => lines.push(l), err: (l) => lines.push(l) };
};

test('#1549 the tile check on the first product: the same result with the key set and unset', { skip: notHeld(OLD_ANALYTICS_SOURCE) }, () => {
  assert.equal(analyticsSource(unset), OLD_ANALYTICS_SOURCE);
  assert.equal(analyticsSource(factOf({ analyticsSource: OLD_ANALYTICS_SOURCE })), OLD_ANALYTICS_SOURCE);
  const before = appEvents();
  const after = appEvents({ source: OLD_ANALYTICS_SOURCE });
  assert.deepEqual([...after.sent], [...before.sent]);
  assert.deepEqual(after.problems, before.problems);
  assert.ok(before.sent.size >= 10);

  const tiles = path.join(systemRoot(), 'quality/fixtures/posthog-tiles-2026-10-10.txt');
  const today = capture();
  const set = capture();
  const code = tileCheck(['--tiles', tiles], { ...today, fact: unset });
  assert.equal(tileCheck(['--tiles', tiles], { ...set, fact: factOf({ analyticsSource: OLD_ANALYTICS_SOURCE }) }), code);
  assert.deepEqual(set.lines, today.lines);
  assert.match(today.lines.join('\n'), /^Tile check: \d+ saved insights/);
});

test('#1549 the tile check: none skips with a line, another folder is read, its parser from its package', { skip: parserFor(`${OLD_APP}/lib`) }, () => {
  const none = capture();
  assert.equal(tileCheck([], { ...none, fact: factOf({ analyticsSource: 'none' }) }), 0, 'no export asked for');
  assert.deepEqual(none.lines, ['== tile check: skipped: RT_ANALYTICS_SOURCE is none, the product sends no analytics events, so no event is owed a tile']);
  assert.throws(() => appEvents({ source: null }), /RT_ANALYTICS_SOURCE is none/);

  const root = tree({
    [`${OLD_APP}/lib/utils/analytics.js`]: "export function track(event, p) { posthog.capture(event, p); }\nexport function warn() { posthog.capture('lib_warning'); }\n",
    [`${OLD_APP}/lib/pages/Login.js`]: "import { track } from '../utils/analytics';\ntrack('lib_signup');\n",
    [`${OLD_APP}/src/pages/Old.js`]: "import { track } from '../utils/analytics';\ntrack('old_event');\n",
    [`${OLD_ANALYTICS_LANDING}/pages/index.astro`]: '<h1>ACME</h1>\n',
  });
  const { sent, problems } = appEvents({ root, source: `${OLD_APP}/lib` });
  assert.deepEqual(problems, []);
  assert.deepEqual([...sent.keys()].sort(), ['lib_signup', 'lib_warning'], 'its analytics module is the folder\'s own utils/analytics.js');
  const ok = capture();
  const tiles = saved([
    { name: 'Signups', dashboards: ['980670 ACME — production'], query: trends(['lib_signup']) },
    { name: 'Warnings', dashboards: ['980670 ACME — production'], query: trends(['lib_warning']) },
  ]);
  assert.equal(tileCheck(['--tiles', tiles, '--root', root], { ...ok, fact: factOf({ analyticsSource: `${OLD_APP}/lib` }) }), 0, ok.lines.join('\n'));
  assert.match(ok.lines.join('\n'), /== tile check: OK/);
  assert.doesNotMatch(ok.lines.join('\n'), /old_event/);

  const other = tree({ 'packages/web/src/pages/A.js': "import { track } from '../utils/analytics';\ntrack('a');\n" });
  // The parser resolves from the checkout's folder: the system's own repository installs one at its root.
  if (parserFor('packages/web/src')) {
    const missing = capture();
    assert.equal(tileCheck(['--tiles', tiles, '--root', other], { ...missing, fact: factOf({ analyticsSource: 'packages/web/src' }) }), 2);
    assert.match(missing.lines.join('\n'), /!! tile check: @babel\/parser is not installed for packages\/web\/src \(the package that holds it\)/);
  }

  const bad = capture();
  const refusal = 'Analytics source (RT_ANALYTICS_SOURCE) is not a plain path inside the repository, nor none';
  assert.equal(tileCheck(['--tiles', tiles], { ...bad, fact: () => { throw new ConfigError(refusal); } }), 2);
  assert.deepEqual(bad.lines, [`!! tile check: ${refusal}`]);
  const bug = new Error('a bug');
  assert.throws(() => tileCheck(['--tiles', tiles], { ...capture(), fact: () => { throw bug; } }), bug);
});

test('#1549 the tile check names the old folder once, as the unset value, and no package of the app', () => {
  const source = read(`${systemPrefix()}quality/tile-check.mjs`);
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  const app = path.dirname(OLD_ANALYTICS_SOURCE);
  for (const place of [`${app}/package.json`, `${app}/src/utils`]) assert.ok(!code.includes(place), place);
  assert.equal(code.split(`'${OLD_ANALYTICS_SOURCE}'`).length - 1, 1, 'one place: OLD_ANALYTICS_SOURCE');
});
