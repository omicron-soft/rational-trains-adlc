// @ts-check
// #1846: the snapshot rewritten after a train's state move and on the Factory Center's Refresh, by
// train/snapshot.mjs --now --fresh in a process of its own: a writer that imported the builder would close an import cycle.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WRITER =fileURLToPath(new URL('../snapshot.mjs', import.meta.url));
const WAIT_MS = 120_000;

/**
 * Never rejects. `said` is the writer's own lines, or why it wrote nothing.
 * @param {{ writer?: string, env?: NodeJS.ProcessEnv, cwd?: string, timeout?: number }} [o]
 * @returns {Promise<{ written: boolean, said: string }>}
 */
export function writeNow({ writer = WRITER, env = process.env, cwd = undefined, timeout = WAIT_MS } = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [writer, '--now', '--fresh'],{ env, cwd, timeout, encoding: 'utf8' }, (error, out, err) => {
      const said = String(err).split('\n').map((l) => l.replace(/^== snapshot: /, '').trim()).filter(Boolean).join('; ');
      const written = !error && /^== snapshot: /m.test(String(out));
      const why = written ? '' : error?.killed ? `stopped after ${timeout / 1000} s` : String(error?.message ?? 'nothing written').split('\n')[0];
      resolve({ written, said: said || why });
    });
  });
}

/**
 * Never rejects; `say` hears the warning when there is one.
 * @param {Parameters<typeof writeNow>[0] & { say?: (warning: string) => void }} [o]
 * @returns {Promise<string | null>} a warning line, or null once the snapshot is rewritten with nothing said
 */
export async function snapshotNow({ say = () => {}, ...o } = {}) {
  const { written, said } = await writeNow(o);
  if (!said) return null;
  const warning = written ? `the snapshot was rewritten, but: ${said}` : `the snapshot was not refreshed (${said}); the next tick writes it`;
  say(warning);
  return warning;
}

/**
 * A move the journal holds refreshes the snapshot; none without a journal (`RT_QUALITY_OFF`). Never rejects.
 * @param {{ ok?: boolean, skipped?: boolean } | null | undefined} journal @param {() => Promise<string | null>} refresh
 * @returns {Promise<{ warning?: string }>}
 */
export async function afterMove(journal, refresh) {
  if (!journal?.ok || journal.skipped) return {};
  const warning = await Promise.resolve()
    .then(refresh)
    .catch((error) => `the snapshot was not refreshed (${String(error?.message ?? error).split('\n')[0]}); the next tick writes it`);
  return warning ? { warning } : {};
}
