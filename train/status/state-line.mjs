// @ts-check
import { TRAIN_STATES } from '../../quality/journal.mjs';

/** #1990: the `train_inputs` input `train/ingest.mjs` writes for each train it reads: its State line's word, `none` for no line. */
export const STATE_LINE = 'state_line';

/** @param {string | null | undefined} iso */
const timeOf = (iso) => (iso == null ? NaN : Date.parse(iso));

/**
 * #1990: the state a view shows, and why, from the journal's move and the State line as the station last saw it. The
 * journal's state stands unless the station first saw the line say another after the journal's move: a move whose row
 * the journal does not have yet. A disagreement either way names both, the one shown and why; none, null.
 * @param {{ state: string, state_at: string | null }} t the journal's move
 * @param {{ value: string, said_at: string | null } | undefined} seen the newest `state_line` input
 * @param {string | null | undefined} readAt the station's last whole read: the time of a value its own file holds, which carries none
 * @returns {{ state: string, state_check: null | { line: { state: string, seen_at: string | null }, journal: { state: string, at: string | null }, shown: 'line' | 'journal', why: string } }}
 */
export function stateOf(t, seen, readAt) {
  const line = seen?.value;
  if (line == null || line === t.state || !TRAIN_STATES.includes(line)) return { state: t.state, state_check: null };
  const seenAt = seen?.said_at ?? readAt ?? null;
  const after = timeOf(seenAt) > timeOf(t.state_at) || (Number.isFinite(timeOf(seenAt)) && !Number.isFinite(timeOf(t.state_at)));
  const journal = `the journal's last move (${t.state}${t.state_at ? ` at ${t.state_at}` : ''})`;
  const why = after
    ? `the State line was seen saying ${line} at ${seenAt}, after ${journal}: the journal lags the line, so the line's ${line} is shown`
    : seenAt
      ? `the State line was seen saying ${line} at ${seenAt}, before ${journal}: the journal is newer, so its ${t.state} is shown`
      : `the State line was seen saying ${line} at a time the station did not keep: ${journal} is shown`;
  return { state: after ? line : t.state, state_check: { line: { state: line, seen_at: seenAt }, journal: { state: t.state, at: t.state_at }, shown: after ? 'line' : 'journal', why } };
}
