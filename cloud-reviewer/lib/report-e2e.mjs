// @ts-check
import { inlineCode } from './comment.mjs';
import { VERDICTS } from './report-findings.mjs';
import { scrubPosted } from './scrub.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

const RT = systemPrefix();

/** @typedef {{ id: string, status: 'passed' | 'failed', error: string | null }} Flow */
/** @typedef {{ run: string, commit: string, verdict: string, line: string | null, flows: Flow[], report: string | null, url: string | null }} Run */
/** @typedef {{ commit: string, flows: string[], reason: string }} Selection */
/** @typedef {Record<string, { verdict: string, note: string, run: string }>} Store */

const cell = (/** @type {string} */ text) => inlineCode(scrubPosted(text)).replace(/\|/g, '\\|');

/** @param {{ commit?: string } | null} r @param {string} head */
export const ofHead = (r, head) => {
  const c = String(r?.commit ?? '');
  return /^[0-9a-f]{7,40}$/.test(c) && head.startsWith(c);
};

/** "dividends=real:fixed in abc1234" -> ["dividends", { verdict, note }]. @param {string} arg */
export function parseE2eVerdict(arg) {
  const m = String(arg).match(/^([a-z0-9-]+)=(\w+)(?::(.*))?$/);
  if (!m || !VERDICTS.includes(m[2])) throw new Error(`an e2e verdict is flow=verdict[:note], the verdict one of ${VERDICTS.join(', ')}; not "${arg}"`);
  return /** @type {const} */ ([m[1], { verdict: m[2], note: (m[3] ?? '').trim() }]);
}

/** @param {Run | null} run  the head's run, or null @param {Store} stored @param {string[]} given @returns {Store} */
export function applyE2eVerdicts(run, stored, given) {
  const store = { ...stored };
  for (const [flow, v] of given.map(parseE2eVerdict)) {
    if (!run || !run.flows.some((f) => f.id === flow && f.status === "failed")) throw new Error(`there is no failed flow ${flow} in this commit's end-to-end run`);
    store[flow] = { ...v, run: run.run };
  }
  return store;
}

/**
 * The report's lines for the flows.
 * @param {{ selection: Selection | null, run: Run | null, head: string, store?: Store }} options
 * @returns {string[]}
 */
export function e2eLines({ selection, run, head, store = {} }) {
  const last = run && !ofHead(run, head) ? ` (the last run, \`${run.run}\`, is of another commit)` : '';
  if (!run || last) {
    if (!selection || selection.commit !== head) return [`**End-to-end flows:** no selection for this commit: \`node ${RT}ci/e2e-select.mjs\`${last}.`];
    if (!selection.flows.length) return [`**End-to-end flows:** none run: ${selection.reason}.`];
    return [`**End-to-end flows:** ${selection.flows.join(', ')} reached by the change, not run on this commit yet${last}: \`${RT}ci/cloud-e2e.sh --url <the car's preview> --flows ${selection.flows.join(',')} car-<issue>\`.`];
  }
  const failed = run.flows.filter((f) => f.status === 'failed');
  const unrun = selection?.commit === head ? selection.flows.filter((id) => !run.flows.some((f) => f.id === id)) : [];
  const flows = [...run.flows.map((f) => `${f.id} ${f.status === 'passed' ? 'passed' : 'FAILED'}`), ...unrun.map((id) => `${id} NOT RUN`)].join(', ') || 'no flow ran';
  const lines = [`**End-to-end flows:** ${run.verdict}${run.line ? ` · ${run.line}` : ''} · ${flows} · on ${run.url ?? 'its own build'} · ${run.report ? `[report, with each step's screenshot](${run.report})` : 'no report (its upload failed)'}`];
  if (unrun.length) lines.push('', `_${unrun.join(', ')} reached by the change, not run on this commit yet: \`${RT}ci/cloud-e2e.sh --url <the car's preview> --flows ${unrun.join(',')} car-<issue>\`._`);
  if (!failed.length) return lines;
  const verdictOf = (/** @type {Flow} */ f) => (store[f.id]?.run === run.run ? store[f.id] : null);
  return [
    ...lines,
    '',
    `_A failed flow is a finding of this car, verified like a review's (\`--e2e-verdict <flow>=real|false:...\`); it does not hold the merge by itself. ${failed.filter((f) => !verdictOf(f)).length} not verified yet._`,
    '',
    '| flow | error | verdict |',
    '|---|---|---|',
    ...failed.map((f) => {
      const v = verdictOf(f);
      return `| ${f.id} | ${f.error ? cell(f.error) : '–'} | ${v ? `${v.verdict}${v.note ? `: ${scrubPosted(v.note).replace(/[\r\n|]+/g, ' ')}` : ''}` : 'pending'} |`;
    }),
  ];
}
