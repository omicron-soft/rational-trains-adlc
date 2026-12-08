import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { keyRounds, statusRows } from '../lib/finding-key.mjs';
import { blockersOf, fixesToVerify, reviewsHold, startRefusal } from '../lib/ladder.mjs';
import { byFinding, byFindingLines } from '../lib/report-findings.mjs';
import { buildCar } from '../car-report.mjs';
import { reviewsRefusal } from '../../train/queue-reviews.mjs';

const H1 = 'a1'.repeat(20);
const H2 = 'b2'.repeat(20);
const H3 = 'c3'.repeat(20);
const AT = '2026-11-26T09:00:00.000Z';
const CODE = Array.from({ length: 40 }, (_, i) => `const line${i + 1} = ${i};`);
const read = () => CODE;
const DEV = { id: 'claude-code:aaaa1111-0000/lane2', host: 'claude-code', session: 'aaaa1111-0000', agent: 'lane2', model: null, role: 'developer' };
const VERIFIER = { id: 'claude-code:bbbb2222-0000', host: 'claude-code', session: 'bbbb2222-0000', agent: null, model: 'claude-opus-5-5' };
const p1 = (o = {}) => ({ id: 'S1', model: 'Sonnet', focus: 'general', kind: 'kept', severity: 'P1', title: 'Missing null check before reading user.email', where: 'src/a.mjs:10', verdict: 'real', by: VERIFIER, note: '', also: [], ...o });
const OTHER = { id: 'S2', where: 'src/b.mjs:3', title: 'The cache is never cleared' };
const round = (head, findings) => ({ head, sonnet: { ran: true, gate: 'PASS' }, places: [], findings, known: [], authors: [DEV] });
const keyed = (...perRound) => {
  const rounds = perRound.map((findings, i) => round([H1, H2, H3][i], findings));
  keyRounds({ pr: 7, rounds, head: rounds.at(-1).head, at: AT, read, authors: [DEV] });
  return rounds;
};
const unkeyed = (rounds) => JSON.parse(JSON.stringify(rounds, (k, v) => (k === 'key' || k === 'anchor' ? undefined : v)));
const fixedAt = (rounds, head, by = VERIFIER) => rounds.map((r, i) => (i === rounds.length - 1 ? { ...r, findings: r.findings.map((f) => ({ ...f, fixed: { head, at: AT, by } })) } : r));

// protects: a P1 an earlier round reported counted as new in round 2, or a first report in round 2 read as a repeat
test('#1594 "new P1" is computed from the keys: a P1 seen again in a later round is not new, one seen first in round 2 is', () => {
  const rounds = keyed([p1()], [p1({ where: 'src/a.mjs:12' }), p1(OTHER)]);
  assert.deepEqual(blockersOf(rounds, 2, 2).map((b) => [b.id, b.novelty]), [['R2S1', 'seen'], ['R2S2', 'new']]);
  assert.equal(reviewsHold({ rounds, head: H2, lastRound: 2 }), "round 2, the last, has a verified real P1 not yet fixed: R2S1 (an earlier round's, not new), R2S2");
  assert.deepEqual(blockersOf(unkeyed(rounds), 2, 2).map((b) => b.novelty), ['unknown', 'unknown'], 'a legacy round names no key: never new, never seen');
  assert.equal(reviewsHold({ rounds: unkeyed(rounds), head: H2, lastRound: 2 }), 'round 2, the last, has a verified real P1 not yet fixed: R2S1, R2S2');
});

