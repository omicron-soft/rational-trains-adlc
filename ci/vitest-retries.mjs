// Usage: vitest --reporter=<this file>, VITEST_RETRIES naming the JSON file it writes (#1883).
import fs from 'node:fs';

/**
 * Each test Vitest ran more than once, read from its own task tree: its file, its name as the JSON reporter's
 * `fullName`, the retries it took and its last attempt's outcome.
 * @param {{ filepath?: string, name?: string, tasks?: object[] }[]} files
 * @returns {{ file: string, name: string, retries: number, state: 'passed' | 'failed' }[]}
 */
export function retriedTests(files) {
  const out = [];
  const walk = (tasks, file, names) => {
    for (const t of tasks ?? []) {
      if (t.type === 'suite') walk(t.tasks, file, [...names, t.name]);
      else if (t.result?.retryCount > 0) out.push({ file, name: [...names, t.name].join(' '), retries: t.result.retryCount, state: t.result.state === 'pass' ? 'passed' : 'failed' });
    }
  };
  for (const f of files ?? []) walk(f.tasks, f.filepath ?? f.name, []);
  return out;
}

/** @param {object[]} files @param {string | undefined} target */
export function writeRetries(files, target = process.env.VITEST_RETRIES) {
  if (!target) return;
  fs.writeFileSync(target, `${JSON.stringify({ tests: retriedTests(files) })}\n`);
}

/** Vitest instantiates a reporter with `new`: Vitest 1-3 call onFinished, Vitest 3-4 onTestRunEnd. */
export default function VitestRetries() {
  return {
    onFinished: (files) => writeRetries(files),
    onTestRunEnd: (modules) => writeRetries((modules ?? []).map((m) => m.task)),
  };
}
