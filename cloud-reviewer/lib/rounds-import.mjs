// #1593: the car report's writes of review_rounds, and the one import of the rounds files saved before the table.
import os from 'node:os';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { gcloudToken, query, reviewRoundsSql, ROUNDS_IMPORTED } from '../../quality/journal.mjs';
import { qualityOff, record } from '../../quality/record.mjs';
import { importRounds, roundRows } from './report-rounds.mjs';

const roundsWarn = (line) => process.stderr.write(`== review rounds: ${line}\n`);
const why = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 200);

/**
 * While no import of this host's is recorded (`always`: even then), every rounds file here but `skip`'s as rows; the mark only once all went in. Never throws.
 * @param {{ recordedAt?: string, skip?: number[], always?: boolean, recordImpl?: typeof record, queryImpl?: typeof query, token?: () => string, dir?: string, host?: string, warn?: (line: string) => void, env?: NodeJS.ProcessEnv }} [o]
 */
export async function importOnce({ recordedAt = new Date().toISOString(), skip = [], always = false, recordImpl = record, queryImpl = query, token = gcloudToken, dir = reviewsDir(), host = os.hostname(), warn = roundsWarn, env = process.env } = {}) {
  if (qualityOff(env)) return { done: false, error: 'RT_QUALITY_OFF=1 writes no row' };
  try {
    const sql = reviewRoundsSql([], { host });
    const auth = token();
    const ask = (text) => queryImpl(text, { token: auth, from: 'write' });
    if (!always && (await ask(sql.importedHere)).length) return { done: true };
    const out = await importRounds({ dir, read: async () => (await ask(sql.prs)).map((r) => r.pr), write: recordImpl, recordedAt, skip });
    if (!out.failed.length && !(await recordImpl({ journal_identity: [{ key: ROUNDS_IMPORTED, value: host, recorded_at: recordedAt }] }))?.ok) out.failed.push('the mark');
    if (out.failed.length) warn(`${out.failed.map((pr) => (typeof pr === 'number' ? `PR #${pr}'s rounds file` : pr)).join(', ')} not imported: no import is recorded, so no PR's empty history reads as none; the next report tries again`);
    return { done: !out.failed.length, ...out };
  } catch (error) {
    warn(`the rounds files here not imported (${why(error)}); they stay the cache, and the next report tries again`);
    return { done: false, error: why(error) };
  }
}

/** The PR's rounds as rows, every round in one write, then the import while none is recorded. Never throws. */
export async function recordRounds(pr, rounds, { recordedAt = new Date().toISOString(), source = 'car-report', recordImpl = record, importImpl = importOnce, env = process.env, car = null } = {}) {
  if (qualityOff(env) || !rounds?.length) return null;
  const own = await recordImpl({ review_rounds: roundRows({ pr, car, rounds, recordedAt, source }) });
  return { own, imported: own?.ok ? await importImpl({ recordedAt, skip: [pr], recordImpl, env }) : null };
}

/**
 * #1597: after the activation a changed round of an unposted report lands in the journal too, or the next load drops it
 * (Codex's R1C3); so does a round saveEarlierRounds recovered into the cache, which buildCar then reads as unchanged (#1719, C5).
 * @param {number} pr @param {{ changed: boolean, rounds: any[] }} car @param {{ post: boolean, from: string | undefined, recovered?: boolean, recordImpl?: typeof recordRounds, carIssue?: number | null }} o
 */
export async function roundsInJournal(pr, car, { post, from, recovered = false, recordImpl = recordRounds, carIssue = null }) {
  if (!(car.changed || recovered) || post || from !== 'journal') return;
  if (!(await recordImpl(pr, car.rounds, { car: carIssue }))?.own?.ok) throw new Error(`PR #${pr}'s changed rounds were not written to the journal, their authority: run the report again (#1597)`);
}

/**
 * #1719 (L3): a posted report's rounds write, which recordRounds never throws for, refused before the comment once the journal is their authority.
 * @param {number} pr @param {{ own?: { ok: boolean } } | null | undefined} written @param {{ from: string | undefined, rounds: any[] }} o
 */
export function roundsWritten(pr, written, { from, rounds }) {
  if (from === 'journal' && rounds.length && !written?.own?.ok) throw new Error(`PR #${pr}'s rounds were not written to the journal, their authority: nothing posted; run the report again (#1719)`);
}

/** `car-report.mjs --import-rounds`: the import whether or not one is recorded; its exit code. */
export async function importCommand({ write = (line) => process.stdout.write(`${line}\n`), ...o } = {}) {
  const out = /** @type {{ done: boolean, error?: string, imported?: number[], kept?: number[], failed?: (number | string)[] }} */ (await importOnce({ always: true, ...o }));
  const { imported = [], kept = [], failed = [] } = out;
  write(`${out.done ? 'OK' : 'FAIL'}  review rounds: ${out.error ?? `${imported.length} PRs imported (${imported.join(', ') || 'none'}), ${kept.length} already in the journal or empty, ${failed.length} not imported${failed.length ? ` (${failed.join(', ')})` : ''}`}`);
  return out.done ? 0 : 1;
}
