// A stdio client to the status MCP that stays connected, restarted if it exits; `call` resolves `{ ok, data?, error?, ms }`.
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import { HEAVY_DEADLINE_MS } from '../../../quality/bounded-read.mjs';
import { FACTORY_CLIENT } from '../../status/mcp-sessions.mjs';
import { SETTINGS_MOVED } from '../../status/mcp-server.mjs';

/** Beside this copy, as .mcp.json starts it: its handover serves the product's own copy, never `<product>/train/…`. */
export const STATUS_SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../status/mcp-server.mjs');

/** #1599: the status MCP's heavy tools answer within HEAVY_DEADLINE_MS, a token read and the answer's way back on top. */
export const HEAVY_CALL_MS = HEAVY_DEADLINE_MS + 30_000;
export const TOOL_MS = Object.freeze({ scorecard: HEAVY_CALL_MS, review_yield: HEAVY_CALL_MS, railgun: HEAVY_CALL_MS, train_figures: HEAVY_CALL_MS });
/** #2093: the one refusal passed on after the restart and its retry, worded for a server's page, not a person's session. */
export const SETTINGS_MOVED_HERE = 'the settings changed while this server ran: the hub restarts it within a minute (or Restart above)';
const KILL_MS = 5_000;
const EXITED = 'the MCP server exited';

const answerOf = (r, timeoutMs) => {
  if (r.timeout) return { ok: false, error: `timeout after ${timeoutMs / 1000} s` };
  if (r.error) return { ok: false, error: r.error.message };
  if (r.result?.isError) return { ok: false, error: r.result.content?.[0]?.text ?? 'error' };
  return { ok: true, data: r.result.structuredContent ?? JSON.parse(r.result.content[0].text) };
};

/** `timeoutMs` for a tool `limits` does not name. @param {{ product: string, timeoutMs?: number, limits?: Record<string, number>, log?: (line: string) => void, server?: string }} o */
export function mcpClient({ product, timeoutMs = 90_000, limits = TOOL_MS, log = () => {}, server = STATUS_SERVER }) {
  const s = { child: null, nextId: 1, info: null };
  const rpc = (c, method, params = {}) => new Promise((resolve) => {
    if (c.gone) return resolve({ error: { message: EXITED } });
    const id = s.nextId++;
    c.pending.set(id, resolve);
    c.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const spawned = () => {
    const proc = spawn(process.execPath, [server, '--product', product], { cwd: product, stdio: ['pipe', 'pipe', 'pipe'] });
    const c = { proc, pending: new Map(), gone: false, restarting: null, exited: null, ready: null };
    c.exited = new Promise((resolve) => proc.on('exit', (code) => {
      c.gone = true;
      log(`mcp server exited (${code}); the next call restarts it`);
      for (const p of c.pending.values()) p({ error: { message: EXITED } });
      c.pending.clear();
      if (s.child === c) s.child = null;
      resolve();
    }));
    proc.stderr.on('data', (d) => log(`mcp stderr: ${String(d).trim().slice(0, 300)}`));
    proc.stdin.on('error', (e) => log(`mcp stdin: ${e.message}`));
    readline.createInterface({ input: proc.stdout }).on('line', (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const p = c.pending.get(msg.id);
      if (!p) return;
      c.pending.delete(msg.id);
      p(msg);
    });
    c.ready = rpc(c, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: FACTORY_CLIENT, version: '1' } }).then((r) => {
      s.info = r.result?.serverInfo ?? null;
      return r;
    });
    return c;
  };
  /** A replacement starts only once the child it replaces has exited. */
  const current = async () => {
    while (s.child?.restarting) await s.child.restarting;
    s.child ??= spawned();
    const c = s.child;
    await c.ready;
    return c;
  };
  /** Once per child: answers arriving late from it never end its replacement. */
  const restartOf = (c, why) => {
    c.restarting ??= (async () => {
      log(`mcp server restarted: ${why}`);
      const hard = setTimeout(() => c.proc.kill('SIGKILL'), KILL_MS);
      hard.unref();
      c.proc.kill();
      await c.exited;
      clearTimeout(hard);
    })();
    return c.restarting;
  };
  const ask = async (c, name, args, ms) => answerOf(await Promise.race([rpc(c, 'tools/call', { name, arguments: args }), new Promise((res) => setTimeout(() => res({ timeout: true }), ms).unref())]), ms);
  /** @param {string} name @param {object} [args] */
  const call = async (name, args = {}) => {
    const t0 = Date.now();
    const ms = limits[name] ?? timeoutMs;
    try {
      const c = await current();
      let answer = await ask(c, name, args, ms);
      const moved = !answer.ok && answer.error === SETTINGS_MOVED;
      if (moved || (!answer.ok && answer.error === EXITED && c.restarting)) {
        await restartOf(c, `it answered ${name}: ${SETTINGS_MOVED}`);
        answer = await ask(await current(), name, args, ms);
        if (!answer.ok && answer.error === SETTINGS_MOVED) answer = { ok: false, error: SETTINGS_MOVED_HERE };
      }
      return { ...answer, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e), ms: Date.now() - t0 };
    }
  };
  const restart = async (why) => {
    if (s.child) await restartOf(s.child, why);
  };
  return { call, restart, stop: () => s.child?.proc.kill(), serverInfo: () => s.info };
}
