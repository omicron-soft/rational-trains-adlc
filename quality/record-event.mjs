#!/usr/bin/env node
//   node rational-trains/quality/record-event.mjs --stage tests_start --id <run>:tests_start \
//     --branch <branch> [--head <commit>] [--pr N] [--detail ...] [--link ...] --source cloud-test
// Without --pr it looks the branch's PR up. Exit 0 whatever happens: an event is never a reason for a script to fail.
import { parseArgs } from 'node:util';

import { record } from './record.mjs';
import { eventRow } from './reviews.mjs';
import { prOf } from './write-test-run.mjs';
import { refreshTrainStatus } from './refresh.mjs';

const { values: a } = parseArgs({
  options: {
    stage: { type: 'string' },
    id: { type: 'string' },
    branch: { type: 'string' },
    head: { type: 'string' },
    pr: { type: 'string' },
    detail: { type: 'string' },
    link: { type: 'string' },
    source: { type: 'string', default: 'script' },
  },
});
try {
  const pr = a.pr ? Number(a.pr) : prOf(a.branch);
  const row = eventRow({ id: a.id, stage: a.stage, ts: new Date(), pr, branch: a.branch, head: a.head, detail: a.detail, link: a.link, source: a.source });
  if (!row) process.stderr.write(`== quality data: no event (stage "${a.stage}" or id missing)\n`);
  else {
    await record({ car_events: [row] });
    refreshTrainStatus(row.pr);
  }
} catch (error) {
  process.stderr.write(`== quality data: no event (${String(error?.message ?? error).slice(0, 200)})\n`);
}
process.exitCode = 0;
