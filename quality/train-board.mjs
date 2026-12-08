#!/usr/bin/env node
// Sets Train and Car # (the train issue is 0) for a train and its cars; --start moves that car to In Progress.
//   node rational-trains/quality/train-board.mjs --train 565 [--start 569] [--post]
// A dry run prints plan/sub-issue gaps and the label Train Guard would read the train as.
import { parseArgs } from 'node:util';

import { gcloudToken } from './journal.mjs';
import { ghJson, ghText, sleepSync } from './gh.mjs';
import { boardFields, ensureTrainOptionNamed, fieldOf, itemState, labelOf, readManual, readTrain, startFallback, trainStart, trainVersions, versionWarning } from './project-fields.mjs';
import { boardOn } from './board.mjs';
import { moveStatus } from './statuses.mjs';
import { config } from '../lib/config.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';

const PACE_MS = 1500;

export { planOrder } from './project-fields.mjs';

export function carNumbers(planned, subIssues) {
  const subs = subIssues.map(Number);
  const order = [...planned.filter((n) => subs.includes(n)), ...subs.filter((n) => !planned.includes(n))];
  return new Map(order.map((n, i) => [n, i + 1]));
}

// An unlinked car (in the table, no sub-issue) is invisible to every train tool.
export function linkGaps(planned, subIssues) {
  const subs = subIssues.map(Number);
  return { unlinked: planned.filter((n) => !subs.includes(n)), unplanned: subs.filter((n) => !planned.includes(n)) };
}

export function gapLines(train, { unlinked = [], unplanned = [] } = {}) {
  return [
    ...unlinked.map((n) => `!! #${train}: #${n} has a row in the plan table but is not a sub-issue, so no tool of the train sees it: link it (gh api -X POST repos/{owner}/{repo}/issues/${train}/sub_issues -F sub_issue_id=<#${n}'s id>)`),
    ...unplanned.map((n) => `== #${train}: #${n} is a sub-issue with no row in the plan table (a manual tail, or a row missing): its Car # follows the plan's`),
  ];
}

export function boardMutation({ projectId, itemId, trainFieldId, trainOptionId = null, carFieldId, carNumber = null, statusFieldId = null, statusOptionId = null }) {
  const ids = (field) => `projectId: ${JSON.stringify(projectId)}, itemId: ${JSON.stringify(itemId)}, fieldId: ${JSON.stringify(field)}`;
  const parts = [
    ...(trainOptionId ? [`t: updateProjectV2ItemFieldValue(input: { ${ids(trainFieldId)}, value: { singleSelectOptionId: ${JSON.stringify(trainOptionId)} } }) { clientMutationId }`] : []),
    ...(carNumber != null ? [`c: updateProjectV2ItemFieldValue(input: { ${ids(carFieldId)}, value: { number: ${Number(carNumber)} } }) { clientMutationId }`] : []),
    ...(statusFieldId && statusOptionId ? [`s: updateProjectV2ItemFieldValue(input: { ${ids(statusFieldId)}, value: { singleSelectOptionId: ${JSON.stringify(statusOptionId)} } }) { clientMutationId }`] : []),
  ];
  return parts.length ? `mutation {\n  ${parts.join('\n  ')}\n}` : null;
}

function clearMutation({ projectId, itemId, trainFieldId, carFieldId }) {
  const clear = (key, field) => `${key}: clearProjectV2ItemFieldValue(input: { projectId: ${JSON.stringify(projectId)}, itemId: ${JSON.stringify(itemId)}, fieldId: ${JSON.stringify(field)} }) { clientMutationId }`;
  return `mutation {\n  ${clear('t', trainFieldId)}\n  ${clear('c', carFieldId)}\n}`;
}

function itemsOnOption({ projectId, trainFieldName, optionId, gh }) {
  const q = `query($id: ID!, $after: String) { node(id: $id) { ... on ProjectV2 { items(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id content { ... on Issue { number } } fieldValueByName(name: ${JSON.stringify(trainFieldName)}) { ... on ProjectV2ItemFieldSingleSelectValue { optionId } } } } } } }`;
  const found = [];
  let after = null;
  do {
    const answer = JSON.parse(gh(['api', 'graphql', '-f', `query=${q}`, '-F', `id=${projectId}`, ...(after ? ['-f', `after=${after}`] : [])]));
    const items = answer?.data?.node?.items;
    for (const node of items?.nodes ?? []) {
      const v = node?.fieldValueByName;
      if (v?.optionId === optionId && node.content?.number != null) found.push({ id: node.id, number: Number(node.content.number) });
    }
    after = items?.pageInfo?.hasNextPage ? items.pageInfo.endCursor : null;
  } while (after);
  return found;
}

// #417: best-effort, after every write; the next --post clears what a failure leaves.
function clearUnlinked({ train, keep, projectId, trainFieldId, trainFieldName, carFieldId, optionId, gh, pace, sleep }) {
  try {
    for (const { id: itemId, number } of itemsOnOption({ projectId, trainFieldName, optionId, gh })) {
      if (keep.has(number)) continue;
      gh(['api', 'graphql', '-f', `query=${clearMutation({ projectId, itemId, trainFieldId, carFieldId })}`]);
      process.stderr.write(`== train board: #${train}: #${number} unlinked, Train and Car # cleared\n`);
      sleep(pace);
    }
  } catch (error) {
    process.stderr.write(`== train board: #${train}: unlinked items not cleared (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}); the next --post tries again\n`);
  }
}

