import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { carEvidence, evidenceOf, evidenceSql, historySql, renderEvidence, withEvidence } from '../lib/report-evidence.mjs';

const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
const EARLIER = '9999999def5678abc1234def5678abc1234def56';
const OTHER_REPO = 'someone-else/another-repo';
const T = (hm) => `2026-11-23T${hm}:00Z`;
const SHA = (c) => c.repeat(64);

const finding = (o) => ({ pr: 77, recorded_at: T('10:00'), source: 'car-report', kind: 'kept', ...o });
const ROWS = {
  findings: [
    finding({ head: EARLIER, finding_id: 'R1S1', round: 1, reviewer: 'sonnet', severity: 'P1', title: 'the lock is | never released', place: 'train/x.mjs:40', verdict: 'real', note: 'fixed in abc1234' }),
    finding({ head: EARLIER, finding_id: 'R1G2', round: 1, reviewer: 'gemini', severity: 'P2', title: 'a null head', place: 'train/x.mjs:88', verdict: 'false', note: 'the caller checks it first' }),
    finding({ head: HEAD, finding_id: 'S1', round: 2, reviewer: 'sonnet', severity: 'P3', title: 'a slow read', place: 'train/y.mjs:3', verdict: 'pending' }),
    finding({ head: HEAD, finding_id: 'S1', round: 2, reviewer: 'sonnet', severity: 'P3', title: 'another PR', verdict: 'real', pr: 78 }),
    finding({ head: HEAD, finding_id: 'S2', round: 2, reviewer: 'sonnet', severity: 'P1', title: 'another repository', verdict: 'real', repo: OTHER_REPO }),
  ],
  test_runs: [
    { run_id: 'run-head', recorded_at: T('10:00'), started_at: T('09:50'), source: 'wrapper', verdict: 'PASSED', from_summary: true, commit: 'abc1234d', report_url: 'https://storage.cloud.google.com/b/run-head/report.html' },
    { run_id: 'run-earlier', recorded_at: T('09:00'), started_at: T('08:50'), source: 'wrapper', verdict: 'FAILED', from_summary: true, commit: '9999999d', report_url: 'https://x/earlier' },
    { run_id: 'run-dirty', recorded_at: T('10:05'), started_at: T('10:00'), source: 'wrapper', verdict: 'PASSED', from_summary: true, commit: 'abc1234d', dirty: true, report_url: 'https://x/dirty' },
  ],
  e2e_runs: [{ run_id: 'e2e-head', recorded_at: T('10:10'), started_at: T('10:00'), commit: 'abc1234', verdict: 'PASSED', target: 'the car preview', flows: 3, flows_passed: 3, flows_failed: 0, report_url: 'https://x/e2e' }],
  car_proofs: [
    { pr: 77, head: HEAD, sha256: SHA('9'), recorded_at: T('10:20'), kind: 'screenshot', caption: 'the new Inbox strip', url: 'https://storage.cloud.google.com/b/proofs/77/shot.png', bytes: 10, source: 'car-proof' },
    { pr: 77, head: EARLIER, sha256: SHA('8'), recorded_at: T('09:20'), kind: 'screenshot', caption: 'an earlier head', url: 'https://x/earlier.png', source: 'car-proof' },
    { pr: 78, head: HEAD, sha256: SHA('7'), recorded_at: T('10:20'), kind: 'screenshot', caption: 'another PR', url: 'https://x/78.png', source: 'car-proof' },
    { pr: 77, head: HEAD, sha256: SHA('6'), recorded_at: T('10:20'), kind: 'screenshot', caption: 'another repository', url: 'https://x/other.png', source: 'car-proof', repo: OTHER_REPO },
  ],
};

const reader = (db) => async (sql) => db.query(sql);
const read = async (rows) => {
  const db = fixtureJournal({ rows });
  try {
    return await evidenceOf({ pr: 77, head: HEAD }, { queryImpl: reader(db), token: () => 'sqlite' });
  } finally {
    db.close();
  }
};

// protects: a finding, a run or a proof shown that is not in the journal, or one in it left out
test("#1507 `## Review` lists every finding of the PR with its outcome, `## Proof` the head's runs and proofs, each linked", async () => {
  const text = renderEvidence(await read(ROWS));
  assert.equal(
    text,
    [
      '## Review',
      '',
      '| # | round | reviewer | sev | finding | where | outcome |',
      '|---|---|---|---|---|---|---|',
      '| R1G2 | 1 | gemini | P2 | a null head | ` train/x.mjs:88 ` | false: the caller checks it first |',
      '| R1S1 | 1 | sonnet | P1 | the lock is \\| never released | ` train/x.mjs:40 ` | real: fixed in abc1234 |',
      '| S1 | 2 | sonnet | P3 | a slow read | ` train/y.mjs:3 ` | pending |',
      '',
      '## Proof',
      '',
      "- Tests: PASSED on `abc1234d`, [the run's report](https://storage.cloud.google.com/b/run-head/report.html)",
      "- End-to-end flows: PASSED, 3 of 3 passed on the car preview, [the report, each step's screenshot](https://x/e2e)",
      `- Screenshot: "the new Inbox strip" ([link](https://storage.cloud.google.com/b/proofs/77/shot.png), sha256 \`999999999999…\`)`,
    ].join('\n'),
  );
});

