// A stand-in for Cloud Storage's JSON API, in a child process of its own. Generations start past 2^53, so one parsed
// into a number comes back rounded and its precondition fails.
import { spawn } from 'node:child_process';

const SERVER = `
const http = require('http');
const [bucket, mode, start] = process.argv.slice(1);
let gen = BigInt(start);
const next = () => { gen += 2n; return String(gen); };
const objects = new Map();
const log = [];
const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body));
};
http.createServer((req, res) => {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => {
    const u = new URL(req.url, 'http://stand-in');
    const q = u.searchParams;
    if (u.pathname === '/_state') return send(res, 200, { objects: Object.fromEntries(objects), log });
    if (u.pathname === '/_seed') { objects.set(q.get('name'), { body: data, generation: next() }); return send(res, 200, { generation: String(gen) }); }
    log.push(req.method + ' ' + u.pathname + u.search + ' ' + (req.headers.authorization || '-'));
    if (mode === 'fail') return send(res, 503, { error: { code: 503, message: 'stand-in unavailable' } });
    if (req.headers.authorization !== 'Bearer stand-in') return send(res, 401, { error: { code: 401 } });
    const up = u.pathname.match(/^\\/upload\\/storage\\/v1\\/b\\/([^/]+)\\/o$/);
    const one = u.pathname.match(/^\\/storage\\/v1\\/b\\/([^/]+)\\/o\\/(.+)$/);
    const list = u.pathname.match(/^\\/storage\\/v1\\/b\\/([^/]+)\\/o$/);
    const b = decodeURIComponent((up || one || list || [])[1] || '');
    if (b !== bucket) return send(res, 404, { error: { code: 404, message: 'no such bucket: ' + b } });
    const match = q.get('ifGenerationMatch');
    if (up && req.method === 'POST') {
      const name = q.get('name');
      const cur = objects.get(name);
      if (match == null) return send(res, 400, { error: { code: 400, message: 'the stand-in wants a precondition' } });
      if (match === '0' ? cur : !cur || cur.generation !== match) return send(res, 412, { error: { code: 412, message: 'conditionNotMet' } });
      const generation = next();
      objects.set(name, { body: data, generation });
      return send(res, 200, { name, bucket: b, generation });
    }
    if (one) {
      const name = decodeURIComponent(one[2]);
      const cur = objects.get(name);
      if (req.method === 'GET') return cur ? send(res, 200, cur.body, { 'x-goog-generation': cur.generation }) : send(res, 404, { error: { code: 404 } });
      if (req.method === 'DELETE') {
        if (!cur) return send(res, 404, { error: { code: 404 } });
        if (match != null && cur.generation !== match) return send(res, 412, { error: { code: 412, message: 'conditionNotMet' } });
        objects.delete(name);
        return send(res, 204, null);
      }
    }
    if (list && req.method === 'GET') {
      const prefix = q.get('prefix') || '';
      const items = [...objects].filter(([n]) => n.startsWith(prefix)).map(([name, o]) => ({ name, generation: o.generation }));
      return send(res, 200, items.length ? { items } : {});
    }
    return send(res, 400, { error: { code: 400, message: 'not a call the stand-in knows: ' + req.method + ' ' + u.pathname } });
  });
}).listen(0, '127.0.0.1', function () { process.stdout.write(this.address().port + '\\n'); });
`;

/** Past 2^53 (9007199254740992), so a generation that became a number on the way fails its precondition. */
export const START_GENERATION = '9007199254740993';

/**
 * Starts the stand-in for `bucket`: `state()` is the objects and the log, `seed(name, body)` puts an object as-is.
 * @param {{ bucket: string, mode?: 'ok' | 'fail', start?: string }} o
 */
export function startFakeGcs({ bucket, mode = 'ok', start = START_GENERATION }) {
  const child = spawn(process.execPath, ['-e', SERVER, bucket, mode, start], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdout.once('data', (chunk) => {
      const url = `http://127.0.0.1:${String(chunk).trim()}`;
      resolve({
        url,
        state: async () => (await fetch(`${url}/_state`)).json(),
        seed: async (name, body) => (await fetch(`${url}/_seed?name=${encodeURIComponent(name)}`, { method: 'POST', body })).json(),
        close: () => child.kill(),
      });
    });
  });
}
