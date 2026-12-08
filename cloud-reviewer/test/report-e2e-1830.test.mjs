import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildCar, postedData, renderCar } from '../car-report.mjs';
import { applyE2eVerdicts, e2eLines, ofHead, parseE2eVerdict } from '../lib/report-e2e.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { OLD_CACHES } from '../../lib/files.mjs';

const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
const RUN = { run: 'r1', commit: 'abc1234', verdict: 'FAILED', line: '1 of 2 flows passed; P1 1, P2 0, P3 0', url: 'https://abc.preview.dev', report: 'https://x/r1/report.html', flows: [{ id: 'home', status: /** @type {const} */ ('passed'), error: null }, { id: 'money', status: /** @type {const} */ ('failed'), error: 'no "Total" | on screen' }] };

test('#1830 the run: each flow, the report link, and a failed flow as a finding with its verdict', () => {
  const [line, , note, , , , row] = e2eLines({ selection: null, run: RUN, head: HEAD });
  assert.equal(line, "**End-to-end flows:** FAILED · 1 of 2 flows passed; P1 1, P2 0, P3 0 · home passed, money FAILED · on https://abc.preview.dev · [report, with each step's screenshot](https://x/r1/report.html)");
  assert.match(note, /a finding of this car, verified like a review's .*does not hold the merge by itself\. 1 not verified yet/);
  assert.equal(row, '| money | ` no "Total" \\| on screen ` | pending |');
  const store = applyE2eVerdicts(RUN, {}, ['money=false:the preview was still building']);
  assert.deepEqual(store, { money: { verdict: 'false', note: 'the preview was still building', run: 'r1' } });
  assert.equal(e2eLines({ selection: null, run: RUN, head: HEAD, store }).at(-1), '| money | ` no "Total" \\| on screen ` | false: the preview was still building |');
  assert.equal(e2eLines({ selection: null, run: { ...RUN, run: 'r2' }, head: HEAD, store }).at(-1), '| money | ` no "Total" \\| on screen ` | pending |', 'a rerun inherits no verdict');
  assert.equal(e2eLines({ selection: null, run: { ...RUN, verdict: 'PASSED', flows: [RUN.flows[0]] }, head: HEAD }).length, 1);
  assert.throws(() => applyE2eVerdicts(RUN, {}, ['home=real']), /no failed flow home/);
  assert.throws(() => applyE2eVerdicts(null, {}, ['money=real']), /no failed flow money/);
  assert.throws(() => parseE2eVerdict('money=flaky'), /flow=verdict\[:note\], the verdict one of real, false/);
});

test('#1830 no run of this commit: none reached, not run yet, or no selection', () => {
  assert.equal(e2eLines({ selection: { commit: HEAD, flows: [], reason: "the change reaches no flow's folders (3 files)" }, run: null, head: HEAD })[0], "**End-to-end flows:** none run: the change reaches no flow's folders (3 files).");
  const stale = { ...RUN, commit: 'fff0000' };
  assert.equal(
    e2eLines({ selection: { commit: HEAD, flows: ['money', 'home'], reason: 'x' }, run: stale, head: HEAD })[0],
    `**End-to-end flows:** money, home reached by the change, not run on this commit yet (the last run, \`r1\`, is of another commit): \`${systemPrefix()}ci/cloud-e2e.sh --url <the car's preview> --flows money,home car-<issue>\`.`,
  );
  assert.match(e2eLines({ selection: { commit: `${HEAD}-dirty`, flows: [], reason: 'x' }, run: null, head: HEAD })[0], new RegExp(`no selection for this commit: \`node ${systemPrefix()}ci/e2e-select\\.mjs\`\\.$`));
  assert.equal(ofHead({ commit: 'abc1234-dirty' }, HEAD), false);
  assert.equal(ofHead({ commit: 'unknown' }, HEAD), false);
  assert.equal(ofHead({ commit: HEAD }, HEAD), true);
});

test('#2039 a run of some selected flows names the others as not run', () => {
  const passed = { ...RUN, verdict: 'PASSED', line: null, flows: [RUN.flows[0]] };
  const lines = e2eLines({ selection: { commit: HEAD, flows: ['home', 'money', 'watch'], reason: 'x' }, run: passed, head: HEAD });
  assert.match(lines[0], / · home passed, money NOT RUN, watch NOT RUN · on /);
  assert.equal(lines[2], `_money, watch reached by the change, not run on this commit yet: \`${systemPrefix()}ci/cloud-e2e.sh --url <the car's preview> --flows money,watch car-<issue>\`._`);
  assert.equal(e2eLines({ selection: { commit: 'fff0000', flows: ['home', 'money'], reason: 'x' }, run: passed, head: HEAD }).length, 1);
  assert.equal(e2eLines({ selection: { commit: HEAD, flows: ['home'], reason: 'x' }, run: passed, head: HEAD }).length, 1);
});

test('#1830 the flows add lines after the tests, and change none of the data the merge reads', () => {
  const base = { pr: 9, head: HEAD, tests: { commit: 'abc1234', verdict: 'PASSED' }, rows: [] };
  const plain = renderCar(base);
  const withE2e = renderCar({ ...base, e2e: e2eLines({ selection: null, run: RUN, head: HEAD }) });
  assert.deepEqual(postedData(withE2e), postedData(plain));
  const lines = withE2e.split('\n');
  assert.ok(lines.findIndex((l) => l.startsWith('**End-to-end flows:**')) === lines.findIndex((l) => l.startsWith('**Tests in the cloud:**')) + 2);
});

test('#1830 buildCar reads the branch run and keeps the e2e verdicts', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-1830-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, OLD_CACHES['cloud-e2e']), { recursive: true });
  fs.writeFileSync(path.join(dir, OLD_CACHES['cloud-e2e'], 'feat-9-car.json'), JSON.stringify(RUN));
  const view = { headRefName: 'feat/9-car', headRefOid: HEAD, title: 'feat: x (#9)', commits: [{ oid: HEAD }] };
  const car = buildCar({ pr: 9, view, a: { 'e2e-verdict': ['money=real:fixed in 1234567'] } });
  assert.match(car.body, /\*\*End-to-end flows:\*\* FAILED .*\[report, with each step's screenshot\]\(https:\/\/x\/r1\/report\.html\)/);
  assert.match(car.body, /\| money \| .* \| real: fixed in 1234567 \|/);
  assert.equal(car.files.e2e, path.join(reviewsDir(), 'e2e-verdicts-9.json'));
  assert.deepEqual(car.e2eStore, { money: { verdict: 'real', note: 'fixed in 1234567', run: 'r1' } });
  const other = buildCar({ pr: 9, view: { ...view, headRefName: 'feat/10-other' } });
  assert.match(other.body, /\*\*End-to-end flows:\*\* no selection for this commit/);
});
