import { ofRepo } from './journal.mjs';
import { querySync } from './journal-sync.mjs';
import { STATUS_STAGES as STAGE_OF, statusesOf } from './board-fields.mjs';

const issuesOf = (issues) => [...new Set((issues ?? []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];

/** Plain SQL both stores answer: no QUALIFY, UNNEST or ARRAY_AGG. */
export function statusesSql(issues) {
  const details = issuesOf(issues).map((n) => `'#${n}'`);
  return `SELECT detail, stage, ts FROM \`{{project}}.{{dataset}}.car_events_latest\` WHERE stage IN (${Object.values(STAGE_OF).map((s) => `'${s}'`).join(', ')}) AND detail IN (${details.join(', ')}) AND ${ofRepo()}`;
}

/** One read; per issue the newest move, the rank breaking a tie, and no move is a null Status (Todo). */
export function journalStatuses(issues, { read = querySync } = {}) {
  const wanted = issuesOf(issues);
  return statusesOf(wanted.length ? read(statusesSql(wanted)) : [], wanted);
}
