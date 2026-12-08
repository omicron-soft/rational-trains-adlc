import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { isScript, judgeMissing, MISSING_PREFIX, missingAsset, smoke } from '../../quality/deploy-smoke.mjs';
import { serves, verifyPreview } from '../../train/preview-verify.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const root = productRoot();
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const PAGE = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8" /></head><body><script type="module" src="/assets/index-Dj3C8WIv.js"></script></body></html>';
const answer = (status, type, body) => new Response(body, { status, headers: type ? { 'content-type': type } : {} });
const deployment = ({ bundle = answer(200, 'application/javascript', 'export const a=1;'), missing = answer(404, 'text/html; charset=utf-8', '<!doctype html><p>Not found.</p>') } = {}) => {
  const asked = [];
  const options = [];
  const fetchImpl = async (url, init = {}) => {
    asked.push(String(url));
    options.push(init);
    const p = new URL(url).pathname;
    if (p === '/') return answer(200, 'text/html; charset=utf-8', PAGE);
    if (p === '/assets/index-Dj3C8WIv.js') return bundle.clone();
    return missing.clone();
  };
  return { fetchImpl, asked, options };
};

test('the verdict: only a 404 is right, and the fallback is named', () => {
  assert.deepEqual(judgeMissing({ status: 404, type: 'text/html; charset=utf-8', body: '<!doctype html>' }), { ok: true, why: '404 text/html; charset=utf-8' });
  const fallback = judgeMissing({ status: 200, type: 'text/html; charset=utf-8', body: '<!doctype html>\n<html lang="en">' });
  assert.equal(fallback.ok, false);
  assert.match(fallback.why, /^200 text\/html; charset=utf-8: the app's page for an asset it does not have \(the single-page fallback\)/);
  assert.match(judgeMissing({ status: 200, type: 'application/octet-stream', body: '  <HTML>' }).why, /single-page fallback/);
  for (const [status, type, body] of [[200, 'application/javascript', 'export {}'], [500, 'text/plain', 'oops'], [403, '', ''], [301, 'text/html', '']]) {
    const v = judgeMissing({ status, type, body });
    assert.equal(v.ok, false, `${status} ${type}`);
    assert.match(v.why, /must be a 404/);
  }
});

test('one request, under /assets/, for a name no build has', async () => {
  const d = deployment();
  const r = await missingAsset('https://abc.acme-app-9sa.pages.dev/app/dashboard?x=1', { fetchImpl: d.fetchImpl, token: '0a1b2c' });
  assert.equal(r.ok, true);
  assert.equal(r.url, `https://abc.acme-app-9sa.pages.dev${MISSING_PREFIX}0a1b2c.js`);
  assert.equal(MISSING_PREFIX, '/assets/does-not-exist-');
  assert.deepEqual(d.asked, [r.url]);
  assert.equal(d.options[0].cache, 'no-store');
  assert.equal(d.options[0].redirect, 'manual', 'a redirect to the app is an answer, not something to follow');
  const random = await missingAsset('https://app.acme.example', { fetchImpl: deployment().fetchImpl });
  assert.match(random.url, /^https:\/\/app\.acme\.example\/assets\/does-not-exist-[0-9a-f]{12}\.js$/);
  const bad = await missingAsset('https://app.acme.example', { fetchImpl: deployment({ missing: answer(200, 'text/html; charset=utf-8', PAGE) }).fetchImpl });
  assert.equal(bad.ok, false);
  assert.match(bad.head, /^<!doctype html>/);
});

test('preview-verify: the bundle is JavaScript, a missing asset is a 404, and a wrong answer is final', async () => {
  const good = await serves('https://abc.acme-app-9sa.pages.dev', { fetchImpl: deployment().fetchImpl });
  assert.deepEqual(good, { ok: true, bundle: 'assets/index-Dj3C8WIv.js', smoke: '404 text/html; charset=utf-8' });

  const htmlBundle = await serves('https://abc.acme-app-9sa.pages.dev/', { fetchImpl: deployment({ bundle: answer(200, 'text/html; charset=utf-8', PAGE) }).fetchImpl });
  assert.equal(htmlBundle.ok, false);
  assert.match(htmlBundle.why, /the bundle answered 200 text\/html; charset=utf-8, and it is not JavaScript/);
  assert.equal(htmlBundle.final, undefined, 'a bundle that is not there yet may still arrive: the wait goes on');
  assert.equal((await serves('https://abc.acme-app-9sa.pages.dev', { fetchImpl: deployment({ bundle: answer(200, 'application/javascript', '<!doctype html>') }).fetchImpl })).ok, false);

  const fallback = await serves('https://abc.acme-app-9sa.pages.dev', { fetchImpl: deployment({ missing: answer(200, 'text/html; charset=utf-8', PAGE) }).fetchImpl });
  assert.equal(fallback.ok, false);
  assert.equal(fallback.final, true);
  assert.match(fallback.why, /^a missing asset: 200 text\/html; charset=utf-8: the app's page/);

  const found = { Branch: 'train/0.5.17.1', Source: '1234567abc', Deployment: 'https://abc.acme-app-9sa.pages.dev', Build: 'https://dash' };
  let slept = 0;
  const r = await verifyPreview({ branch: 'train/0.5.17.1', sha: '1234567abcdef', listImpl: () => [found], servesImpl: async () => fallback, sleep: async () => void (slept += 1) });
  assert.deepEqual({ ok: r.ok, final: r.final, slept }, { ok: false, final: true, slept: 0 });
  assert.match(r.why, /a missing asset/);
  const ok = await verifyPreview({ branch: 'train/0.5.17.1', sha: '1234567abcdef', listImpl: () => [found], servesImpl: async () => good, sleep: async () => void (slept += 1) });
  assert.deepEqual({ ok: ok.ok, smoke: ok.smoke }, { ok: true, smoke: '404 text/html; charset=utf-8' });
});

test('the command line: a deployment that is not there is no pass', async () => {
  assert.equal((await smoke('https://abc.acme-app-9sa.pages.dev', { fetchImpl: deployment().fetchImpl })).ok, true);
  const gone = await smoke('https://abc.acme-app-9sa.pages.dev/x', { fetchImpl: async () => answer(404, 'text/html', '<!DOCTYPE html><title>Deployment Not Found</title>') });
  assert.equal(gone.ok, false);
  assert.match(gone.why, /^the deployment does not serve the app \(404 text\/html\)/);
  assert.equal(gone.url, 'https://abc.acme-app-9sa.pages.dev/');
  const notApp = await smoke('https://abc.acme-app-9sa.pages.dev', { fetchImpl: async () => answer(200, 'text/html', '<!doctype html><p>parked</p>') });
  assert.equal(notApp.ok, false);
  const fallback = await smoke('https://abc.acme-app-9sa.pages.dev', { fetchImpl: deployment({ missing: answer(200, 'text/html; charset=utf-8', PAGE) }).fetchImpl });
  assert.equal(fallback.ok, false);
  assert.match(fallback.why, /single-page fallback/);
  assert.match(read(`${systemPrefix()}quality/deploy-smoke.mjs`), /const r = await smoke\(base\);/);
});

test('a script is JavaScript by its type and its body', () => {
  assert.equal(isScript({ type: 'application/javascript', body: 'export {}' }), true);
  assert.equal(isScript({ type: 'text/javascript; charset=utf-8', body: '(()=>{})()' }), true);
  assert.equal(isScript({ type: 'text/html; charset=utf-8', body: 'export {}' }), false);
  assert.equal(isScript({ type: 'application/javascript', body: '<!DOCTYPE html><html>' }), false);
  assert.equal(isScript({ type: '', body: 'export {}' }), false);
});

test('prod-verify runs the smoke once live, and stops before the car is done', () => {
  const cli = read(`${systemPrefix()}quality/prod-verify.mjs`);
  const live = cli.indexOf('console.log(`LIVE ${a.version}');
  const smoke = cli.indexOf('smoke = await missingAsset(target.url);');
  const stop = cli.indexOf('console.log(`NOT SAFE: ${a.version} is live, and a missing asset answers ${smoke.why}`);\n    process.exit(1);');
  const end = cli.indexOf('if (a.pr) await carEnd(');
  assert.ok(live > 0 && smoke > live && stop > smoke && end > stop, `live ${live}, smoke ${smoke}, stop ${stop}, car's end ${end}`);
  assert.match(cli, /import \{ missingAsset \} from '\.\/deploy-smoke\.mjs';/);
});