async function startMoves(train, start, { gh, moveImpl }) {
  await moveImpl(Number(start), 'In Progress', { gh, source: 'train-board', reopen: true });
  await moveImpl(Number(train), 'In Progress', { gh, from: ['Todo'], source: 'train-board' });
}

// Never throws. `trainLast`: the train issue's Train is the tick's "posted" mark, so it is written last.
export async function trainBoard(train, { post = false, start = null, gh = ghText, json = ghJson, startImpl = trainStart, versionsImpl = trainVersions, tokenImpl = gcloudToken, manualImpl = readManual, pace = PACE_MS, sleep = sleepSync, moveImpl = moveStatus, now = new Date(), trainLast = false } = {}) {
  try {
    const issue = readTrain(Number(train), { gh: (args) => JSON.stringify(json(args)) });
    const numbers = carNumbers(issue.planned, issue.cars);
    const gaps = linkGaps(issue.planned, issue.cars);
    if (!post) {
      const read = { title: issue.title, body: issue.body, cars: issue.cars };
      const { label } = labelOf({ train: Number(train), issue: read, started: startFallback({ body: issue.body, createdAt: issue.createdAt, now }), versions: [], manual: null });
      // No store is read here: versions are unread (null), never "none" ([]).
      return { ok: true, numbers, gaps, label, warning: versionWarning({ train, issue, versions: null }) };
    }
    if (!boardOn()) {
      if (start != null) await startMoves(train, start, { gh, moveImpl });
      return { ok: true, numbers, gaps, warning: null, board: 'off' };
    }
    let { projectId, fields } = boardFields({ gh });
    if (!fieldOf(fields, 'Car #')) {
      gh(['project', 'field-create', String(config().boardNumber), '--owner', config().repoOwner, '--name', 'Car #', '--data-type', 'NUMBER']);
      ({ projectId, fields } = boardFields({ gh }));
    }
    let token;
    try {
      token = tokenImpl();
    } catch {
      token = null;
    }
    // An unreadable store is no start, never a reason to leave the board unwritten.
    let fromStore = null;
    if (token) {
      try {
        fromStore = await startImpl(train, { token });
      } catch (error) {
        process.stderr.write(`== train board: #${train}: the store could not be read (${String(error?.message ?? error).split('\n')[0].slice(0, 160)}); its label is made without it\n`);
      }
    }
    const { manual, facts = null } = await manualImpl(Number(train), { gh, token });
    const started = fromStore || startFallback({ body: issue.body, createdAt: issue.createdAt, now, facts });
    // Versions only with the store's start, or the label could flip between two runs.
    const versions = fromStore ? await versionsImpl(train, { token }) : null;
    const read = { title: issue.title, body: issue.body, cars: issue.cars };
    const option = ensureTrainOptionNamed({ projectId, fields, train: Number(train), ...labelOf({ train: Number(train), issue: read, started, versions, manual, facts }), manual, gh });
    const trainOptionId = option.id;
    const warning = versionWarning({ train, issue: read, versions, facts, name: option.name });
    ({ fields } = boardFields({ gh }));
    const field = (name) => fieldOf(fields, name);
    const items = trainLast ? [...numbers, [Number(train), 0]] : [[Number(train), 0], ...numbers];
    for (const [n, carNumber] of items) {
      const { id: itemId, values } = itemState(n, { gh });
      const mutation = boardMutation({
        projectId,
        itemId,
        trainFieldId: field('Train').id,
        trainOptionId: values.Train === trainOptionId ? null : trainOptionId,
        carFieldId: field('Car #').id,
        carNumber: Number(values['Car #']) === carNumber && values['Car #'] != null ? null : carNumber,
      });
      if (!mutation) continue;
      gh(['api', 'graphql', '-f', `query=${mutation}`]);
      sleep(pace);
    }
    if (start != null) await startMoves(train, start, { gh, moveImpl });
    const keep = new Set([Number(train), ...issue.cars.map(Number)]);
    clearUnlinked({ train, keep, projectId, trainFieldId: field('Train').id, trainFieldName: field('Train').name, carFieldId: field('Car #').id, optionId: trainOptionId, gh, pace, sleep });
    return { ok: true, numbers, gaps, warning };
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0].slice(0, 200);
    process.stderr.write(`== train board: #${train} not updated (${reason}); nothing else is affected\n`);
    return { ok: false, error: reason };
  }
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string', multiple: true, default: [] }, start: { type: 'string' }, post: { type: 'boolean', default: false } } });
  if (!a.train.length) {
    process.stderr.write('usage: train-board.mjs --train N [--train M ...] [--start <car issue>] [--post]\n');
    process.exit(2);
  }
  for (const t of a.train) {
    const r = await trainBoard(Number(t), { post: a.post, start: a.start ? Number(a.start) : null });
    if (r.ok) console.log(`== #${t}: ${[...r.numbers].map(([n, i]) => `${i}:#${n}`).join(' ')}${a.post ? (r.board === 'off' ? " (no board: Car # is the plan's order)" : ' (on the board)') : ''}`);
    if (r.label) console.log(`== #${t} reads as: ${r.label}`);
    if (r.ok) for (const line of gapLines(Number(t), r.gaps)) console.log(line);
    if (r.warning) console.log(`!! ${r.warning}`);
  }
}
