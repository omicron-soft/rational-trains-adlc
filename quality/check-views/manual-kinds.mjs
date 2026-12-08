// @ts-check
// v_manual_steps_by_kind's fixture (#959): the same rows, written by the journal's own row builder, run through BigQuery's
// file here and through the SQLite twin in manual-kinds-959.test.mjs, so the two stores are held to one answer.
import { manualStepRow } from '../journal.mjs';
import { fixtureSql } from './unchanged.mjs';

const T = (/** @type {string} */ hm) => `2026-11-10T${hm}:00Z`;
/** @param {string} step @param {'open' | 'done' | 'dropped'} status @param {string | null} kind @param {string} hm */
const step = (step, status, kind, hm) => manualStepRow({ train: Number(step.split(':')[0]), step, status, title: step, kind, source: 'fixture', recordedAt: T(hm) });

export const MANUAL_KINDS_CASE = Object.freeze({
  manual_steps: [
    step('9901:7.1', 'open', 'cloud_deploy', '08:00'),
    step('9901:7.1', 'done', 'cloud_deploy', '09:00'),
    step('9901:7.2', 'done', 'migration', '08:00'),
    step('9901:7.3', 'open', null, '08:00'),
    step('9901:7.4', 'dropped', 'cloud_deploy', '08:00'),
    step('9902:m1', 'open', 'access', '08:00'),
  ],
  trains: [{ event_id: 't9901', train_issue: 9901, recorded_at: T('07:00'), source: 'fixture', state: 'arrived', kind: 'standard', version: '0.9.1' }],
});

export const MANUAL_KINDS_COLUMNS = Object.freeze(['train_issue', 'version', 'kind', 'allowed', 'steps', 'open_steps', 'done_steps', 'dropped_steps']);
export const MANUAL_KINDS_ORDER = 'train_issue, kind';

export const MANUAL_KINDS_WANT = Object.freeze([
  [9901, '0.9.1', 'cloud_deploy', false, 1, 0, 1, 1],
  [9901, '0.9.1', 'migration', true, 1, 0, 1, 0],
  [9901, '0.9.1', 'unknown', null, 1, 1, 0, 0],
  [9902, null, 'access', true, 1, 1, 0, 0],
]);

/** @param {Record<string, any>} r */
export const manualKindsRow = (r) =>
  MANUAL_KINDS_COLUMNS.map((k) => {
    const v = r[k];
    if (v == null) return null;
    if (k === 'allowed') return v === true || v === 'true' || v === 1;
    return k === 'version' || k === 'kind' ? String(v) : Number(v);
  });

/** @param {Record<string, string>} sql  view name -> BigQuery file text */
export const manualKindsSql = (sql) => `${fixtureSql('v_manual_steps_by_kind', sql, MANUAL_KINDS_CASE)}\nSELECT ${MANUAL_KINDS_COLUMNS.join(', ')} FROM fresh ORDER BY ${MANUAL_KINDS_ORDER}`;

/** @param {{ sql: Record<string, string>, run: (q: string) => Promise<Record<string, any>[]>, say: (ok: boolean, line: string) => void }} o */
export async function checkManualKinds({ sql, run, say }) {
  const what = 'v_manual_steps_by_kind on fixtures';
  try {
    const got = (await run(manualKindsSql(sql))).map(manualKindsRow);
    const ok = JSON.stringify(got) === JSON.stringify(MANUAL_KINDS_WANT);
    say(ok, `${what}: ${ok ? "each train's steps by kind, its newest row only; a cloud deploy outside the allowed kinds, a migration in them, a step before the column unknown; a dropped step counted apart" : `got ${JSON.stringify(got)}, want ${JSON.stringify(MANUAL_KINDS_WANT)}`}`);
  } catch (error) {
    say(false, `${what}: ${/** @type {Error} */ (error).message}`);
  }
}