// protects: an empty or unreadable journal rendered as if it held evidence, or the report's memory shown in its place
test('#1507 no rows, an unreadable journal and an unread one each give their own line in both sections', async () => {
  assert.equal(renderEvidence(await read({})), ['## Review', '', 'No finding recorded for this PR.', '', '## Proof', '', 'No proof recorded for `abc1234`.'].join('\n'));
  const broken = await evidenceOf({ pr: 77, head: HEAD }, { queryImpl: async () => Promise.reject(new Error('Not found: Table car_proofs')), token: () => 't' });
  const line = 'Not shown: the journal could not be read: Not found: Table car_proofs.';
  assert.equal(renderEvidence(broken), ['## Review', '', line, '', '## Proof', '', line].join('\n'));
  const db = fixtureJournal({ rows: ROWS });
  try {
    const noTable = async (sql) => (sql.includes('car_proofs_latest') ? Promise.reject(new Error('Not found: Table car_proofs_latest')) : db.query(sql));
    const half = renderEvidence(await evidenceOf({ pr: 77, head: HEAD }, { queryImpl: noTable, token: () => 't' }));
    assert.match(half, /^## Review\n\n\| # \|[^]*\| S1 \| 2 \|[^]*\n\n## Proof\n\n- Tests: PASSED on `abc1234d`, [^\n]*\n- End-to-end flows: PASSED, [^\n]*\n- Proofs: not shown: the journal could not be read: Not found: Table car_proofs_latest\.$/);
  } finally {
    db.close();
  }
  const noToken = await evidenceOf({ pr: 77, head: HEAD }, { token: () => assert.fail('no token') });
  assert.match(renderEvidence(noToken), /^## Review\n\nNot shown: the journal could not be read: no token\.\n\n## Proof\n\nNot shown: the journal could not be read: no token\.$/);
  assert.match(await carEvidence({ pr: 77, head: HEAD, post: false, read: () => assert.fail('read') }), /^## Review\n\nNot read: they are read from the journal once `--post` has written the rows\.\n\n## Proof\n\nNot read: /);
  assert.match(await carEvidence({ pr: 77, head: HEAD, post: true, env: { RT_QUALITY_OFF: '1' }, read: () => assert.fail('read') }), /Not read: RT_QUALITY_OFF=1 writes no row, so none is read\./);
});

// protects: a query of the four that reads another deployment's rows
test("#1507 every evidence query reads this deployment's rows alone", () => {
  for (const [name, sql] of Object.entries({ ...evidenceSql(77, HEAD), ...historySql(77, [HEAD]) })) assert.match(sql, /\bAND repo = '\{\{repo\}\}'/, name);
});

// protects: the queue's history leaking into the report, or reading another PR's proofs or a text that is no commit
test("#1508 the queue's history reads the PR's own commits; the report still shows its head alone", async () => {
  assert.match(historySql(77, [HEAD, "x' OR 1=1 --"]).proofs, new RegExp(`WHERE pr = 77 AND head IN \\('${HEAD}'\\) AND`));
  assert.match(historySql(77, []).e2e, /AND \(FALSE\) AND/);
  const db = fixtureJournal({ rows: ROWS });
  try {
    const e = await evidenceOf({ pr: 77, head: HEAD }, { queryImpl: async (sql) => db.query(sql), token: () => 't', history: [HEAD, EARLIER] });
    assert.ok('history' in e && e.history);
    assert.deepEqual('rows' in e.history.proofs && e.history.proofs.rows.map((p) => p.head).sort(), [EARLIER, HEAD]);
    assert.deepEqual('rows' in e.history.e2e && e.history.e2e.rows.map((r) => r.run_id), ['e2e-head']);
    assert.equal(renderEvidence(e), renderEvidence(await read(ROWS)), 'the report renders its head alone');
  } finally {
    db.close();
  }
});

// protects: the sections placed after the report's own tables, or its heading and hidden data lost
test("#1507 the sections open the report, under its heading, and its tables follow under `### The rounds`", () => {
  const body = ['<!-- car-report -->', '### Car report: PR #77 · `abc1234`', '', '**Tests in the cloud:** PASSED', '', '<!-- car-report-data {} -->'].join('\n');
  assert.equal(withEvidence(body, '## Review\n\nx\n\n## Proof\n\ny'), ['<!-- car-report -->', '### Car report: PR #77 · `abc1234`', '', '## Review', '', 'x', '', '## Proof', '', 'y', '', '### The rounds', '', '**Tests in the cloud:** PASSED', '', '<!-- car-report-data {} -->'].join('\n'));
});
