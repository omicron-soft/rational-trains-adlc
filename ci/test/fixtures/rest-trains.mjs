// @ts-check
// #2216: a stand-in GitHub for readAll's REST reads (train/signal.mjs), answered from issues in the shape the tests
// wrote for the old GraphQL query: { number, title, state: 'OPEN', body, projectItems, subIssues, repository }.
import { FIELDS } from '../../../train/signal-board.mjs';

const KEYS = Object.keys(FIELDS);
/** A field's REST id: a number of its own, as GitHub's are. @param {string} key */
const restFieldId = (key) => 9100 + KEYS.indexOf(key);
/** The board's fields as REST lists them: each FIELDS key under its node id. */
const restFields = () => KEYS.map((name) => ({ id: restFieldId(name), node_id: FIELDS[name], name, data_type: name === 'Version' ? 'text' : 'single_select' }));

/** An issue as REST answers it. @param {any} n */
export const restOf = (n) => ({
  number: n.number,
  title: n.title ?? '',
  state: String(n.state ?? 'OPEN').toLowerCase(),
  body: n.body ?? '',
  node_id: n.id ?? `I_${n.number}`,
  ...(n.repository?.nameWithOwner ? { repository_url: `https://api.github.com/repos/${n.repository.nameWithOwner}` } : {}),
});

/** The REST item of an issue: its item on `board` (or one naming no project), the values keyed by REST field id. @param {any} n @param {string | null} board */
function itemOf(n, board = null) {
  const item = (n.projectItems?.nodes ?? []).find((/** @type {any} */ i) => !board || !i.project?.id || i.project.id === board) ?? {};
  const values = item.fieldValues?.nodes ?? [];
  const fields = values.map((/** @type {any} */ v) => {
    const key = KEYS.find((k) => FIELDS[k] && FIELDS[k] === v.field?.id) ?? v.field?.name;
    return { id: restFieldId(key), name: key, value: { name: { raw: v.name ?? v.text } } };
  });
  const updated = values.find((/** @type {any} */ v) => v.field?.name === 'Status' && v.updatedAt)?.updatedAt ?? values.find((/** @type {any} */ v) => v.updatedAt)?.updatedAt ?? null;
  return { node_id: item.id ?? null, content_type: 'Issue', updated_at: updated, content: restOf(n), fields };
}

/**
 * readAll's REST reads answered, every other call null: `board` the items `has:train-state` lists, `items` every
 * issue on the board (the title's read), `open` and `closed` the title searches, `issues` the sub-issues' and a
 * number's read, `count` / `incomplete` a search's page as GitHub may answer it; each URL asked kept in `asked`.
 * @param {{ board?: any[], items?: any[], open?: any[], closed?: any[], blockers?: any[], issues?: any[], boardNode?: string | null,
 *   type?: string, fields?: any[], count?: { open?: number, closed?: number }, incomplete?: { open?: boolean, closed?: boolean }, asked?: string[] }} w
 * @returns {(args: string[]) => string | null}
 */
export function restTrains(w) {
  const { board = [], open = [], closed = [], blockers = [], boardNode = null, type = 'User', count = {}, incomplete = {}, asked = [] } = w;
  const items = w.items ?? board;
  const issues = w.issues ?? [...board, ...items, ...open, ...closed];
  const byNumber = (/** @type {string} */ n) => issues.find((i) => i.number === Number(n));
  /** @param {URLSearchParams} p @param {string[]} args */
  const search = (p, args) => {
    const which = /\bis:open\b/.test(p.get('q') ?? '') ? 'open' : 'closed';
    // The list newest first; a read with no --slurp is one page of per_page, as GitHub answers it.
    const list = which === 'open' ? open : closed;
    const page = { total_count: count[which] ?? list.length, incomplete_results: incomplete[which] ?? false, items: list.map(restOf) };
    return args.includes('--slurp') ? [page] : { ...page, items: page.items.slice(0, Number(p.get('per_page') ?? 30)) };
  };
  /** @param {URLSearchParams} p */
  const boardItems = (p) => {
    const q = (p.get('q') ?? '').toLowerCase();
    const list = q.startsWith('has:') ? board : items.filter((i) => String(i.title).toLowerCase().includes(q));
    return [list.map((i) => itemOf(i, boardNode))];
  };
  /** @type {[RegExp, (m: RegExpMatchArray, p: URLSearchParams, args: string[]) => unknown][]} */
  const routes = [
    [/^users\/([^/]+)$/, (m) => ({ login: m[1], type })],
    [/^(users|orgs)\/[^/]+\/projectsV2\/\d+\/fields$/, () => [w.fields ?? restFields()]],
    [/^(users|orgs)\/[^/]+\/projectsV2\/\d+\/items$/, (_, p) => boardItems(p)],
    [/^search\/issues$/, (_, p, args) => search(p, args)],
    [/^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/sub_issues$/, (m) => [(byNumber(m[1])?.subIssues?.nodes ?? []).map((/** @type {any} */ s) => ({ number: s.number, state: String(s.state).toLowerCase() }))]],
    [/^repos\/[^/]+\/[^/]+\/issues$/, (_, p) => (p.get('labels') === 'blocks-trains' ? [blockers] : null)],
    [/^repos\/[^/]+\/[^/]+\/issues\/(\d+)$/, (m, _, args) => (args.some((a) => /^(--method|-X)$/.test(String(a))) || !byNumber(m[1]) ? null : restOf(byNumber(m[1])))],
  ];
  return (args) => {
    if (args[0] !== 'api' || args[1] === 'graphql' || args.includes('--jq')) return null;
    const url = String(args.find((a, i) => i > 0 && !String(a).startsWith('-')) ?? '');
    const [path, query = ''] = url.split('?');
    for (const [pattern, answer] of routes) {
      const m = path.match(pattern);
      const value = m ? answer(m, new URLSearchParams(query), args) : null;
      if (value != null) return (asked.push(url), JSON.stringify(value));
    }
    return null;
  };
}
