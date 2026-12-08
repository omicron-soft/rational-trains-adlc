// A heavy journal read inside a time and memory budget (#1454, #1460): on the local journal one read of
// v_train_scorecard or the railgun views passed 4 GB, in the process of whoever asked for it.
import { spawn } from 'node:child_process';

// rssMb is the bound: the child watches its own memory (the worker and SQLite together) and ends itself with SIGKILL
// past it, which leaves no core dump. heapMb is only a backstop: a worker out of heap inside a SQLite callback aborts
// the whole process (#1460). SQLite has no bound of its own here: node builds it with DEFAULT_MEMSTATUS=0, so its
// hard_heap_limit is never enforced. Measured on a 79 MB journal: over 4 GB unbounded.
/** @typedef {Readonly<{ ms: number, rssMb: number, heapMb: number }>} Budget */
/** @type {Budget} */
export const READ_BUDGET = Object.freeze({ ms: 120_000, rssMb: 512, heapMb: 1024 });

/** #1599: the views too heavy for the SQLite copy in their present form, v_trains by its measure (619 MB); #1600 makes their twins fit. */
const HEAVY_VIEWS = Object.freeze(['v_train_scorecard', 'v_reviewer_stats', 'v_railgun', 'v_railgun_trains', 'v_trains']);
const HEAVY_NAME = new RegExp(`\\b(${HEAVY_VIEWS.join('|')})\\b`, 'g');
/** The heavy views a read's SQL names, either store's text. @param {string | { bigquery: string, sqlite?: string }} sql @returns {string[]} */
export const heavyViewsOf = (sql) => [...new Set(JSON.stringify(sql).match(HEAVY_NAME) ?? [])];
/** A status MCP read of a heavy view on SQLite; past it, the view is read from BigQuery for HEAVY_HOLD_MS. @type {Budget} */
export const HEAVY_BUDGET = Object.freeze({ ms: 45_000, rssMb: 512, heapMb: 1024 });
export const HEAVY_HOLD_MS = 6 * 3_600_000;
/** A BigQuery read's rows come back computed: bounded, but not by the SQLite fuse. @type {Budget} */
export const CLOUD_BUDGET = Object.freeze({ ms: 120_000, rssMb: 1024, heapMb: 768 });
/** The status MCP's whole heavy tool call: two local reads at HEAVY_BUDGET, then both again from BigQuery at about 60 s each. */
export const HEAVY_DEADLINE_MS = 240_000;
/** The fuse's own words, never a read's error inside it ("… within its 512 MB budget"). */
export const OVER_BUDGET = /\bover its \d+ (MB|s) (budget|heap)\b/;

const WORKER = `const { parentPort, workerData: w } = process.getBuiltinModule('node:worker_threads');
import(w.module).then((m) => m[w.name](w.args)).then((result) => parentPort.postMessage({ result }), (e) => parentPort.postMessage({ error: String((e && e.message) || e).split('\\n')[0] }));`;
const CHILD = `import { Worker } from 'node:worker_threads';
const given = [];
for await (const c of process.stdin) given.push(c);
const w = JSON.parse(Buffer.concat(given).toString());
let said = false;
const say = (m, done) => said || ((said = true), process.stdout.write(JSON.stringify(m, (k, v) => (typeof v === 'bigint' ? String(v) : v)), done));
const worker = new Worker(w.worker, { eval: true, workerData: w, resourceLimits: { maxOldGenerationSizeMb: w.heapMb } });
const watch = setInterval(() => {
  if (!(process.memoryUsage.rss() > w.rssMb * 1048576)) return;
  clearInterval(watch);
  say({ error: 'over its ' + w.rssMb + ' MB budget, stopped' }, () => process.kill(process.pid, 'SIGKILL'));
}, 100);
const within = ' within its ' + w.rssMb + ' MB budget';
worker.on('message', (m) => { clearInterval(watch); say(m.error ? { error: m.error + within } : m); worker.terminate(); });
worker.on('error', (e) => { clearInterval(watch); say({ error: e && e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'over its ' + w.heapMb + ' MB heap' : String((e && e.message) || e).split('\\n')[0] }); });`;

/**
 * `<module>`'s export `<name>`, called with `args`, in a child process: stopped past its time or memory.
 * The answer comes back as JSON, big integers as text.
 * @param {{ module: string, name: string, args?: Record<string, unknown>, budget?: Budget }} read
 * @returns {Promise<any>}
 */
export function boundedRead({ module, name, args = {}, budget = READ_BUDGET }) {
  return new Promise((resolve, reject) => {
    const read = JSON.stringify({ module, name, args, worker: WORKER, rssMb: budget.rssMb, heapMb: budget.heapMb });
    // On stdin: a token may be in it, and an argument is on every `ps`.
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', CHILD], { stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.on('error', () => {});
    child.stdin.end(read);
    // The read's own notes (a partial read, #1460) reach the caller's stderr as they would in-process.
    child.stderr.on('data', (d) => process.stderr.write(d));
    /** @type {Buffer[]} */
    const out = [];
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill('SIGKILL');
    }, budget.ms);
    // Joined before decoding: a character split across two chunks stays whole (#1457).
    child.stdout.on('data', (d) => out.push(d));
    child.on('error', (error) => (clearTimeout(timer), reject(error)));
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      let said = null;
      try {
        said = JSON.parse(Buffer.concat(out).toString('utf8'));
      } catch {
        // Nothing whole was said: the reason is the exit.
      }
      if (said && Object.hasOwn(said, 'result')) return resolve(said.result);
      reject(new Error(late ? `over its ${budget.ms / 1000} s budget, stopped` : (said?.error ?? `the read ended with ${signal ?? `exit ${code}`}`)));
    });
  });
}
