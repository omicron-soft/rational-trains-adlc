#!/usr/bin/env node
// @ts-check
// node rational-trains/train/manual-step.mjs --train N --list | --sync | --add "<step>" [--blocks next-train] [--owner <whose>]
//   | --done <step> [--why <note>] | --drop <step> --why <text>; <step> is `1060:7.2`, `940:m1`, or `7.2`, `m1`.
// Steps are manual_steps rows, never a box read for its state; the close-out is rendered only after a write.
import { parseArgs } from 'node:util';

import { ghText } from '../quality/gh.mjs';
import { gcloudToken, manualStepRow } from '../quality/journal.mjs';
import { record } from '../quality/record.mjs';
import { changedMeanwhile, ingestSteps, openSteps, placeOf, readCloseOuts, readJournal, writeCloseOut } from './render.mjs';
import { closeIfDone } from './close-out-close.mjs';
import { autopilotNow } from './plan-digest.mjs';
import { kindNote, kindOf, outsideKinds } from './step-kind.mjs';
import { moveStatus } from '../quality/statuses.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';

/** @typedef {import('./render.mjs').Step} Step */

/** Null when none, or more than one, matches. @param {Step[]} steps @param {string} ref */
export function findStep(steps, ref) {
  const r = String(ref ?? '').trim();
  if (!r) return null;
  const exact = steps.filter((s) => s.stepId === r);
  if (exact.length === 1) return exact[0];
  const tail = steps.filter((s) => s.stepId.endsWith(`:${r}`));
  return tail.length === 1 ? tail[0] : null;
}

/** @param {Step[]} steps @param {number} train */
export function nextAddedId(steps, train) {
  const prefix = `${Number(train)}:m`;
  const used = new Set(steps.map((s) => s.stepId).filter((id) => id.startsWith(prefix) && /^\d+$/.test(id.slice(prefix.length))).map((id) => Number(id.slice(prefix.length))));
  let k = 1;
  while (used.has(k)) k++;
  return { id: `${Number(train)}:m${k}`, ordinal: k };
}

/** #1745: at most the 240 characters the line keeps. */
export const JOURNAL_UPDATE_REFUSED = "not added: a journal update is the activation's machine step (update-migrate.mjs --machine: the journal's tables and views, the test costs' repair, the review rounds' import and activation); a destructive one takes --blocks next-train";

/** @param {string} action @param {string | null} title @param {string | null} blocks */
function refuseJournalUpdate(action, title, blocks) {
  if (action === 'add' && kindOf(title, { blocks }) === 'journal_update') throw new Error(JOURNAL_UPDATE_REFUSED);
}

/** #2193: the mode a tripwire step was opened or passed under, said where the owner reads the steps. */
const AUTOPILOT_SAID = Object.freeze({
  soft: "RT_AUTOPILOT=soft (#2193): a tripwire step waits for the owner's --done unless the go carried the car's **Tripwire:** expected line",
  full: 'RT_AUTOPILOT=full (#2193): a tripwire step opens only for a security change; any other trip is journalled done with its reason',
});

/** @param {'soft' | 'full'} [mode] */
const autopilotLine = (mode = autopilotNow()) => `== ${AUTOPILOT_SAID[mode]}`;

/** @param {Step[]} steps */
function stepTable(steps) {
  const cell = (/** @type {unknown} */ v) => String(v ?? '—').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const lines = ['| step | status | where | title | why | when |', '|---|---|---|---|---|---|'];
  for (const s of steps) lines.push(`| \`${s.stepId}\` | ${s.status} | ${cell(placeOf(s))} | ${cell(s.title)} | ${cell(s.why)} | ${cell((s.ts ?? s.recordedAt ?? '').slice(0, 16).replace('T', ' ') || null)} |`);
  return lines.join('\n');
}

/**
 * Never throws; `lines` is what it prints.
 * @param {{ train: number, action: 'list' | 'sync' | 'add' | 'done' | 'drop', step?: string | null, title?: string | null, why?: string | null, blocks?: string | null, owner?: string | null, gh?: typeof ghText, token?: string | null, tokenImpl?: () => string, queryImpl?: any, recordImpl?: (tables: Record<string, Record<string, any>[]>, opts?: any) => Promise<{ ok: boolean, error?: string }>, moveImpl?: import('./close-out-close.mjs').Move, setStateImpl?: import('./close-out-close.mjs').SetState, now?: string, autopilot?: 'soft' | 'full' }} o
 */
