// protects: [2062-4f676b] the served-hub wait's every answer and its arguments, so servedHub and servedArgs stay under CRAP 30
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { servedArgs, servedHub } from '../../train/ops/hub-address.mjs';

/** @param {import('node:test').TestContext} t @param {(at: string) => unknown} answer @returns {Promise<number>} */
async function hubOn(t, answer) {
  const server = http.createServer((req, res) => {
    const body = answer(String(req.url));
    res.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  return /** @type {import('node:net').AddressInfo} */ (server.address()).port;
}

const free = async () => {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  await new Promise((resolve) => server.close(() => resolve(undefined)));
  return port;
};

test('[2062-4f676b] servedArgs reads the port and each --product, and refuses a missing or impossible port', () => {
  assert.deepEqual(servedArgs(['--port', '8799', '--product', '/work/a', '--product', '/work/b']), { port: 8799, products: ['/work/a', '/work/b'] });
  assert.deepEqual(servedArgs(['--product', '/work/a', '--port', '1']), { port: 1, products: ['/work/a'] });
  for (const argv of [[], ['--product', '/work/a'], ['--port', '0'], ['--port', '65536'], ['--port', 'x'], ['--port', '80.5'], ['--port']]) {
    assert.throws(() => servedArgs(argv), /usage: node train\/ops\/hub-address\.mjs --served --port N/, argv.join(' '));
  }
});

test('[2062-4f676b] servedHub: nothing on the port is said with the wait it took', async () => {
  const port = await free();
  assert.deepEqual(await servedHub({ port, products: [], waitMs: 0, pollMs: 1 }), { ok: false, pid: null, why: `nothing answers on http://127.0.0.1:${port}/, after 0 s` });
});

test('[2062-4f676b] servedHub: a hub not started by its service manager is not the served one', async (t) => {
  const port = await hubOn(t, (at) => (at === '/hub.json' ? { pid: 77, supervised: false } : { deployments: [] }));
  assert.deepEqual(await servedHub({ port, products: [], waitMs: 0, pollMs: 1 }), { ok: false, pid: null, why: `the hub on port ${port} (pid 77) is not the supervised one, after 0 s` });
});

test('[2062-4f676b] servedHub: the supervised hub must list every checkout, and a hub with no list lacks them all', async (t) => {
  const port = await hubOn(t, (at) => (at === '/hub.json' ? { pid: 78, supervised: true } : { deployments: [{ checkout: '/work/a' }, null] }));
  assert.deepEqual(await servedHub({ port, products: ['/work/a', '/work/b'], waitMs: 0, pollMs: 1 }), { ok: false, pid: null, why: `the supervised hub on port ${port} does not list /work/b, after 0 s` });
  const bare = await hubOn(t, (at) => (at === '/hub.json' ? { pid: 79, supervised: true } : undefined));
  assert.deepEqual(await servedHub({ port: bare, products: [], waitMs: 0, pollMs: 1 }), { ok: false, pid: null, why: `the supervised hub on port ${bare} does not list its projects, after 0 s` });
  assert.deepEqual(await servedHub({ port: bare, products: ['/work/a'], waitMs: 0, pollMs: 1 }), { ok: false, pid: null, why: `the supervised hub on port ${bare} does not list /work/a, after 0 s` });
});

test('[2062-4f676b] servedHub waits through a silent port and an unsupervised hub until the supervised one serves', async (t) => {
  let asked = 0;
  const port = await hubOn(t, (at) => {
    if (at !== '/hub.json') return { deployments: [{ checkout: '/work/a' }] };
    asked += 1;
    return asked === 1 ? undefined : { pid: 80, supervised: asked > 2 };
  });
  assert.deepEqual(await servedHub({ port, products: ['/work/a'], waitMs: 10_000, pollMs: 10 }), { ok: true, pid: 80, why: null });
  assert.equal(asked, 3);
});
