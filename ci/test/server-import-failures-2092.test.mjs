// protects: [2092-bfd541] three consecutive import failures mark /code.json broken; a successful tool clears the mark and the streak
import '../../lib/test-names.mjs';
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';

import { systemRoot } from '../../lib/system-root.mjs';

const ROOT = systemRoot();

test('[2092-bfd541] the real server reports three import failures, clears on success, and ignores ordinary tool errors', { timeout: 30_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-server-import-2092-'));
  const product = path.join(dir, 'product');
  const system = path.join(product, 'rational-trains');
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(product, '.git'), { recursive: true });
  for (const part of ['lib', 'quality', 'train', 'cloud-reviewer/lib', 'VERSION', 'settings.defaults.conf']) {
    fs.cpSync(path.join(ROOT, part), path.join(system, part), { recursive: true });
  }
  fs.mkdirSync(home);
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'ci/test/fixtures/ops/raw.json'), 'utf8'));
  const data = Object.fromEntries(Object.entries(raw.calls).map(([name, call]) => [name, call.data ?? {}]));
  data.todo = { state: 'empty', body: '', place: 'none' };
  const key = Symbol.for('rt-test-server-import-2092');
  const state = { error: null, calls: [] };
  globalThis[key] = state;
  fs.writeFileSync(path.join(system, 'train/ops/node/mcp-client.mjs'), `
const state = globalThis[Symbol.for('rt-test-server-import-2092')];
const data = ${JSON.stringify(data)};
export const mcpClient = () => ({
  async call(name) {
    state.calls.push(name);
    return state.error ? { ok: false, error: state.error, ms: 1 } : { ok: true, data: data[name] ?? {}, ms: 1 };
  },
  stop() {}, serverInfo() { return { name: 'fixture-status', version: '1' }; }
});
`);
  fs.writeFileSync(path.join(system, 'train/ops/node/star-source.mjs'), 'export const starSource = () => ({ read: async () => null });\n');
  const originalEnv = { ...process.env };
  const originalArgv = process.argv;
  const patches = [];
  t.after(() => {
    for (const patch of patches.reverse()) patch.mock.restore();
    process.argv = originalArgv;
    for (const name of Object.keys(process.env)) if (!(name in originalEnv)) delete process.env[name];
    Object.assign(process.env, originalEnv);
    delete globalThis[key];
    fs.rmSync(dir, { recursive: true, force: true });
  });
  Object.assign(process.env, { HOME: home, RT_PRODUCT_ROOT: product, RT_GCP_PROJECT: 'none', RT_TODO_LIST: 'none', DISPATCH_STATE_DIR: path.join(home, '.rational-trains') });
  const script = path.join(system, 'train/ops/server.mjs');
  process.argv = [process.execPath, script, '--product', product, '--port', '0'];
  let handle;
  patches.push(mock.method(http, 'createServer', (handler) => {
    handle = handler;
    const server = new EventEmitter();
    server.address = () => ({ port: 31337 });
    server.listen = (port, host, ready) => ready();
    return server;
  }));
  patches.push(mock.method(globalThis, 'setInterval', () => ({ unref() {} })));
  const on = process.on.bind(process);
  patches.push(mock.method(process, 'on', (event, listener) => {
    return ['SIGINT', 'SIGTERM'].includes(event) ? process : on(event, listener);
  }));
  await import(pathToFileURL(script).href);
  const request = (url, method = 'GET') => new Promise((resolve) => {
    const req = new EventEmitter();
    Object.assign(req, { url, method, headers: { host: '127.0.0.1:31337' }, socket: { localPort: 31337 } });
    let status;
    handle(req, { writeHead(code) { status = code; }, end(body) { resolve({ status, body }); } });
  });
  const idle = async () => {
    for (let i = 0; i < 500; i += 1) {
      const reply = await request('/code.json');
      assert.equal(reply.status, 200);
      const code = JSON.parse(reply.body);
      if (!code.busy) return code;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail("the server's work never ended");
  };
  await idle();
  assert.ok(state.calls.includes('status'), 'the real server completed its startup calls');
  let importError;
  try { await import(pathToFileURL(path.join(dir, 'gone-tool.mjs')).href); }
  catch (error) { importError = error.message + '\n    at an import in the status MCP'; }
  assert.match(importError, /Cannot find module/);
  const step = async (error) => {
    const before = state.calls.length;
    state.error = error;
    assert.equal((await request('/refresh?mode=todo', 'POST')).status, 202);
    const code = await idle();
    assert.equal(state.calls.length, before + 1, 'exactly one tool completed');
    return code.broken ?? null;
  };
  const observed = [];
  for (const error of [importError, importError, null, importError, importError, importError, null, 'query: 503', 'query: 503', 'query: 503']) {
    observed.push(await step(error));
  }
  assert.deepEqual(observed, [null, null, null, null, null, `todo: ${importError.split('\n')[0]}`, null, null, null, null], 'only three consecutive import failures mark the server broken');
});
