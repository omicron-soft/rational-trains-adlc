// @ts-check
// The car report's `## Review` and `## Proof`, rendered from the journal's rows alone, never from the report's memory (#1507).
import { gcloudToken, ofRepo, query } from '../../quality/journal.mjs';
import { qualityOff } from '../../quality/record.mjs';
import { inlineCode } from './comment.mjs';
import { ofHead } from './report-e2e.mjs';
import { scrubPosted } from './scrub.mjs';

/** @typedef {Record<string, any>} Row */
/** @typedef {{ rows: Row[] } | { error: string }} Read */
/** @typedef {{ tests: Read, e2e: Read, proofs: Read }} Proof */
/** @typedef {{ proofs: Read, e2e: Read }} History */
/** @typedef {{ pr: number, head: string } & ({ review: Read, proof: Proof, history?: History } | { notRead: string })} Evidence */

const Q = '`{{project}}.{{dataset}}';
const MINE = ofRepo();
const SHA = /^[0-9a-f]{40}$/;
const NOT_POSTED = 'they are read from the journal once `--post` has written the rows';
const OFF = 'RT_QUALITY_OFF=1 writes no row, so none is read';

/** A short commit of this head, never a dirty or a coverage run. @param {string} head */
const ofCommit = (head) => `LENGTH(\`commit\`) >= 7 AND \`commit\` = SUBSTR('${head}', 1, LENGTH(\`commit\`)) AND ${MINE}`;

/** @param {number} pr @param {string} head */
export const evidenceSql = (pr, head) => ({
  findings: `SELECT round, head, finding_id, reviewer, severity, title, place, verdict, note FROM ${Q}.findings_latest\` WHERE pr = ${pr} AND round IS NOT NULL AND ${MINE} ORDER BY round, finding_id`,
  tests: `SELECT run_id, \`commit\`, verdict, report_url, started_at FROM ${Q}.test_runs_latest\` WHERE NOT IFNULL(dirty, FALSE) AND NOT IFNULL(coverage_build, FALSE) AND ${ofCommit(head)} ORDER BY started_at`,
  e2e: `SELECT run_id, \`commit\`, verdict, target, flows, flows_passed, failed, report_url, started_at FROM ${Q}.e2e_runs_latest\` WHERE ${ofCommit(head)} ORDER BY started_at`,
  proofs: `SELECT kind, caption, url, sha256, bytes, recorded_at FROM ${Q}.car_proofs_latest\` WHERE pr = ${pr} AND head = '${head}' AND ${MINE} ORDER BY recorded_at, sha256`,
});

/**
 * The queue's history (#1508), never the report's: proofs and flow runs on the PR's own commits, its head among them.
 * @param {number} pr @param {string[]} commits full, each checked before it is written into the text
 */
export const historySql = (pr, commits) => {
  const ours = commits.filter((c) => SHA.test(c));
  const heads = ours.map((c) => `'${c}'`).join(', ') || 'NULL';
  const any = ours.map((c) => `\`commit\` = SUBSTR('${c}', 1, LENGTH(\`commit\`))`).join(' OR ') || 'FALSE';
  return {
    proofs: `SELECT head, kind, sha256, recorded_at FROM ${Q}.car_proofs_latest\` WHERE pr = ${pr} AND head IN (${heads}) AND ${MINE} ORDER BY recorded_at, sha256`,
    e2e: `SELECT run_id, \`commit\`, verdict, flows, flows_passed, started_at FROM ${Q}.e2e_runs_latest\` WHERE LENGTH(\`commit\`) >= 7 AND (${any}) AND ${MINE} ORDER BY started_at`,
  };
};

/** @param {unknown} error */
const why = (error) => String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 300);

/** @template T @param {() => Promise<T>} read @returns {Promise<{ rows: T } | { error: string }>} */
const settled = (read) => Promise.resolve().then(read).then((rows) => ({ rows }), (error) => ({ error: why(error) }));

/**
 * The write store's rows (#1507: never a pulled copy that may be minutes old); each read that fails is its `error`,
 * nothing in its place, and the others stand: a journal with no car_proofs yet still shows the runs.
 * `history`, the queue's alone, adds the proofs and flow runs on those commits; the report reads its head only.
 * @param {{ pr: number, head: string }} at @param {{ queryImpl?: typeof query, token?: () => string, history?: string[] }} [o] @returns {Promise<Evidence>}
 */
export async function evidenceOf({ pr, head }, { queryImpl = query, token = gcloudToken, history = undefined } = {}) {
  const failed = (/** @type {{ error: string }} */ e) => ({ pr, head, review: e, proof: { tests: e, e2e: e, proofs: e }, ...(history && { history: { proofs: e, e2e: e } }) });
  if (!Number.isInteger(pr) || pr <= 0 || !SHA.test(head)) return failed({ error: `not a PR and full commit: #${pr} at ${head}` });
  const sql = evidenceSql(pr, head);
  const auth = await settled(async () => token());
  const read = (/** @type {string} */ text) => queryImpl(text, { token: 'rows' in auth ? auth.rows : '', from: 'write' });
  if ('error' in auth) return failed(auth);
  const ofThisHead = async (/** @type {string} */ text) => (await read(text)).filter((/** @type {Row} */ r) => ofHead(r, head));
  const [review, tests, e2e, proofs] = await Promise.all([settled(() => read(sql.findings)), settled(() => ofThisHead(sql.tests)), settled(() => ofThisHead(sql.e2e)), settled(() => read(sql.proofs))]);
  if (!history) return { pr, head, review, proof: { tests, e2e, proofs } };
  const past = historySql(pr, history);
  const [pastProofs, pastE2e] = await Promise.all([settled(() => read(past.proofs)), settled(() => read(past.e2e))]);
  return { pr, head, review, proof: { tests, e2e, proofs }, history: { proofs: pastProofs, e2e: pastE2e } };
}

