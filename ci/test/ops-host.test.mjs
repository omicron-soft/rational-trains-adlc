// protects: the Factory Center answers only its own page on this machine, never a rebound name or a cross-site POST (#1371)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import '../../lib/test-names.mjs';

const SYSTEM = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const ask = (port, { method = 'GET', pathname = '/', headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, (res) => {
    let body = '';
    res.on('data', (d) => {
      body += d;
      if (pathname === '/events') res.destroy();
    });
    res.on('close', () => resolve({ status: res.statusCode, body }));
  });
  req.on('error', reject);
  req.end();
});

test('a foreign Host is refused with 403 and no body, a POST from a foreign Origin too; the page on 127.0.0.1 or localhost is served', async () => {
  const dir = tmp('ops-host-product-');
  const home = tmp('ops-host-home-');
  assert.ok(!path.resolve(home).startsWith(path.resolve(os.userInfo().homedir) + path.sep), `#1348: a temp HOME, never the real one: ${home}`);
  fs.mkdirSync(path.join(dir, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(SYSTEM, part), path.join(dir, 'rational-trains', part), { recursive: true });
  const child = spawn(process.execPath, [path.join(dir, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', dir, '--port', '0'], { env: { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', RT_TODO_LIST: '', PATH: `${path.join(SYSTEM, 'ci/test/fixtures/no-gh')}${path.delimiter}${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const port = await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (d) => {
        out += d;
        const m = /Factory Center on http:\/\/127\.0\.0\.1:(\d+)\//.exec(out);
        if (m) resolve(Number(m[1]));
      });
      child.on('exit', (code) => reject(new Error(`exited ${code}: ${out}`)));
    });
    const own = `127.0.0.1:${port}`;
    for (const host of ['evil.test:8787', `evil.test:${port}`, '127.0.0.1', `127.0.0.1:${port + 1}`, `localhost.evil.test:${port}`]) {
      for (const pathname of ['/', '/view.json', '/events', '/refresh']) assert.deepEqual(await ask(port, { pathname, headers: { host } }), { status: 403, body: '' }, `${host} ${pathname}`);
    }
    for (const origin of ['http://evil.test', `http://evil.test:${port}`, 'null', `https://${own}`]) {
      assert.deepEqual(await ask(port, { method: 'POST', pathname: '/refresh?mode=todo', headers: { host: own, origin } }), { status: 403, body: '' }, origin);
    }
    assert.equal((await ask(port, { method: 'POST', pathname: '/train-quality?train=x', headers: { host: own, origin: 'http://evil.test' } })).status, 403);
    for (const host of [own, `localhost:${port}`, `LocalHost:${port}`]) {
      const page = await ask(port, { headers: { host } });
      assert.equal(page.status, 200, host);
      assert.match(page.body, /<title>Factory Center<\/title>/);
      assert.notEqual((await ask(port, { pathname: '/view.json', headers: { host } })).status, 403, host);
      assert.equal((await ask(port, { pathname: '/events', headers: { host } })).status, 200, host);
      assert.equal((await ask(port, { method: 'POST', pathname: '/refresh?mode=todo', headers: { host, origin: `http://${host.toLowerCase()}` } })).status, 202, host);
    }
    assert.equal((await ask(port, { method: 'POST', pathname: '/refresh?mode=todo', headers: { host: own } })).status, 202, 'a POST with no Origin, as curl sends it');
    assert.notEqual((await ask(port, { pathname: '/view.json', headers: { host: own, origin: 'http://evil.test' } })).status, 403, 'a GET is judged by its Host alone');
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});
