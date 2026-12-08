// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

import { missingAsset } from '../../quality/deploy-smoke.mjs';
import { startedOf, sweepRunRow } from '../../quality/write-sweep-run.mjs';
import { BORDER, el, inPage, SHADOW, text } from './fixtures/cut-dom.mjs';
import { fakePlaywright } from './fixtures/fake-playwright.mjs';
import { copySystem, notHeld } from './fixtures/product.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { sweepBuildOf } from '../sweep-build.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';

const skip = notHeld('tools/qa/sweep-lib.mjs');
const { allowedTarget, consoleLine, cutCheckOf, cutFinding, deviceOf, envIsDev, grade, guardDecision, isFigure, LANDSCAPE, OVERLAP_ALLOWED, overlappingAreas, pagesFrom, parseAccounts, PROFILES, renderReport, ROWS_PAGES, severityOf, slug, summary, tabChanged } = skip ? {} : await import('../../../tools/qa/sweep-lib.mjs');
const { cutTextInPage, sweep } = skip ? {} : await import('../../../tools/qa/sweep.mjs');
const { answerFor, fileFor, headerRules, matches, serve, ZONE_CACHE_CONTROL } = skip ? {} : await import('../../../tools/qa/serve.mjs');

test('the sweep signs in only on dev', { skip }, () => {
  for (const ok of ['http://127.0.0.1:4173', 'http://localhost:4173/app', 'https://1a2b3c4d.acme-app-9sa.pages.dev', 'https://train-0-5-1.acme-app-9sa.pages.dev/']) assert.equal(allowedTarget(ok).ok, true, ok);
  for (const no of ['https://app.acme.example', 'https://app.acme.example/app/dashboard', 'https://acme.example', 'http://example.com', 'https://acme-app-9sa.pages.dev.evil.com', 'http://1a2b.acme-app-9sa.pages.dev', 'not a url']) assert.equal(allowedTarget(no).ok, false, no);
  assert.match(allowedTarget('https://app.acme.example').why, /production/);
  assert.equal(envIsDev('VITE_SUPABASE_URL=https://exampledevprojectref.supabase.co\nVITE_X=1\n'), true);
  assert.equal(envIsDev('VITE_SUPABASE_URL="https://exampledevprojectref.supabase.co"'), true);
  assert.equal(envIsDev('VITE_SUPABASE_URL=https://exampleprodprojectrf.supabase.co\n'), false, 'production');
  assert.equal(envIsDev(''), false);
  assert.equal(guardDecision('https://exampledevprojectref.supabase.co/auth/v1/token?grant_type=password'), 'continue');
  assert.equal(guardDecision('https://exampleprodprojectrf.supabase.co/auth/v1/token?grant_type=password'), 'trip');
  assert.equal(guardDecision('https://abcdefghijklmnopqrst.supabase.co/rest/v1/x'), 'trip');
  assert.equal(guardDecision('https://exampledevprojectref.supabase.co.evil.com/x'), 'continue', 'not a supabase.co host: no data there');
  assert.equal(guardDecision('https://app.acme.example/rx/abc'), 'abort');
  assert.equal(guardDecision('http://127.0.0.1:4173/assets/index.js'), 'continue');
  assert.throws(() => pagesFrom('/app/x~_URL=https://app.acme.example'), /under \/app\//, 'no "~": the substitution delimiter');
});

// protects: the standing rule's profiles, pages and the three accounts
test('profiles, pages and accounts', { skip }, () => {
  assert.deepEqual(PROFILES.map((p) => [p.id, p.browser, p.device]), [['iphone-15', 'webkit', 'iPhone 15'], ['iphone-15-360', 'webkit', 'iPhone 15'], ['fold-7-inner', 'chromium', 'Galaxy Z Fold 7'], ['fold-7-outer', 'chromium', 'Galaxy Z Fold 7 Cover']]);
  assert.equal(PROFILES[1].viewport.width, 360);
  assert.deepEqual(pagesFrom(''), ['/app/dashboard', '/app/holdings/overview', '/app/holdings/dividends', '/app/holdings/holdings', '/app/my-ratio']);
  assert.deepEqual(pagesFrom('/app/library, /app/dashboard').slice(-1), ['/app/library']);
  assert.deepEqual(pagesFrom('/app/property, /app/valuables/, /app/holdings?tab=x, /app').slice(5), ['/app/property/overview', '/app/valuables/overview', '/app/holdings/overview?tab=x']);
  assert.throws(() => pagesFrom('https://app.acme.example/x'), /under \/app\//);
  assert.throws(() => pagesFrom('/admin'), /under \/app\//);
  const json = JSON.stringify({ test: { email: 't', password: 'p' }, admin: { email: 'a', password: 'p' }, rows: { email: 'r', password: 'p' } });
  assert.equal(parseAccounts(json).rows.email, 'r');
  assert.throws(() => parseAccounts(JSON.stringify({ test: { email: 't', password: 'p' } })), /no admin/);
  assert.equal(slug('/app/holdings/overview'), 'app-holdings-overview');
});

// protects: findings graded by the template's definitions, merged across profiles with the worst grade kept
test('grading, merging and the report', { skip }, () => {
  assert.equal(severityOf({ check: 'renders' }), 'P1');
  assert.equal(severityOf({ check: 'overflow' }), 'P2');
  assert.equal(severityOf({ check: 'unfold' }), 'P2');
  assert.equal(severityOf({ check: 'account' }), 'P2');
  assert.equal(severityOf({ check: 'redirect' }), 'P2');
  assert.equal(severityOf({ check: 'redirect-expected' }), 'P3');
  assert.equal(severityOf({ check: 'console', level: 'error' }), 'P2');
  assert.equal(severityOf({ check: 'console', level: 'warning' }), 'P3');
  assert.equal(severityOf({ check: 'tap-target', width: 30, height: 20 }), 'P2');
  assert.equal(severityOf({ check: 'tap-target', width: 40, height: 30 }), 'P3');
  assert.equal(severityOf({ check: 'tap-target', width: 35, height: 19, inline: true }), 'P3', 'a link in running text is exempt');
  const f = (profile, extra) => ({ profile, role: 'test', page: '/app/dashboard', check: 'overflow', what: 'scrolls sideways', ...extra });
  const t = (page, role, profile, width) => ({ profile, role, page, check: 'tap-target', what: 'button "x": hit area under 44 px', size: `${width}×40`, width, height: 40 });
  const graded = grade([f('iphone-15'), f('iphone-15-360'), f('fold-7-outer'), t('/app/my-ratio', 'admin', 'fold-7-inner', 40), t('/app/dashboard', 'test', 'iphone-15', 30)]);
  assert.equal(graded.length, 2);
  assert.deepEqual(graded[0].profiles, ['iphone-15', 'iphone-15-360', 'fold-7-outer']);
  assert.deepEqual([graded[1].pages, graded[1].roles, graded[1].size], [['/app/my-ratio', '/app/dashboard'], ['admin', 'test'], '30×40']);
  assert.deepEqual(summary(graded), { P1: 0, P2: 1, P3: 1, verdict: 'PASSED', line: 'P1 0, P2 1, P3 1' });
  assert.equal(summary(grade([{ profile: 'a', role: 'test', page: '/app/x', check: 'renders', what: 'sent to the sign-in page' }])).verdict, 'FAILED');
  const html = renderReport({ meta: { run: 'r', target: 'http://127.0.0.1:4173', branch: 'b', commit: 'c', profiles: ['iphone-15'], pages: ['/app/dashboard'], started: 's' }, graded, shots: ['shots/iphone-15/test/app-dashboard.png'] });
  assert.match(html, /<h1>Mobile sweep: PASSED<\/h1>/);
  assert.match(html, /scrolls sideways/);
  assert.match(html, /src="shots\/iphone-15\/test\/app-dashboard\.png"/);
  assert.doesNotMatch(renderReport({ meta: { run: 'r', target: 't', branch: '<b>', commit: 'c', profiles: [], pages: [], started: 's' }, graded: [], shots: [] }), /<b>/, 'escaped');
});

test('the static server, with the single-page fallback', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-'));
  try {
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<html>app</html>');
    fs.writeFileSync(path.join(dir, 'assets', 'index-a.js'), 'x');
    const root = path.resolve(dir);
    assert.equal(fileFor(root, '/assets/index-a.js'), path.join(root, 'assets', 'index-a.js'));
    assert.equal(fileFor(root, '/app/my-ratio?tab=1'), path.join(root, 'index.html'));
    assert.equal(fileFor(root, '/../../etc/passwd'), path.join(root, 'index.html'));
    assert.equal(fileFor(root, '/%2e%2e/%2e%2e/etc/passwd'), path.join(root, 'index.html'));
    const server = await serve(dir, 0);
    const { port } = server.address();
    const page = await fetch(`http://127.0.0.1:${port}/app/dashboard`);
    assert.equal(page.status, 200);
    assert.equal(await page.text(), '<html>app</html>');
    const js = await fetch(`http://127.0.0.1:${port}/assets/index-a.js`);
    assert.match(js.headers.get('content-type'), /javascript/);
    server.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the static server answers as Pages does: a missing asset, the single-page fallback, the caching", { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-pages-'));
  const servers = [];
  try {
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html>app</html>');
    fs.writeFileSync(path.join(dir, 'assets', 'Dividends-a.js'), 'export default 1;');
    fs.writeFileSync(path.join(dir, '_headers'), '# a comment\n/sw.js\n  Cache-Control: no-cache\n\n/workbox-*.js\n  Cache-Control: no-cache\n\nhttps://:project.pages.dev/*\n  X-Robots-Tag: noindex\n');
    fs.writeFileSync(path.join(dir, 'sw.js'), 'self.x = 1;');
    const root = path.resolve(dir);
    assert.deepEqual(headerRules(fs.readFileSync(path.join(dir, '_headers'), 'utf8')), [{ pattern: '/sw.js', headers: { 'cache-control': 'no-cache' } }, { pattern: '/workbox-*.js', headers: { 'cache-control': 'no-cache' } }]);
    for (const [pattern, p, want] of [['/sw.js', '/sw.js', true], ['/sw.js', '/sw.jsx', false], ['/workbox-*.js', '/workbox-286c0b39.js', true], ['/workbox-*.js', '/workbox-.js', true], ['/workbox-*.js', '/workbox.js', false], ['/workbox-*.js', '/assets/workbox-a.js', false], ['/a/*/c*', '/a/b/c', true], ['/a/*/c*', '/a/bc', false], ['/*', '/anything/at/all', true]]) assert.equal(matches(pattern, p), want, `${pattern} ${p}`);

    assert.deepEqual(answerFor(root, '/assets/Dividends-gone.js'), { file: path.join(root, 'index.html'), status: 200 });
    const server = await serve(dir, 0);
    servers.push(server);
    const at = `http://127.0.0.1:${server.address().port}`;
    const before = await missingAsset(at);
    assert.equal(before.ok, false);
    assert.match(before.why, /^200 text\/html; charset=utf-8: the app's page/);
    const fallback = await fetch(`${at}/assets/Dividends-gone.js`);
    assert.equal(fallback.headers.get('cache-control'), ZONE_CACHE_CONTROL, 'kept for four hours, as app.acme.example keeps it');
    assert.equal(ZONE_CACHE_CONTROL, 'public, max-age=14400, must-revalidate');

    fs.writeFileSync(path.join(dir, 'assets', '404.html'), '<!doctype html><p>Not found.</p>');
    assert.deepEqual(answerFor(root, '/assets/Dividends-gone.js'), { file: path.join(root, 'assets', '404.html'), status: 404 });
    assert.deepEqual(answerFor(root, '/assets/deeper/x.js'), { file: path.join(root, 'assets', '404.html'), status: 404 });
    assert.deepEqual(answerFor(root, '/app/my-ratio?tab=1'), { file: path.join(root, 'index.html'), status: 200 });
    assert.deepEqual(answerFor(root, '/'), { file: path.join(root, 'index.html'), status: 200 });
    assert.equal(fileFor(root, '/../../etc/404.html'), path.join(root, 'index.html'), 'a 404.html is looked for inside the build only');
    const after = await missingAsset(at);
    assert.equal(after.ok, true, after.why);
    const missing = await fetch(`${at}/assets/Dividends-gone.js`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('cache-control'), 'no-store');
    assert.equal(missing.headers.get('etag'), null);
    const route = await fetch(`${at}/app/dashboard`);
    assert.equal(route.status, 200);
    assert.equal(await route.text(), '<!doctype html><html>app</html>');

    const js = await fetch(`${at}/assets/Dividends-a.js`);
    assert.equal(js.headers.get('content-type'), 'application/javascript');
    assert.equal(js.headers.get('cache-control'), ZONE_CACHE_CONTROL);
    const etag = js.headers.get('etag');
    assert.match(etag, /^"[0-9a-f]{40}"$/);
    assert.equal((await fetch(`${at}/assets/Dividends-a.js`, { headers: { 'if-none-match': etag } })).status, 304);
    assert.equal((await fetch(`${at}/assets/Dividends-a.js`, { headers: { 'if-none-match': '"other"' } })).status, 200);
    assert.equal((await fetch(`${at}/sw.js`)).headers.get('cache-control'), 'no-cache');
  } finally {
    for (const s of servers) s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the console check: cut-off requests are judged on the whole line', { skip }, () => {
  const id = '00000000-0000-4000-8000-000000000000';
  // What Playwright's WebKit backend hands `pageerror` for WebKit's own console line: the text split at its
  // first colon (the URL's), so the message starts at the host with one slash.
  const cut = (query) => `/exampledevprojectref.supabase.co/rest/v1/${query} due to access control checks.`;
  const terms = cut(`terms_acceptances?select=terms_version&user_id=eq.${id}&terms_version=eq.2026-09-24&limit=1`);
  const owned = cut(`holdings_accounts?select=id&user_id=eq.${id}`);
  assert.ok(`uncaught: ${terms}`.length > 160, 'the Terms read is the long one');
  assert.equal(consoleLine(terms, { loaded: false, uncaught: true }), null, 'the Terms check, cut off');
  assert.equal(consoleLine(owned, { loaded: false, uncaught: true }), null, 'a short one, cut off');
  assert.equal(consoleLine(`Fetch API cannot load https:/${terms}`, { loaded: false }), null, 'the same, as a console line');
  assert.equal(consoleLine(terms, { loaded: true, uncaught: true }), `uncaught: ${terms.slice(0, 160)}`);
  const own = `TypeError: undefined is not an object (evaluating 'a.b') ${'x'.repeat(200)}`;
  assert.equal(consoleLine(own, { loaded: false, uncaught: true }), `uncaught: ${own.slice(0, 160)}`);
  assert.equal(consoleLine('Failed  to\nload resource: the server responded with a status of 404 ()', { loaded: false }), 'Failed to load resource: the server responded with a status of 404 ()');
  const src = fs.readFileSync(new URL('../../../tools/qa/sweep.mjs', import.meta.url), 'utf8');
  assert.match(src, /page\.on\('console'[\s\S]{0,300}?consoleLine\(/);
  assert.match(src, /page\.on\('pageerror'[\s\S]{0,300}?consoleLine\(/);
});

// protects: a sweep's journal row: counts and verdict from findings.json, cost from billed time, NO-REPORT without findings
test("a sweep's row", () => {
  assert.equal(startedOf('2026-10-09T01-30-00Z_main_e25802ae_sweep_ab12cd'), '2026-10-09T01:30:00Z');
  const findings = { verdict: 'PASSED', P1: 0, P2: 2, P3: 7, profiles: ['iphone-15', 'fold-7-inner'], pages: ['/app/dashboard'] };
  const row = sweepRunRow({ findings, run: '2026-10-09T01-30-00Z_main_x_sweep_1', status: '0', buildSeconds: '300', provisionSeconds: '50', wallSeconds: '420', report: 'https://r', recordedAt: 't' });
  assert.deepEqual([row.verdict, row.p1, row.p2, row.p3, row.profiles, row.exit_code, row.cost_usd, row.report_url], ['PASSED', 0, 2, 7, 'iphone-15,fold-7-inner', 0, '0.117', 'https://r']);
  const none = sweepRunRow({ findings: null, run: 'x', status: '1', buildSeconds: '', report: 'https://r' });
  assert.deepEqual([none.verdict, none.p1, none.cost_usd, none.report_url], ['NO-REPORT', null, null, null]);
  assert.equal(sweepRunRow({ findings: { verdict: 'PASSED', findings: [] }, verdict: 'NO-REPORT', run: 'x' }).verdict, 'NO-REPORT');
  assert.equal(sweepRunRow({ findings: { verdict: 'PASSED', findings: [] }, run: 'x' }).verdict, 'PASSED', 'no override given: the file');
  const wrapper = fs.readFileSync(new URL('../cloud-sweep.sh', import.meta.url), 'utf8');
  assert.match(wrapper, /write-sweep-run\.mjs [^\n]*--verdict "\$verdict"/, "the journal gets the wrapper's verdict");
  assert.ok(wrapper.indexOf('verdict=$(cat "$tmp/verdict")') < wrapper.indexOf('write-sweep-run.mjs --run'), 'read before the writer runs');
});

/** Two rows of 24 px filter chips, each reaching 44 up and down only (TOUCH_HIT_AREA_TALL), `rowGap` px apart. */
function chipRows(rowGap) {
  const chip = (what, left, top) => ({ what, left, right: left + 60, top: top - 10, bottom: top + 24 + 10, inside: [] });
  const second = 24 + rowGap;
  return [chip('div[role=button] "All"', 0, 0), chip('div[role=button] "Stocks"', 76, 0), chip('div[role=button] "ETFs"', 0, second), chip('div[role=button] "Bonds"', 76, second)];
}

test('#971: neighbours whose hit areas overlap', { skip }, () => {
  const before = overlappingAreas(chipRows(16));
  assert.deepEqual(before.map((o) => [o.a, o.b, o.width, o.height]), [
    ['div[role=button] "All"', 'div[role=button] "ETFs"', 60, 4],
    ['div[role=button] "Stocks"', 'div[role=button] "Bonds"', 60, 4],
  ]);
  const found = grade(before.map((o) => ({ profile: 'iphone-15', role: 'admin', page: '/app/holdings-admin', check: 'overlap', what: `${o.a} and ${o.b}: hit areas overlap`, size: `${o.width}×${o.height}`, width: o.width, height: o.height })));
  assert.deepEqual(found.map((f) => [f.severity, f.size]), [['P2', '60×4'], ['P2', '60×4']]);
  assert.equal(severityOf({ check: 'overlap', width: 60, height: 3 }), 'P3', 'under 4 px either way: polish');
  // The rows stand 20 px apart, 44 from centre to centre.
  assert.deepEqual(overlappingAreas(chipRows(20)), []);
  assert.deepEqual(overlappingAreas(chipRows(19)), []);
  const nested = [{ what: 'a "row"', left: 0, top: 0, right: 300, bottom: 48, inside: [] }, { what: 'button "Edit"', left: 250, top: 2, right: 294, bottom: 46, inside: [0] }];
  assert.deepEqual(overlappingAreas(nested), []);
  const card = { left: 0, top: 0, right: 340, bottom: 160 };
  const sign = { left: 314, top: 14, right: 334, bottom: 34 };
  const laid = [{ what: 'a "Dividends, monthly"', ...card, box: card, inside: [] }, { what: 'button "About Dividend income"', left: 302, top: 2, right: 343, bottom: 46, box: sign, inside: [] }];
  assert.deepEqual(overlappingAreas(laid), []);
  assert.equal(overlappingAreas([laid[0], { ...laid[1], box: { left: 338, top: 14, right: 358, bottom: 34 } }]).length, 1);
  const bar = [{ what: 'button "Menu"', left: 0, top: 0, right: 44, bottom: 56, chrome: true, inside: [] }, { what: 'a "Holdings"', left: 0, top: 40, right: 200, bottom: 90, inside: [] }];
  assert.deepEqual(overlappingAreas(bar), []);
  assert.equal(overlappingAreas(bar.map((x) => ({ ...x, chrome: true }))).length, 1, 'two in the chrome are neighbours');
  assert.deepEqual(pagesFrom('/app/holdings-admin?tab=projected-dividends').at(-1), '/app/holdings-admin?tab=projected-dividends');
  assert.throws(() => pagesFrom('/app/x?tab=<script>'), /under \/app\//);
  const allowed = [{ page: '/app/holdings-admin', a: '"ETFs"', b: '"All"', why: 'a test entry' }];
  assert.equal(overlappingAreas(chipRows(16), { page: '/app/holdings-admin', allowed }).length, 1);
  assert.equal(overlappingAreas(chipRows(16), { page: '/app/dashboard', allowed }).length, 2);
  for (const x of OVERLAP_ALLOWED) assert.ok(x.page && x.a && x.b && x.why?.length > 20, JSON.stringify(x));
});

/** Playwright's descriptors as the fake has them: the Fold 7's inner screen upright, 932 x 1040, and no landscape entry. */
const FOLD = { viewport: { width: 932, height: 1040 }, screen: { width: 932, height: 1040 }, userAgent: 'fold', deviceScaleFactor: 2.5, isMobile: true, hasTouch: true, defaultBrowserType: 'chromium' };
const DEVICES = { 'iPhone 15': { viewport: { width: 393, height: 659 }, isMobile: true, hasTouch: true }, 'Galaxy Z Fold 7': FOLD, 'Galaxy Z Fold 7 Cover': { viewport: { width: 344, height: 882 }, isMobile: true, hasTouch: true } };

test('#1261: the unfold keeps the tab by its place, whatever its words', { skip }, () => {
  assert.equal(tabChanged({ tab: 'All', place: 0 }, { tab: 'All accounts', place: 0 }), null);
  assert.equal(tabChanged({ tab: 'IKE', place: 2 }, { tab: 'IKE', place: 2 }), null);
  assert.equal(tabChanged({ tab: 'IKE', place: 2 }, { tab: 'All accounts', place: 0 }), 'the tab "IKE" became "All accounts"');
  assert.equal(tabChanged({ tab: 'IKE', place: 2 }, { tab: null, place: -1 }), 'the tab "IKE" is no longer selected');
  assert.equal(tabChanged({ tab: null, place: -1 }, { tab: 'All', place: 0 }), null);
});

test('#1166: the landscape descriptor, own or turned', { skip }, () => {
  assert.deepEqual({ ...LANDSCAPE }, { id: 'fold-7-inner-landscape', browser: 'chromium', device: 'Galaxy Z Fold 7 landscape', portrait: 'Galaxy Z Fold 7' });
  assert.ok(Object.isFrozen(LANDSCAPE));
  assert.ok(!PROFILES.some((p) => p.id === LANDSCAPE.id || p.device === LANDSCAPE.device));
  const turned = deviceOf(DEVICES, LANDSCAPE);
  assert.deepEqual(turned, { ...FOLD, viewport: { width: 1040, height: 932 }, screen: { width: 1040, height: 932 } });
  assert.deepEqual(FOLD.viewport, { width: 932, height: 1040 }, 'the upright descriptor is not turned in place');
  assert.equal('screen' in deviceOf({ 'Galaxy Z Fold 7': { viewport: { width: 932, height: 1040 } } }, LANDSCAPE), false);
  const own = { viewport: { width: 1040, height: 900 }, isMobile: true, hasTouch: true };
  assert.equal(deviceOf({ ...DEVICES, 'Galaxy Z Fold 7 landscape': own }, LANDSCAPE), own);
  assert.equal(deviceOf(DEVICES, PROFILES[0]), DEVICES['iPhone 15']);
  assert.equal(deviceOf({}, PROFILES[0]), null);
  assert.equal(deviceOf({ 'iPhone 15': DEVICES['iPhone 15'] }, LANDSCAPE), null);
  assert.equal(deviceOf(undefined, LANDSCAPE), null);
});

test('#1166: the Fold 7 landscape pass runs and is graded like a profile', { skip }, async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-landscape-'));
  try {
    const figure = { what: 'p.kpi-value', text: '+262,985 PLN', ellipsis: false, how: 'cut', past: 20 };
    const title = { what: 'h6.kpi-title', text: 'Portfolio Value', ellipsis: true, how: 'cut', past: 12 };
    const found = (name, { width }) => {
      if (name === 'cutTextInPage') return width === 1040 ? [figure, title] : width === 360 ? [figure] : null;
      if (name === 'tapTargetsInPage' && width === 1040) return [{ what: 'button "Menu"', width: 20, height: 20, inline: false }];
      return null;
    };
    const { pw, contexts } = fakePlaywright({ devices: DEVICES, found });
    const pages = ['/app/dashboard', ROWS_PAGES[0]];
    const accounts = { test: { email: 't@x', password: 'p1' }, admin: { email: 'a@x', password: 'p2' }, rows: { email: 'r@x', password: 'p3' } };
    const result = await sweep({ base: 'http://127.0.0.1:4173', out, pages, accounts, meta: { run: 'r', target: 'http://127.0.0.1:4173', branch: 'b', commit: 'c', started: 'now' }, pw });

    assert.deepEqual(result.profiles, ['iphone-15', 'iphone-15-360', 'fold-7-inner', 'fold-7-outer', 'fold-7-unfold', 'fold-7-inner-landscape']);
    const wide = contexts.filter((c) => c.options.viewport.width === 1040);
    assert.equal(wide.length, 3);
    for (const c of wide) assert.deepEqual([c.browser, c.options.viewport.height, c.options.screen, c.options.isMobile, c.options.hasTouch], ['chromium', 932, { width: 1040, height: 932 }, true, true]);
    assert.deepEqual(result.shots.filter((s) => s.startsWith('shots/fold-7-inner-landscape/')), ['shots/fold-7-inner-landscape/test/app-dashboard.png', 'shots/fold-7-inner-landscape/test/app-holdings-overview.png', 'shots/fold-7-inner-landscape/admin/app-dashboard.png', 'shots/fold-7-inner-landscape/admin/app-holdings-overview.png', 'shots/fold-7-inner-landscape/rows/app-holdings-overview.png']);

    const row = (check) => result.findings.find((f) => f.check === check);
    const cut = row('cut-figure');
    assert.deepEqual([cut.severity, cut.what], ['P2', 'p.kpi-value "+###,### PLN": a figure cut by its box']);
    assert.deepEqual(cut.profiles, ['iphone-15-360', 'fold-7-inner-landscape']);
    assert.deepEqual([cut.roles, cut.pages], [['test', 'admin', 'rows'], ['/app/dashboard', '/app/holdings/overview']]);
    assert.deepEqual([row('ellipsis').severity, row('ellipsis').profiles], ['P3', ['fold-7-inner-landscape']]);
    assert.deepEqual([row('tap-target').severity, row('tap-target').profiles], ['P2', ['fold-7-inner-landscape']]);
    assert.deepEqual([result.P1, result.P2, result.P3, result.verdict], [0, 2, 1, 'PASSED']);
    const written = JSON.parse(fs.readFileSync(path.join(out, 'findings.json'), 'utf8'));
    assert.ok(written.profiles.includes('fold-7-inner-landscape'));
    assert.match(fs.readFileSync(path.join(out, 'report.html'), 'utf8'), /iphone-15-360, fold-7-inner-landscape/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

// Geometry in viewport px; each card 160 wide, its text measured as the browser measured it.
function overviewCards() {
  const card = (left, top, style, ...children) => el({ cls: 'MuiPaper-root kpi-card', style, box: { left, top, right: left + 160, bottom: top + 100 } }, ...children);
  const line = (left, top, right) => ({ left, top, right, bottom: top + 24 });
  const p = (cls, t) => el({ tag: 'p', cls, box: { left: 0, top: 0, right: 0, bottom: 0 } }, t);
  return el(
    { tag: 'body', box: { left: 0, top: 0, right: 1040, bottom: 932 } },
    // 1. Clipped by its card: 20 px past the card's padding edge.
    card(16, 100, { overflowX: 'hidden', ...SHADOW }, p('kpi-value', text('+262,985 PLN', line(24, 150, 196)))),
    // 2. Running past a drawn card's border, nothing clipping it.
    card(192, 100, BORDER, p('kpi-value', text('552,731 PLN', line(200, 150, 372)))),
    // 3. A title its own block shortens with an ellipsis, on purpose.
    card(368, 100, { overflowX: 'hidden', ...SHADOW }, el({ tag: 'h6', cls: 'kpi-title', style: { overflowX: 'hidden', textOverflow: 'ellipsis' }, box: { left: 376, top: 110, right: 520, bottom: 134 } }, text('Portfolio Value over the year', line(376, 110, 560)))),
    // 4. A figure that wraps onto a second line inside its card: whole, nothing to report.
    card(544, 100, { overflowX: 'hidden', ...SHADOW }, p('kpi-value', text('+262,985 PLN', line(552, 140, 690), line(552, 164, 610)))),
    // 5. A figure shortened by an ellipsis is still a cut figure.
    card(720, 100, { overflowX: 'hidden', ...SHADOW }, el({ tag: 'h4', cls: 'kpi-value', style: { overflowX: 'hidden', textOverflow: 'ellipsis' }, box: { left: 728, top: 140, right: 872, bottom: 164 } }, text('18,019 PLN', line(728, 140, 900)))),
    // 6. Words cut hard by their card, no ellipsis.
    card(16, 300, { overflowX: 'hidden', ...SHADOW }, p('caption', text('Dividends received this year', line(24, 350, 230)))),
    // 7. Within 2 px of the edge: rounding, not a cut.
    card(192, 300, { overflowX: 'hidden', ...SHADOW }, p('kpi-value', text('1,234 PLN', line(200, 350, 354)))),
    // 8. In a table that scrolls sideways: scrolled, not cut, though the card around it clips.
    card(368, 300, { overflowX: 'hidden', ...SHADOW }, el({ cls: 'table-scroll', style: { overflowX: 'auto' }, box: { left: 368, top: 300, right: 528, bottom: 400 } }, p('cell', text('9,876,543 PLN', line(376, 350, 700))))),
    // 9. A closed drawer: wholly outside the box that clips it.
    el({ cls: 'drawer', style: { overflowX: 'hidden' }, box: { left: 0, top: 500, right: 280, bottom: 900 } }, p('item', text('Holdings 2026', line(-300, 520, -100)))),
    // 10. A screen reader's visually hidden text: a 1 px clipping box.
    el({ tag: 'span', cls: 'sr-only', style: { overflowX: 'hidden' }, box: { left: 300, top: 500, right: 301, bottom: 501 } }, text('Total value 552,731 PLN', line(300, 500, 480))),
    // 11. Chart text and text kept from screen readers are not read.
    el({ tag: 'svg', style: { overflowX: 'hidden' }, box: { left: 600, top: 500, right: 700, bottom: 600 } }, el({ tag: 'text', box: { left: 600, top: 500, right: 700, bottom: 600 } }, text('100,000', line(600, 500, 760)))),
    card(720, 500, { overflowX: 'hidden', ...SHADOW }, el({ tag: 'span', attrs: { 'aria-hidden': 'true' }, box: { left: 728, top: 540, right: 760, bottom: 564 } }, text('≈ 18,019 PLN', line(728, 540, 960)))),
  );
}

test('#1166: a figure cut inside its card, the deliberate ellipsis apart, the wrap quiet', { skip }, () => {
  const found = inPage(overviewCards(), cutTextInPage);
  assert.deepEqual(found, [
    { what: 'p.kpi-value', text: '+262,985 PLN', ellipsis: false, how: 'cut', past: 20 },
    { what: 'p.kpi-value', text: '552,731 PLN', ellipsis: false, how: 'spill', past: 20 },
    { what: 'h6.kpi-title', text: 'Portfolio Value over the year', ellipsis: true, how: 'cut', past: 40 },
    { what: 'h4.kpi-value', text: '18,019 PLN', ellipsis: true, how: 'cut', past: 28 },
    { what: 'p.caption', text: 'Dividends received this year', ellipsis: false, how: 'cut', past: 54 },
  ]);
  assert.equal(typeof globalThis.document, 'undefined');

  const graded = grade(found.map((c) => ({ profile: 'fold-7-inner-landscape', role: 'test', page: '/app/holdings/overview', ...cutFinding(c) })));
  assert.deepEqual(
    graded.map((f) => [f.severity, f.check, f.what]),
    [
      ['P2', 'cut-figure', 'p.kpi-value "+###,### PLN": a figure cut by its box'],
      ['P2', 'cut-figure', 'p.kpi-value "###,### PLN": a figure runs out of its box'],
      ['P2', 'cut-figure', 'h4.kpi-value "##,### PLN": a figure cut by its box'],
      ['P2', 'cut-text', 'p.caption "Dividends received this year": cut by its box'],
      ['P3', 'ellipsis', 'h6.kpi-title "Portfolio Value over the year": shortened by its ellipsis'],
    ],
  );
  assert.ok(graded.every((f) => !/"[^"]*\d/.test(f.what)), 'no amount in any finding (an h4 is a tag, not a figure)');
  assert.deepEqual(summary(graded), { P1: 0, P2: 4, P3: 1, verdict: 'PASSED', line: 'P1 0, P2 4, P3 1' });

  const wrapped = (right) => el({ tag: 'body', box: { left: 0, top: 0, right: 1040, bottom: 932 } }, el({ cls: 'kpi-card', style: { overflowX: 'hidden', ...SHADOW }, box: { left: 544, top: 100, right: 704, bottom: 200 } }, el({ tag: 'p', cls: 'kpi-value', box: { left: 0, top: 0, right: 0, bottom: 0 } }, text('+262,985 PLN', { left: 552, top: 140, right: 690, bottom: 164 }, { left: 552, top: 164, right, bottom: 188 }))));
  assert.deepEqual(inPage(wrapped(610), cutTextInPage), []);
  assert.deepEqual(inPage(wrapped(720), cutTextInPage).map((c) => [c.how, c.past]), [['cut', 16]]);
});

// protects: what counts as a figure, which decides a cut text's P2 `cut-figure` against an ellipsis's P3
test('#1166: what a figure is', { skip }, () => {
  for (const t of ['552,731 PLN', '+262,985 PLN', '−1.2%', '$12.3k', '≈ 18,019 PLN', '1 234,56 zł', 'PLN', 'zł', '€', '(1,200)']) assert.equal(isFigure(t), true, t);
  for (const t of ['Dividends 2026', 'Portfolio Value', '', 'Q3 2026 income', 'PLNX']) assert.equal(isFigure(t), false, t);
  // The DOM's text is whole under an ellipsis (the browser draws the "…"): a figure is still a cut figure.
  assert.equal(cutCheckOf({ text: '552,731 PLN', ellipsis: true }), 'cut-figure');
  assert.equal(cutCheckOf({ text: 'Portfolio Value', ellipsis: true }), 'ellipsis');
  assert.equal(cutCheckOf({ text: 'Portfolio Value', ellipsis: false }), 'cut-text');
  assert.deepEqual(['cut-figure', 'cut-text', 'ellipsis'].map((check) => severityOf({ check })), ['P2', 'P2', 'P3']);
  assert.equal(cutFinding({ what: 'p', text: 'against 18,019 PLN paid in', ellipsis: false }).what, 'p "against ##,### PLN paid in": cut by its box', 'words carry no amount either');
});

const KEPT = new Set(['lib', 'ci', 'cloud-reviewer']);
/** @param {string} rel */
const outsideKept = (rel) => rel !== '' && !KEPT.has(rel.split('/')[0]) && fs.statSync(path.join(systemRoot(), rel.split('/')[0])).isDirectory();

/** A product with the system's copy, its app at app/, a stand-in QA folder and stand-in pnpm, npm, gcloud and bq. @param {string} conf @param {string} lockfile */
function sweepBox(conf, lockfile = 'pnpm-lock.yaml') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-build-1937-')));
  copySystem(path.join(dir, SYSTEM_FOLDER), { tests: false, skip: outsideKept });
  const write = (rel, text, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text, { mode });
  };
  write('rational-trains.product.conf', `RT_APP_DIR=app\nRT_QA_DIR=qa\nRT_FLAG_REGISTRY=none\n${conf}`);
  write(lockfile, '');
  write('app/package.json', '{}');
  write('qa/sweep-lib.mjs', 'export const allowedTarget = () => ({ ok: true });\nexport const pagesFrom = () => [];\n');
  for (const pm of ['pnpm', 'npm']) write(`.bin/${pm}`, `#!/usr/bin/env bash\necho "${pm} $* in $PWD" >> "${dir}/.calls"\nmkdir -p build && echo ${pm} > build/by\n`, 0o755);
  write('.bin/gcloud', `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${dir}/.gcloud"\nif [ "$1 $2 $3" = "beta builds submit" ]; then while [ $# -gt 0 ]; do [ "$1" = --config ] && cp "$2" "${dir}/.cloudbuild.yaml"; shift; done; exit 0; fi\nexit 1\n`, 0o755);
  write('.bin/bq', `#!/usr/bin/env bash\necho "$*" >> "${dir}/.bq"\nexit 1\n`, 0o755);
  write(`${SYSTEM_FOLDER}/ci/lib.sh`, 'pack_source() { : > "$1/source.tgz"; }\nensure_runner() { echo runner:stand-in; }\n');
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
  const env = (vars = {}) => ({ PATH: `${path.join(dir, '.bin')}:${process.env.PATH}`, HOME: path.join(dir, '.home'), ...NAMES_ENV, ...vars });
  const read = (rel) => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), 'utf8') : null);
  /** sweep-build.mjs as the build step runs it, at the upload's root. @param {Record<string, string>} [vars] */
  const build = (vars) => spawnSync(process.execPath, [`${SYSTEM_FOLDER}/ci/sweep-build.mjs`, '--app', 'app', '--out', 'out', '--log', 'build.log'], { cwd: dir, encoding: 'utf8', env: env(vars) });
  return { dir, env, read, build, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("[1937-0536df] RT_SWEEP_BUILD unset: the product adapter's build script, pnpm or npm by the root, its folder build", () => {
  for (const [lockfile, pm] of [['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'npm']]) {
    const box = sweepBox('', lockfile);
    try {
      assert.deepEqual(sweepBuildOf(box.dir, { value: null, install: null }), { folder: 'build', command: `${pm} run build`, from: "RT_SWEEP_BUILD unset: the product adapter's build script" });
      const r = box.build();
      assert.equal(r.status, 0, r.stderr);
      assert.equal(box.read('.calls'), `${pm} run build in ${box.dir}/app\n`);
      assert.equal(box.read('out/by'), `${pm}\n`, 'build is copied');
    } finally {
      box.cleanup();
    }
  }
});

test('[1937-4e5364] RT_SWEEP_BUILD set: its command in RT_APP_DIR, its folder copied; none builds nothing; no folder fails naming it', () => {
  const box = sweepBox('RT_SWEEP_BUILD=site mkdir -p site && pwd > site/where\n');
  try {
    const r = box.build();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(box.read('out/where'), `${box.dir}/app\n`);
    assert.equal(box.read('.calls'), null, 'no package manager runs');
    const none = box.build({ RT_SWEEP_BUILD: 'none' });
    assert.deepEqual([none.status, none.stdout], [0, '== RT_SWEEP_BUILD is none: nothing to build\n']);
    const empty = box.build({ RT_SWEEP_BUILD: 'dist true' });
    assert.equal(empty.status, 1);
    assert.equal(empty.stderr, `== the sweep's build left no ${box.dir}/app/dist: RT_SWEEP_BUILD=dist true names the folder it writes\n`);
    const failed = box.build({ RT_SWEEP_BUILD: 'dist echo broke; exit 3' });
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /broke/, "the build's log tail");
    assert.equal(box.build({ RT_SWEEP_BUILD: 'dist' }).status, 1, 'a folder with no command is refused');
  } finally {
    box.cleanup();
  }
});

test("[1937-4e5364] the launcher hands the build step the environment's RT_SWEEP_BUILD over the product file's", () => {
  const box = sweepBox('RT_SWEEP_BUILD=build pnpm run build\nRT_APP_ENV_SECRET=none\n');
  try {
    const launch = (vars, ...args) => spawnSync('bash', [`${SYSTEM_FOLDER}/ci/cloud-sweep.sh`, ...args], { cwd: box.dir, encoding: 'utf8', env: box.env(vars) });
    launch({ RT_SWEEP_BUILD: 'out mkdir -p out && echo env > out/from' });
    const sent = /~_SWEEP_BUILD=([^~]*)~/.exec(box.read('.gcloud') ?? '')?.[1];
    assert.equal(sent, 'out mkdir -p out && echo env > out/from', 'the substitution carries the environment');
    assert.match(box.read('.cloudbuild.yaml') ?? '', /- id: build\n(?: {4}.*\n)*? {6}- 'RUN_SWEEP_BUILD=\$\{_SWEEP_BUILD\}'\n/, "the build step's environment");
    assert.equal(box.read('.bq'), null, 'no journal write');
    const line = fs.readFileSync(path.join(box.dir, SYSTEM_FOLDER, 'ci/sweep-build.sh'), 'utf8').split('\n').find((l) => l.includes('sweep-build.mjs'));
    const step = (value) => spawnSync('bash', ['-c', `set -euo pipefail\napp=app\nsrc=${JSON.stringify(path.join(box.dir, 'src'))}\nmkdir -p "$src"\n${line}`], { cwd: box.dir, encoding: 'utf8', env: box.env({ RUN_SWEEP_BUILD: value }) });
    assert.equal(step(String(sent)).status, 0);
    assert.equal(box.read('src/sweep-build/from'), 'env\n', "the build ran the environment's command, not the file's");
    assert.equal(box.read('.calls'), null);
    fs.rmSync(path.join(box.dir, 'src'), { recursive: true });
    assert.equal(step('').status, 0);
    assert.equal(box.read('src/sweep-build/by'), 'pnpm\n', "empty is unset: the file's");
    fs.rmSync(path.join(box.dir, '.gcloud'));
    const refused = launch({ RT_SWEEP_BUILD: 'none' });
    assert.equal(refused.status, 64);
    assert.match(refused.stderr, /RT_SWEEP_BUILD is none: the product builds nothing to sweep, so the sweep takes --url/);
    assert.equal(box.read('.gcloud'), null, 'nothing goes up');
  } finally {
    box.cleanup();
  }
});

test('[1937-4e5364] the launcher hands on the build in force whole: RT_PRODUCT_FACTS=off, an install command from the environment', () => {
  for (const [conf, lockfile, vars, want] of [
    ['RT_SWEEP_BUILD=dist npm run build:site\n', 'pnpm-lock.yaml', { RT_PRODUCT_FACTS: 'off' }, 'build pnpm run build'],
    ['', 'requirements.txt', { RT_INSTALL_COMMAND: 'npm install --package-lock=false' }, 'build npm run build'],
  ]) {
    const box = sweepBox(`${conf}RT_APP_ENV_SECRET=none\n`, lockfile);
    try {
      spawnSync('bash', [`${SYSTEM_FOLDER}/ci/cloud-sweep.sh`], { cwd: box.dir, encoding: 'utf8', env: box.env(vars) });
      assert.equal(/~_SWEEP_BUILD=([^~]*)~/.exec(box.read('.gcloud') ?? '')?.[1], want, JSON.stringify(vars));
    } finally {
      box.cleanup();
    }
  }
});

// protects: [1937-8b33b3] the build step names no package manager of its own
test('[1937-8b33b3] sweep-build.sh holds no pnpm', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(systemRoot(), 'ci/sweep-build.sh'), 'utf8'), /pnpm/);
});