/** @param {unknown} text */
const cell = (text) => scrubPosted(String(text ?? '')).replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|');
/** @param {unknown} text */
const cellCode = (text) => inlineCode(scrubPosted(String(text ?? ''))).replace(/\|/g, '\\|');
/** @param {unknown} url @param {string} words */
const linked = (url, words) => (url ? `[${words}](${url})` : 'no report linked');
/** @param {string} head */
const short = (head) => `\`${head.slice(0, 7)}\``;

/** `real: fixed in abc1234`, `false: <why>`, or `pending`. @param {Row} f */
const outcomeOf = (f) => {
  const verdict = String(f.verdict ?? '').trim() || 'pending';
  return f.note ? `${verdict}: ${cell(f.note)}` : verdict;
};

/** @param {Row[]} findings */
function reviewLines(findings) {
  if (!findings.length) return ['No finding recorded for this PR.'];
  return [
    '| # | round | reviewer | sev | finding | where | outcome |',
    '|---|---|---|---|---|---|---|',
    ...findings.map((f) => `| ${cell(f.finding_id)} | ${cell(f.round)} | ${cell(f.reviewer)} | ${cell(f.severity ?? '–')} | ${cell(f.title)} | ${f.place ? cellCode(f.place) : '–'} | ${outcomeOf(f)} |`),
  ];
}

/** @param {Row} r */
const flowsText = (r) => {
  const passed = Number(r.flows_passed ?? 0);
  const where = r.target ? ` on ${cell(r.target)}` : '';
  const failed = r.failed ? ` (failed: ${cell(r.failed)})` : '';
  return `- End-to-end flows: ${cell(r.verdict ?? 'UNKNOWN')}, ${passed} of ${Number(r.flows ?? passed)} passed${where}${failed}, ${linked(r.report_url, "the report, each step's screenshot")}`;
};

/** @param {Row} p */
const proofText = (p) => {
  const kind = String(p.kind ?? 'file');
  return `- ${kind[0].toUpperCase()}${kind.slice(1)}: "${cell(p.caption)}" (${linked(p.url, 'link')}, sha256 \`${String(p.sha256 ?? '').slice(0, 12)}…\`)`;
};

/** @param {{ error: string }} read */
const notShown = (read) => `Not shown: the journal could not be read: ${cell(read.error)}.`;

/** @param {Row} t */
const testText = (t) => `- Tests: ${cell(t.verdict ?? 'UNKNOWN')} on \`${cell(t.commit)}\`, ${linked(t.report_url, "the run's report")}`;

/** One failed read is its own line; all three failing alike is one. @param {Proof} proof @param {string} head */
function proofLines(proof, head) {
  const parts = /** @type {const} */ ([['Tests', proof.tests, testText], ['End-to-end flows', proof.e2e, flowsText], ['Proofs', proof.proofs, proofText]]);
  const errors = new Set(parts.map(([, read]) => ('error' in read ? read.error : null)));
  if (errors.size === 1 && !errors.has(null)) return [notShown(/** @type {{ error: string }} */ (proof.tests))];
  const lines = parts.flatMap(([what, read, line]) => ('error' in read ? [`- ${what}: ${notShown(read).replace(/^N/, 'n')}`] : read.rows.map(line)));
  return lines.length ? lines : [`No proof recorded for ${short(head)}.`];
}

/** The two sections, in this order, each from the rows alone. @param {Evidence} e @returns {string} */
export function renderEvidence(e) {
  if ('notRead' in e) return ['## Review', '', `Not read: ${e.notRead}.`, '', '## Proof', '', `Not read: ${e.notRead}.`].join('\n');
  const review = 'error' in e.review ? [notShown(e.review)] : reviewLines(e.review.rows);
  const proof = proofLines(e.proof, e.head);
  return ['## Review', '', ...review, '', '## Proof', '', ...proof].join('\n');
}

/**
 * What the car report opens with: read only once its rows are written (`post`), and never under RT_QUALITY_OFF=1.
 * @param {{ pr: number, head: string, post: boolean, env?: NodeJS.ProcessEnv, read?: typeof evidenceOf }} o
 */
export async function carEvidence({ pr, head, post, env = process.env, read = evidenceOf }) {
  if (!post) return renderEvidence({ pr, head, notRead: NOT_POSTED });
  if (qualityOff(env)) return renderEvidence({ pr, head, notRead: OFF });
  return renderEvidence(await read({ pr, head }));
}

/** The sections first, under the report's heading; the report's own tables follow under `### The rounds`. @param {string} body @param {string} sections */
export function withEvidence(body, sections) {
  const lines = body.split('\n');
  const at = lines.findIndex((line) => line.startsWith('### Car report:'));
  if (at < 0) return `${sections}\n\n${body}`;
  return [...lines.slice(0, at + 1), '', sections, '', '### The rounds', ...lines.slice(at + 1)].join('\n');
}