export async function manualStep({ train, action, step = null, title = null, why = null, blocks = null, owner = null, gh = ghText, token = null, tokenImpl = gcloudToken, queryImpl, recordImpl = record, moveImpl = moveStatus, setStateImpl, now = new Date().toISOString(), autopilot }) {
  /** @type {string[]} */
  const lines = [];
  try {
    refuseJournalUpdate(action, title, blocks);
    const auth = token ?? tokenImpl();
    const journal = await readJournal([train], { token: auth, from: 'write', ...(queryImpl ? { queryImpl } : {}) });
    let steps = journal.steps.get(Number(train)) ?? [];
    /** @type {Record<string, any>[]} */
    const rows = [];
    if (action === 'add') {
      if (!title) throw new Error('--add needs the step in a few words');
      const { id, ordinal } = nextAddedId(steps, train);
      const kind = kindOf(title, { blocks });
      const s = /** @type {Step} */ ({ stepId: id, train: Number(train), status: 'open', issue: Number(train), ordinal, title, why: null, blocks, owner, ts: now, recordedAt: now, source: 'manual-step', kind });
      rows.push(manualStepRow({ train, step: id, status: 'open', issue: train, ordinal, title, blocks, owner, ts: now, kind, source: 'manual-step', recordedAt: now }));
      steps = [...steps, s];
      lines.push(`== ${id} added, open: ${title}`);
      if (outsideKinds(s)) lines.push(`!! ${kindNote(s)}`);
      // The row's `blocks` holds nothing: the signal never reads the journal to decide.
      if (blocks === 'next train') lines.push(`!! the journal's \`blocks\` holds no train: the signal reads the train's sub-issues. To hold the next train, file this step as a sub-issue of #${Number(train)} with \`**Blocks:** next train\` on its own line (a migration file with no ledger row holds it by itself, #1037)`);
    } else if (action === 'done' || action === 'drop') {
      const s = findStep(steps, String(step));
      if (!s) throw new Error(`#${train} has no step "${step}" (or more than one matches): --list shows them`);
      if (action === 'drop' && !why) throw new Error('--drop needs --why: a dropped step says why');
      const status = action === 'done' ? 'done' : 'dropped';
      rows.push(manualStepRow({ train, step: s.stepId, status, issue: s.issue, ordinal: s.ordinal, title: s.title, why, blocks: s.blocks, owner: s.owner, ts: now, kind: s.kind, source: 'manual-step', recordedAt: now }));
      steps = steps.map((x) => (x.stepId === s.stepId ? { ...x, status, why, ts: now, recordedAt: now } : x));
      lines.push(`== ${s.stepId} ${status}${why ? `: ${why}` : ''}`);
    }
    if (rows.length) {
      const wrote = await recordImpl({ manual_steps: rows }, { token: auth });
      if (!wrote.ok) throw new Error(`the step was not written (${wrote.error})`);
    }
    const closeOut = readCloseOuts({ train, gh }).get(Number(train)) ?? null;
    if (closeOut) {
      const ing = ingestSteps({ train, closeOut: closeOut.number, body: closeOut.body, steps, now, source: 'manual-step' });
      if (action === 'list') {
        if (ing.added || ing.ticked) lines.push(`== close-out #${closeOut.number}: ${ing.added} box(es) not in the journal yet, ${ing.ticked} tick(s) not ingested: --sync takes them`);
        if (!ing.seven.found) lines.push(`== close-out #${closeOut.number} has no step 7 box`);
      } else {
        if (ing.rows.manual_steps.length || ing.rows.train_events.length) {
          const wrote = await recordImpl(ing.rows, { token: auth });
          if (!wrote.ok) throw new Error(`close-out #${closeOut.number}'s step 7 was not ingested (${wrote.error}); its body is left as it is`);
          lines.push(`== close-out #${closeOut.number}: ${ing.added} step(s) recorded from step 7, ${ing.ticked} tick(s) ingested`);
        }
        steps = ing.steps;
        let current = ing.body === closeOut.body;
        if (!current) {
          current = writeCloseOut({ number: closeOut.number, read: closeOut.body, body: ing.body, gh }).edited;
          lines.push(current ? `== close-out #${closeOut.number}: step 7 rendered from the journal` : `!! ${changedMeanwhile(closeOut.number)}`);
        } else if (!ing.seven.found) lines.push(`== close-out #${closeOut.number} has no step 7 box: nothing rendered`);
        if (current && closeOut.open && action !== 'sync') lines.push(...(await closeIfDone({ number: closeOut.number, row: journal.trains.get(Number(train)) ?? null, body: ing.body, steps, gh, moveImpl, setStateImpl, write: (t) => recordImpl(t, { token: auth }) })).lines);
      }
    } else lines.push(`== #${train} has no close-out yet: the steps live in the journal until it is filed`);
    if (action === 'list' || action === 'sync') {
      lines.push(autopilotLine(autopilot));
      lines.push(steps.length ? stepTable(steps) : `== #${train}: no manual step recorded`);
      for (const o of openSteps(steps)) lines.push(`open: ${o}`);
      for (const s of steps.filter(outsideKinds)) lines.push(`!! ${kindNote(s)}`);
    }
    return { ok: true, lines, wrote: rows.length > 0 };
  } catch (error) {
    lines.push(`== manual steps of #${train}: ${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 240)}`);
    return { ok: false, lines, wrote: false };
  }
}

const USAGE = `usage: manual-step.mjs --train N (--list | --sync | --add "<the step>" [--blocks next-train] [--owner <whose>] | --done <step> [--why <note>] | --drop <step> --why <text>)\n`;

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, list: { type: 'boolean', default: false }, sync: { type: 'boolean', default: false }, add: { type: 'string' }, done: { type: 'string' }, drop: { type: 'string' }, why: { type: 'string' }, blocks: { type: 'string' }, owner: { type: 'string' } } });
  const train = Number(a.train);
  const actions = /** @type {const} */ (['list', 'sync', 'add', 'done', 'drop']).filter((k) => (k === 'list' || k === 'sync' ? a[k] : a[k] != null));
  if (!Number.isInteger(train) || train <= 0 || actions.length !== 1) {
    process.stderr.write(USAGE);
    process.exit(2);
  }
  const action = actions[0];
  const r = await manualStep({ train, action, step: action === 'done' ? a.done : action === 'drop' ? a.drop : null, title: a.add ?? null, why: a.why ?? null, blocks: a.blocks === 'next-train' ? 'next train' : a.blocks ?? null, owner: a.owner ?? null });
  for (const l of r.lines) console.log(l);
  process.exitCode = r.ok ? 0 : 1;
}
