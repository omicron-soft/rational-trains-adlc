// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ConfigError } from '../../lib/settings.mjs';
import { listPreviews, serves, verifyPreview, WRANGLER_SETTINGS, wranglerEnv } from '../../train/preview-verify.mjs';

const URL_ = 'https://c453ef16.rational-delivery.pages.dev';
const SITE = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8" /><link rel="stylesheet" href="/_astro/index.Ck1.css" /></head><body><h1>0.5.0</h1></body></html>';
const answer = (status, type, body) => new Response(body, { status, headers: type ? { 'content-type': type } : {} });
const site = ({ page = answer(200, 'text/html; charset=utf-8', SITE), missing = answer(404, 'text/html; charset=utf-8', '<!doctype html><p>Not found.</p>') } = {}) => {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(new URL(url).pathname);
    return new URL(url).pathname === '/' ? page.clone() : missing.clone();
  };
  return { fetchImpl, asked };
};
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const TOKEN = 'cf-token-stand-in-must-never-be-printed';

test('#1888 the page proof: the page and the smoke, no bundle', async () => {
  const ok = site();
  assert.deepEqual(await serves(URL_, { fetchImpl: ok.fetchImpl, proof: 'page' }), { ok: true, bundle: 'page', smoke: '404 text/html; charset=utf-8' });
  assert.equal(ok.asked[0], '/');
  assert.equal(ok.asked.length, 2, 'the page and one missing asset, nothing else');
  assert.match(ok.asked[1], /^\/assets\/does-not-exist-/);

  const fallback = await serves(URL_, { fetchImpl: site({ missing: answer(200, 'text/html; charset=utf-8', SITE) }).fetchImpl, proof: 'page' });
  assert.equal(fallback.ok, false);
  assert.equal(fallback.final, true, 'a 200 for a missing asset is final under the page proof too');
  assert.match(fallback.why, /^a missing asset: /);

  const down = await serves(URL_, { fetchImpl: site({ page: answer(503, 'text/plain', 'busy') }).fetchImpl, proof: 'page' });
  assert.deepEqual(down, { ok: false, why: 'the page answered 503' }, 'a page that is not up yet is waited for, not final');

  const bundle = await serves(URL_, { fetchImpl: site().fetchImpl, proof: 'bundle' });
  assert.deepEqual(bundle, { ok: false, why: 'the page names no main bundle' }, 'the bundle proof is unchanged');
});

test('#1888 the wait ends at a page-proved preview', async () => {
  const sha = 'b'.repeat(40);
  const list = [{ Branch: 'train/0.5.0', Source: sha.slice(0, 7), Deployment: URL_ }];
  const r = await verifyPreview({ branch: 'train/0.5.0', sha, listImpl: () => list, servesImpl: (u) => serves(u, { fetchImpl: site().fetchImpl, proof: 'page' }), sleep: async () => {}, timeoutMs: 60_000 });
  assert.equal(r.ok, true);
  assert.equal(r.bundle, 'page');
});

test('#1888 wrangler is handed the deployment\'s Cloudflare account', () => {
  const fromFile = { cloudflareAccountId: ACCOUNT, cloudflareApiToken: TOKEN };
  const setting = (key) => fromFile[key] ?? null;
  assert.deepEqual(Object.values(WRANGLER_SETTINGS), ['cloudflareAccountId', 'cloudflareApiToken']);

  const handed = wranglerEnv({ env: { PATH: '/bin' }, setting });
  assert.deepEqual(handed, { PATH: '/bin', CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: TOKEN });

  const own = wranglerEnv({ env: { CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32), CLOUDFLARE_API_TOKEN: 'exported' }, setting: () => assert.fail('the environment wins: no setting is read') });
  assert.equal(own.CLOUDFLARE_ACCOUNT_ID, 'f'.repeat(32));
  assert.equal(own.CLOUDFLARE_API_TOKEN, 'exported');
  assert.equal(wranglerEnv({ env: { CLOUDFLARE_API_TOKEN: ' ' }, setting }).CLOUDFLARE_API_TOKEN, TOKEN);

  const bare = wranglerEnv({ env: { PATH: '/bin' }, setting: () => null });
  assert.deepEqual(bare, { PATH: '/bin' }, 'neither set: wrangler runs on its own login, as before');

  const calls = [];
  const run = (cmd, args, options) => (calls.push({ cmd, args, options }), '[]');
  assert.deepEqual(listPreviews({ run, project: 'rational-delivery', env: () => wranglerEnv({ env: {}, setting }) }), []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.env.CLOUDFLARE_ACCOUNT_ID, ACCOUNT);
  assert.equal(calls[0].options.env.CLOUDFLARE_API_TOKEN, TOKEN);
  assert.ok(!calls[0].args.some((a) => a.includes(TOKEN)), 'the token is never an argument');

  const failing = () => listPreviews({ run: () => { throw new Error('Command failed: npx wrangler pages deployment list'); }, project: 'rational-delivery', env: () => wranglerEnv({ env: {}, setting }) });
  return verifyPreview({ branch: 'train/0.5.0', sha: 'c'.repeat(40), listImpl: failing, servesImpl: () => assert.fail('nothing listed'), sleep: async () => {}, now: (() => { let t = 0; return () => (t += 120_000); })(), timeoutMs: 60_000 }).then((r) => {
    assert.equal(r.ok, false);
    assert.match(r.why, /^wrangler: /);
    assert.ok(!r.why.includes(TOKEN));
  });
});

test('#1919 a refused Cloudflare setting fails at once, not after the whole wait', async () => {
  const refused = () => {
    throw new ConfigError('rational-trains.env, line 3: CLOUDFLARE_ACCOUNT_ID is not 32 hex digits: (a secret, not shown)');
  };
  let slept = 0;
  const listImpl = () => listPreviews({ run: () => assert.fail('wrangler never runs'), project: 'rational-delivery', env: () => wranglerEnv({ env: {}, setting: refused }) });
  const r = await verifyPreview({ branch: 'train/0.5.0', sha: 'd'.repeat(40), listImpl, servesImpl: () => assert.fail('nothing listed'), sleep: async () => { slept += 1; }, timeoutMs: 60_000 });
  assert.equal(r.ok, false);
  assert.equal(r.final, true);
  assert.equal(r.config, true);
  assert.equal(slept, 0, 'no poll');
  assert.match(r.why, /CLOUDFLARE_ACCOUNT_ID/);
  assert.doesNotMatch(r.why, /^wrangler: /);
  assert.ok(!r.why.includes(TOKEN));
});
