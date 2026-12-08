// @ts-check
// A car merges only on the journal's evidence, never on the PR's text (#1508).
import { evidenceOf } from '../cloud-reviewer/lib/report-evidence.mjs';
import { pathsOf } from '../lib/product-paths.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { qualityOff } from '../quality/record.mjs';
import { idParts, text } from '../quality/reviews.mjs';

/** @typedef {Record<string, any>} Row */
/** @typedef {(args: string[]) => string} Git a git in the car's worktree: its stdout, or a throw */

const MISSING = /not found|no such (table|view)|does not exist/i;

/** @param {unknown} error */
const why = (error) => String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 300);
const lines = (/** @type {string} */ out) => out.split('\n').map((l) => l.trim()).filter(Boolean);
const named = (/** @type {string[]} */ ids) => ids.join(', ');

/** @param {Git} git @returns {(spec: string) => string | null} null only where the commit reads and has no such file */
const showOf = (git) => (spec) => {
  try {
    return git(['show', spec]);
  } catch (error) {
    git(['cat-file', '-e', `${spec.split(':')[0]}^{commit}`]);
    try {
      git(['cat-file', '-e', spec]);
    } catch {
      return null;
    }
    throw error;
  }
};

/** @param {Git} git @param {string} from @param {string} to @returns {string[]} unquoted, and a move as both of its paths */
const namesOf = (git, from, to) => git(['-c', 'core.quotePath=false', 'diff', '-z', '--name-only', '--no-renames', from, to]).split('\0').filter(Boolean);

/** @param {unknown} rounds keyed as findingRows writes each row: a late finding's key carries its round */
const counted = (rounds) =>
  (Array.isArray(rounds) ? rounds : []).flatMap((r, i) => [
    ...(r?.findings ?? []).map((/** @type {Row} */ f) => ({ id: `R${i + 1}${f.id}`, key: f.id, head: r.head, verdict: f.verdict })),
    ...(r?.lateFindings ?? []).map((/** @type {Row} */ f) => ({ id: `R${i + 1}${f.id}`, key: `R${i + 1}${f.id}`, head: r.head, verdict: f.verdict })),
  ]).filter((f) => idParts(f.key));

/** @param {number} pr @param {Row[]} rows @param {unknown} rounds @returns {string | null} */
function findingsRefusal(pr, rows, rounds) {
  const list = counted(rounds);
  const lacking = list.filter((f) => !rows.some((r) => r.head === f.head && r.finding_id === f.key && r.verdict === text(f.verdict || 'pending', 20)));
  if (lacking.length) return `the journal lacks ${named(lacking.map((f) => f.id))} (its write failed or has not landed): post the car report again (car-report.mjs --pr ${pr} --post), which writes the rows again`;
  const idOf = (/** @type {Row} */ r) => (/^R\d+/.test(r.finding_id) ? r.finding_id : `R${r.round}${r.finding_id}`);
  // A row no round counts (an id a same-head retry dropped, an on-time G1 a late rerun replaced) holds nothing (#1671).
  const ours = rows.filter((r) => list.some((f) => f.head === r.head && f.key === r.finding_id));
  const pending = ours.filter((r) => (r.verdict ?? 'pending') === 'pending').map(idOf);
  if (pending.length) return `${named(pending)} waits for its verdict in the journal: have it verified (verify-findings.mjs --pr ${pr} --post), and post the car report again`;
  const silent = ours.filter((r) => r.verdict === 'real' && !String(r.note ?? '').trim()).map(idOf);
  if (silent.length) return `${named(silent)} is real and names no outcome: give it, \`--verdict ${silent[0]}=real:fixed in <sha>\`, and post the car report again`;
  return null;
}

