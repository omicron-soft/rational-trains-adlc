// A Discussion's to-do list, read-only through gh, for the one place reader (readPlace, train/todo-list.mjs) the CLI and the status MCP share.
import { execFile } from 'node:child_process';

export const NOT_SET = 'no to-do list is set for this deployment: RT_TODO_LIST names one';
const GIT_ELSEWHERE = 'a list in git is read by train/todo-list.mjs (readPlace), never through gh';

/** RT_TODO_LIST's Discussion, as the settings loader validated it; null for unset, none or a git place. @param {string | null | undefined} value */
export function todoPlace(value) {
  if (!value || value === 'none' || value.startsWith('git ')) return null;
  const [owner, repo, kind, number] = new URL(value).pathname.slice(1).split('/');
  return kind === 'discussions' ? { owner, repo, number: Number(number), url: value } : null;
}

const QUERY = 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){discussion(number:$number){url title body updatedAt}}}';

/**
 * @param {string | null | undefined} destination RT_TODO_LIST's value
 * @param {{ gh?: string }} [o]
 * @returns {Promise<{ ok: boolean, destination: string | null, source?: string, data?: any, error?: string, ms: number, read_at: string }>}
 */
export function readTodo(destination, { gh = 'gh' } = {}) {
  const place = todoPlace(destination);
  const t0 = Date.now();
  const done = (r) => ({ destination: destination ?? null, ...r, ms: Date.now() - t0, read_at: new Date().toISOString() });
  if (!place) return Promise.resolve(done({ ok: false, error: destination?.startsWith('git ') ? GIT_ELSEWHERE : NOT_SET }));
  const args = ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `owner=${place.owner}`, '-f', `name=${place.repo}`, '-F', `number=${place.number}`];
  return new Promise((resolve) => {
    execFile(gh, args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return resolve(done({ ok: false, error: String(stderr || err.message).slice(0, 300) }));
      try {
        const d = JSON.parse(stdout)?.data?.repository?.discussion;
        resolve(done(d ? { ok: true, source: 'a GitHub Discussion', data: d } : { ok: false, error: 'no discussion in the answer' }));
      } catch (e) {
        resolve(done({ ok: false, error: String(e.message) }));
      }
    });
  });
}