// protects: an unchanged P1 reported in rounds 1 and 2 let through the queue because it is not new (the grill's G4)
test('#1594 a repeated P1 is not new, and the queue still refuses it until a non-author verifies its fix at the head', () => {
  const rounds = keyed([p1()], [p1()]);
  assert.deepEqual(blockersOf(rounds, 2, 2).map((b) => b.novelty), ['seen']);
  const refusal = (rs, head) => reviewsRefusal({ pr: 7, head, rounds: rs, file: '/nowhere/rounds-7.json', lastRound: () => 2, write: () => {} });
  assert.match(String(refusal(rounds, H2)), /do not let it merge: round 2, the last, has a verified real P1 not yet fixed: R2S1 \(an earlier round's, not new\)\./);
  assert.match(String(refusal(rounds, H3)), /not verified fixed at c3c3c3c: R2S1 \(an earlier round's, not new\); a session that did not write the car re-reads each/);
  assert.match(String(refusal(fixedAt(rounds, H3, { ...DEV, agent: null }), H3)), /not verified fixed at c3c3c3c/, "a fix the car's own session recorded");
  assert.equal(refusal(fixedAt(rounds, H3), H3), null);
});

// protects: a round 3 run for a repeat that earned none, or a repeat left with no fix check because no round 3 came
test('#1594 a three-round car: round 2 earns round 3 only by a new blocker; a repeat is fixed and verified at the head instead', () => {
  const repeat = keyed([p1()], [p1()]);
  assert.match(String(startRefusal({ pr: 7, head: H3, rounds: repeat, last: 3 })), /^PR #7: round 3 would review c3c3c3c, and the ladder starts none: round 2's verified real blocking findings \(R2S1\) were all reported in an earlier round, so none is new \(#1594\)/);
  assert.match(String(reviewsHold({ rounds: repeat, head: H2, lastRound: 3 })), /^round 2, whose blocking findings an earlier round all reported \(so no round 3, #1594\), has a verified real blocking finding not yet fixed: R2S1/);
  assert.deepEqual(fixesToVerify({ rounds: repeat, head: H3, lastRound: 3 }), ['R2S1'], 'offered to verify-findings as a fix check');
  assert.equal(reviewsHold({ rounds: fixedAt(repeat, H3), head: H3, lastRound: 3 }), null);
  const fresh = keyed([p1()], [p1({ ...OTHER, severity: 'P2' })]);
  assert.equal(startRefusal({ pr: 7, head: H3, rounds: fresh, last: 3 }), null);
  assert.equal(reviewsHold({ rounds: fresh, head: H3, lastRound: 3 }), 'round 2 has a verified real blocking finding: R2S2; its fix is reviewed in round 3');
  assert.deepEqual(fixesToVerify({ rounds: fresh, head: H3, lastRound: 3 }), []);
  assert.equal(startRefusal({ pr: 7, head: H3, rounds: unkeyed(repeat), last: 3 }), null, 'of unknown identity: the old ladder');
  const waiting = keyed([p1()], [p1({ verdict: 'pending' })]);
  assert.equal(startRefusal({ pr: 7, head: H3, rounds: waiting, last: 3 }), null, 'a verdict not given yet decides nothing');
});

// protects: one defect two reviewers saw shown twice, or a report left out of the grouping
test('#1594 the car report shows each finding once, with its status and the reviewers and rounds that saw it', () => {
  const rounds = keyed([p1(), p1({ id: 'C1', model: 'Codex' }), p1({ ...OTHER, id: 'C2', model: 'Codex', verdict: 'false' })], [p1({ where: 'src/a.mjs:12', verdict: 'pending', by: undefined })]);
  const groups = byFinding(rounds, { statuses: statusRows({ pr: 7, rounds, head: H2, recordedAt: AT, authors: [DEV] }).rows, head: H2 });
  assert.deepEqual(groups.map((g) => [g.reports.map((r) => r.id), g.models, g.slots, g.status]), [[['R1S1', 'R1C1', 'S1'], ['Sonnet', 'Codex'], [0, 1], 'open'], [['R1C2'], ['Codex'], [0], 'false']], 'the head\'s own reports by their bare ids, as a verdict takes them');
  const lines = byFindingLines(groups, { code: (t) => `\`${t}\``, round: (slot) => `${slot + 1} / 2` });
  assert.equal(lines.filter((l) => /^\| `F/.test(l)).length, 2);
  assert.ok(lines.includes(`| \`${rounds[0].findings[0].key.slice(0, 8)}\` | P1 | open | \`Missing null check before reading user.email\` | \`src/a.mjs:10\` | Sonnet, Codex | 1 / 2, 2 / 2 | R1S1, R1C1, S1 |`));
  assert.deepEqual(byFindingLines([], { code: String, round: String }), []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'new-p1-1594-'));
  const result = (kept) => ({ kind: 'claude-review', model: 'claude-sonnet-5-5', head: H1, gate: 'PASS', kept, dropped: [], stray: [], changedRead: 1, costUsd: 0.1, seconds: 10 });
  const finding = { severity: 'P1', title: 'Missing null check before reading user.email', where: 'src/a.mjs:10', text: 'x' };
  fs.writeFileSync(path.join(dir, 'sonnet.json'), JSON.stringify(result([finding])));
  fs.writeFileSync(path.join(dir, 'codex.json'), JSON.stringify({ ...result([{ ...finding, where: 'src/a.mjs:11' }]), model: 'gpt-5.5-codex' }));
  const none = path.join(dir, 'none.json');
  const car = buildCar({ pr: 915941, view: { headRefName: 'feat/x', headRefOid: H1, title: 'x', commits: [] }, a: { tests: none, sonnet: path.join(dir, 'sonnet.json'), codex: path.join(dir, 'codex.json'), gemini: none, deepseek: none, deepseek_agentic: none, gemini_toolless: none, kimi_agentic: none }, at: AT });
  const table = car.body.split('\n').filter((l) => /^\| ` ?F[0-9a-f]{7} ?` \|/.test(l));
  assert.equal(table.length, 1, 'one row for the one defect Sonnet and Codex both reported');
  assert.match(table[0], /\| P1 \| pending \| .* \| Sonnet, Codex \| 1 \/ 3 \| S1, C1 \|$/);
});