/** @param {string[]} commits @param {{ proofs: Row[], e2e: Row[] }} h @returns {Set<string>} a proof's head, and a passing run's commit where its short sha names one alone */
function proven(commits, h) {
  const passed = (/** @type {Row} */ r) => r.verdict === 'PASSED' && Number(r.flows) > 0 && Number(r.flows_passed) === Number(r.flows);
  const ofRun = (/** @type {Row} */ r) => {
    const of = commits.filter((c) => c.startsWith(String(r.commit)));
    return of.length === 1 ? of : [];
  };
  return new Set([...h.proofs.map((p) => p.head), ...h.e2e.filter(passed).flatMap(ofRun)]);
}

const WAITS = 'the evidence is not known, so the car waits';
const PROOF_ARGS = '--file <screenshot> --caption "…"';

/** @param {import('../cloud-reviewer/lib/report-evidence.mjs').Read[]} reads the head's proofs first @returns {string | null} a store with no car_proofs_latest names its install */
function unreadRefusal(reads) {
  const failed = reads.find((x) => 'error' in x);
  if (!failed || !('error' in failed)) return null;
  if (failed === reads[0] && MISSING.test(failed.error)) {
    return `the journal's write store has no readable car_proofs_latest (${failed.error}): the evidence check needs it; install it (node ${systemPrefix()}quality/journal-install.mjs --tables, then --views car_proofs_latest), then run the queue again`;
  }
  return `the journal could not be read (${failed.error}): ${WAITS}`;
}

/** @param {{ pr: number, head: string, commits: string[], touched: string[], ui: RegExp[], git: Git, history: { proofs: Row[], e2e: Row[] } }} o @returns {string | null} */
function proofRefusal({ pr, head, commits, touched, ui, git, history }) {
  const ok = proven(commits, history);
  const keeps = (/** @type {string} */ c) => c === head || !namesOf(git, c, head).some((f) => ui.some((re) => re.test(f)));
  if (commits.some((c) => ok.has(c) && keeps(c))) return null;
  const shown = touched.slice(0, 3).map((f) => `\`${f}\``).join(', ') + (touched.length > 3 ? ', …' : '');
  return `PR #${pr} changes the product's UI (${shown}) and has no proof on ${head.slice(0, 7)} or after its last UI change: record one (node ${systemPrefix()}ci/car-proof.mjs --pr ${pr} ${PROOF_ARGS}), or run its flows`;
}

/**
 * @param {{ pr: number, head: string, base: string, changed?: string[], rounds?: unknown, git: Git, read?: typeof evidenceOf, env?: NodeJS.ProcessEnv, log?: (line: string) => void }} o
 * @returns {Promise<string | null>} why the car is held; every failure is a hold, never a pass
 */
export async function evidenceRefusal({ pr, head, base, changed = [], rounds = [], git, read = evidenceOf, env = process.env, log = (l) => process.stdout.write(`${l}\n`) }) {
  if (qualityOff(env)) {
    log("== the journal's evidence check is off: RT_QUALITY_OFF=1 writes no row, so none is read (#1508)");
    return null;
  }
  try {
    const ui = pathsOf(showOf(git), base).classes.ui;
    const touched = ui.length ? [...new Set([...changed, ...namesOf(git, base, head)])].filter((f) => ui.some((re) => re.test(f))) : [];
    const commits = touched.length ? lines(git(['rev-list', `${base}..${head}`])) : undefined;
    const e = await read({ pr, head }, { history: commits });
    if ('notRead' in e) return `the journal was not read (${e.notRead}): ${WAITS}`;
    const history = commits ? (e.history ?? { proofs: { error: 'no history read' }, e2e: { rows: [] } }) : { proofs: { rows: [] }, e2e: { rows: [] } };
    const unread = unreadRefusal([e.proof.proofs, e.review, history.proofs, history.e2e]);
    if (unread || 'error' in e.review || 'error' in history.proofs || 'error' in history.e2e) return unread;
    const held = findingsRefusal(pr, e.review.rows, rounds);
    if (held || !commits) return held;
    return proofRefusal({ pr, head, commits, touched, ui, git, history: { proofs: history.proofs.rows, e2e: history.e2e.rows } });
  } catch (error) {
    return `the evidence could not be checked (${why(error)}): ${WAITS}`;
  }
}
