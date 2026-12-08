import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkReport, locate, parseFindings } from '../lib/check-quotes.mjs';
import { parseStream } from '../lib/stream.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quotes-'));
const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const filler = (n) => Array.from({ length: n }, (_, i) => `// line ${i + 1}`).join('\n');

// streams.js: the real finding sits on line 41 here.
write(
  'apps/web/src/pages/dashboard/streams.js',
  `${filler(40)}\n  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });\n  return month ?? { payment: 0, interest: 0, principal: 0, unknown: true };\n${filler(100)}\n  const net12 = dividendIncome?.netBase ?? 0;\n\n  const paidIn = moneyIn(flows);\n`
);
write('apps/web/src/metrics/xirr.js', `${filler(70)}\n    // Out of room: an answer only if it is close to solving the sum.\n    if ((high - low) / 2 < TOLERANCE) return Math.abs(atMiddle) <= 1e-6 * size(middle) ? middle : null;\n`);
const allFiles = ['apps/web/src/pages/dashboard/streams.js', 'apps/web/src/metrics/xirr.js'];

const finding = ({ sev = 'P2', title = 'A defect', file, quote }) =>
  `### [${sev}] ${title}\n${file === undefined ? '' : `File: ${file}\n`}${quote === undefined ? '' : `Quote:\n\`\`\`js\n${quote}\n\`\`\`\n`}Scenario: x -> y.\nFix: z.\n`;

test('a real quote at the cited line is kept as is', () => {
  const r = checkReport(finding({ file: 'apps/web/src/pages/dashboard/streams.js:41', quote: "  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });" }), { root, fileReads: 3, allFiles });
  assert.equal(r.kept.length, 1);
  assert.equal(r.kept[0].verdict, 'kept');
  assert.equal(r.kept[0].where, 'apps/web/src/pages/dashboard/streams.js:41');
  assert.equal(r.gate, 'PASS');
});

test('an invented line is dropped (replay 2, #388: the YOC denominator)', () => {
  const r = checkReport(finding({ file: 'apps/web/src/pages/dashboard/streams.js:386', quote: "yieldOnCost: percent('returnOnCapital', { amount: net12, capital: totals.investedBase })," }), { root, fileReads: 3, allFiles });
  assert.equal(r.kept.length, 0);
  assert.match(r.dropped[0].verdict, /^dropped: quote not in file/);
});

test('a missing line number is repaired, not dropped (replay 2, #398)', () => {
  const quote = '    // Out of room: an answer only if it is close to solving the sum.\n    if ((high - low) / 2 < TOLERANCE) return Math.abs(atMiddle) <= 1e-6 * size(middle) ? middle : null;';
  const r = checkReport(finding({ file: 'apps/web/src/metrics/xirr.js', quote }), { root, fileReads: 3, allFiles });
  assert.equal(r.kept.length, 1);
  assert.equal(r.kept[0].where, 'apps/web/src/metrics/xirr.js:71');
  assert.match(r.kept[0].verdict, /line repaired \(none given\)/);
});

test('a wrong line number is repaired to where the quote is', () => {
  const r = checkReport(finding({ file: 'apps/web/src/metrics/xirr.js:5', quote: '    // Out of room: an answer only if it is close to solving the sum.' }), { root, fileReads: 3, allFiles });
  assert.equal(r.kept[0].where, 'apps/web/src/metrics/xirr.js:71');
  assert.match(r.kept[0].verdict, /line repaired from 5/);
});

test('a quote may span a blank line in the file', () => {
  const r = checkReport(finding({ file: 'apps/web/src/pages/dashboard/streams.js:143', quote: '  const net12 = dividendIncome?.netBase ?? 0;\n  const paidIn = moneyIn(flows);' }), { root, fileReads: 3, allFiles });
  assert.equal(r.kept.length, 1);
});

test('a wrong directory resolves by a unique file name, flagged', () => {
  const r = checkReport(finding({ file: 'src/metrics/xirr.js:71', quote: '    // Out of room: an answer only if it is close to solving the sum.' }), { root, fileReads: 3, allFiles });
  assert.equal(r.kept[0].where, 'apps/web/src/metrics/xirr.js:71');
  assert.match(r.kept[0].verdict, /path repaired/);
});

test('no quote, no file, or an unknown file is dropped', () => {
  const r = checkReport(
    finding({ file: 'apps/web/src/metrics/xirr.js:71' }) + finding({ quote: 'const nothing = here;' }) + finding({ file: 'apps/web/src/nowhere.js:1', quote: 'const nothing = here;' }),
    { root, fileReads: 3, allFiles }
  );
  assert.deepEqual(r.dropped.map((d) => d.verdict), ['dropped: no quote', 'dropped: no file named', 'dropped: file not found']);
});

test('a run that opened no file fails the gate, whatever it found', () => {
  const r = checkReport(finding({ file: 'apps/web/src/pages/dashboard/streams.js:41', quote: "  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });" }), { root, fileReads: 0, allFiles });
  assert.equal(r.gate, 'FAIL (reviewed without reading any file)');
});

test('a kept P1 fails the gate; a dropped one does not', () => {
  const real = finding({ sev: 'P1', file: 'apps/web/src/pages/dashboard/streams.js:41', quote: "  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });" });
  assert.equal(checkReport(real, { root, fileReads: 1, allFiles }).gate, 'FAIL (1 critical finding)');
  const invented = finding({ sev: 'P1', file: 'apps/web/src/pages/dashboard/streams.js:41', quote: 'const row = bucket.byTicker.get(ticker);' });
  assert.equal(checkReport(invented, { root, fileReads: 1, allFiles }).gate, 'PASS (no findings)');
});

test('bold labels and backticks the model sometimes adds still parse', () => {
  const [f] = parseFindings("### [P3] Styled\n**File:** `apps/web/src/metrics/xirr.js:71`\n**Quote:**\n```\n    // Out of room: an answer only if it is close to solving the sum.\n```\n");
  assert.equal(f.path, 'apps/web/src/metrics/xirr.js');
  assert.equal(f.line, 71);
  assert.equal(f.quote.length, 1);
});

test('locate finds every start, in order', () => {
  assert.deepEqual(locate(['a', 'b'], ['a', 'b', 'x', 'a', '', 'b']), [1, 4]);
  assert.deepEqual(locate(['a', 'c'], ['a', 'b', 'c']), []);
});


test('a quote cited at its own line stays there when the same line also occurs nearby', () => {
  const lines = filler(30).split('\n');
  lines[9] = '    return null;';
  lines[19] = '    return null;';
  write('apps/web/src/metrics/dup.js', lines.join('\n'));
  const r = checkReport(finding({ file: 'apps/web/src/metrics/dup.js:20', quote: '    return null;' }), { root, fileReads: 1, allFiles: [...allFiles, 'apps/web/src/metrics/dup.js'] });
  assert.equal(r.kept[0]?.where, 'apps/web/src/metrics/dup.js:20');
  assert.equal(r.kept[0].verdict, 'kept');
});

test('a finding that cites a directory is dropped, and the rest of the report survives', () => {
  const dirCite = finding({ file: 'apps/web/src/metrics:3', quote: 'export const x = 1;' });
  const real = finding({ sev: 'P1', file: 'apps/web/src/pages/dashboard/streams.js:41', quote: "  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });" });
  const r = checkReport(dirCite + real, { root, fileReads: 1, allFiles });
  assert.equal(r.dropped.length, 1);
  assert.match(r.dropped[0].verdict, /^dropped:/);
  assert.equal(r.kept[0]?.where, 'apps/web/src/pages/dashboard/streams.js:41');
  assert.equal(r.gate, 'FAIL (1 critical finding)');
});

test('a wrong directory is repaired by file name only when one file has that name', () => {
  write('apps/web/src/a/index.js', 'export const x = 1;\n');
  write('apps/web/src/b/index.js', 'export const x = 1;\n');
  const files = [...allFiles, 'apps/web/src/a/index.js', 'apps/web/src/b/index.js'];
  const unique = checkReport(finding({ file: 'lib/xirr.js:71', quote: '    // Out of room: an answer only if it is close to solving the sum.' }), { root, fileReads: 1, allFiles: files });
  assert.equal(unique.kept[0]?.where, 'apps/web/src/metrics/xirr.js:71');
  assert.match(unique.kept[0].verdict, /path repaired from lib\/xirr\.js/);
  const ambiguous = checkReport(finding({ file: 'src/c/index.js:1', quote: 'export const x = 1;' }), { root, fileReads: 1, allFiles: files });
  assert.equal(ambiguous.kept.length, 0);
  assert.match(ambiguous.dropped[0].verdict, /^dropped: file not found/);
});

test('only the File: line cites, a title mentioning a file does not, and a range cites its first line', () => {
  const block = "### [P2] Crash when it loads File streams.js\nFile: apps/web/src/metrics/xirr.js:71-72\nQuote:\n```\n    // Out of room: an answer only if it is close to solving the sum.\n```\n";
  const [f] = parseFindings(block);
  assert.equal(f.path, 'apps/web/src/metrics/xirr.js');
  assert.equal(f.line, 71);
  assert.equal(checkReport(block, { root, fileReads: 1, allFiles }).kept[0]?.verdict, 'kept');
});

test('a kept P0 fails the gate too, and two critical findings read in the plural', () => {
  const q = "  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });";
  const r = checkReport(finding({ sev: 'P0', title: 'Payment of 0 for an unknown term', file: 'apps/web/src/pages/dashboard/streams.js:41', quote: q }) + finding({ sev: 'P1', title: 'Unknown flag never set', file: 'apps/web/src/pages/dashboard/streams.js:41', quote: q }), { root, fileReads: 1, allFiles });
  assert.equal(r.gate, 'FAIL (2 critical findings)');
});

test('a path that climbs out of the repo is dropped, not read', () => {
  const r = checkReport(finding({ file: '../../../../etc/hosts:1', quote: 'localhost' }), { root, fileReads: 1, allFiles });
  assert.equal(r.kept.length, 0);
  assert.match(r.dropped[0].verdict, /^dropped: file not found/);
});

test('a severity heading the parser cannot read fails the gate; NO FINDINGS still passes', () => {
  const unparsed = "##### [P1] Crash on a missing rate\nFile: apps/web/src/pages/dashboard/streams.js:41\nQuote:\n```\n  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });\n```\n";
  assert.match(checkReport(unparsed, { root, fileReads: 3, allFiles }).gate, /^FAIL \(1 critical tag outside a finding in the required format\)/);
  assert.equal(checkReport('NO FINDINGS', { root, fileReads: 3, allFiles }).gate, 'PASS (no findings)');
});

test('a repeated finding is kept once, and a side section ends the last finding', () => {
  const q = "  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });";
  const one = finding({ file: 'apps/web/src/pages/dashboard/streams.js:41', quote: q });
  const r = checkReport(one + one + '\n## Disputed design\n- the window is too wide\n', { root, fileReads: 1, allFiles });
  assert.equal(r.kept.length, 1);
  assert.doesNotMatch(r.kept[0].text, /Disputed design/);
});

const MONTH = "  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });";

test('format slips on a critical finding are read, not dropped', () => {
  write('functions/rx/[[path]].js', 'export async function onRequest(context) { return fetch(context.request); }\n');
  const files = [...allFiles, 'functions/rx/[[path]].js'];
  const slips = [
    `#### [P1] Four hashes\nFile: apps/web/src/pages/dashboard/streams.js:41\nQuote:\n\`\`\`\n${MONTH}\n\`\`\`\n`,
    `**[P1]** Bold heading\nFile: apps/web/src/pages/dashboard/streams.js:41:5\nQuote:\n~~~js\n${MONTH}\n~~~\n`,
    `### [P1] Quote copied from the diff\nFile: apps/web/src/pages/dashboard/streams.js:41\nQuote:\n\`\`\`diff\n+${MONTH}\n\`\`\`\n`,
    "### [P1] Bracketed path\nFile: functions/rx/[[path]].js:1\nQuote:\n```\nexport async function onRequest(context) { return fetch(context.request); }\n```\n",
  ];
  for (const slip of slips) {
    const r = checkReport(slip, { root, fileReads: 1, allFiles: files });
    assert.equal(r.kept.length, 1, slip.split('\n')[0]);
    assert.match(r.gate, /^FAIL \(1 critical finding\)/, slip.split('\n')[0]);
  }
});

test('a P1 with no File: or no Quote: fails the gate instead of vanishing', () => {
  const r = checkReport('### [P1] Something is very wrong\nScenario: x\n', { root, fileReads: 1, allFiles });
  assert.match(r.gate, /^FAIL \(1 critical finding without a checkable File: and Quote:\)/);
});

test('a quote too generic to identify anything is dropped (a P2 quietly, a P1 by failing)', () => {
  const p2 = checkReport(finding({ sev: 'P2', file: 'apps/web/src/pages/dashboard/streams.js:42', quote: '}' }), { root, fileReads: 1, allFiles });
  assert.equal(p2.kept.length, 0);
  assert.match(p2.dropped[0].verdict, /too generic/);
  assert.equal(p2.gate, 'PASS (no findings)');
  const p1 = checkReport(finding({ sev: 'P1', file: 'apps/web/src/pages/dashboard/streams.js:42', quote: '}' }), { root, fileReads: 1, allFiles });
  assert.equal(p1.kept.length, 0);
  assert.match(p1.gate, /^FAIL \(1 critical finding without a checkable/);
});

test('only tracked regular files can be cited: not a symlink, an untracked file or .git', () => {
  fs.symlinkSync('/etc/hostname', path.join(root, 'apps/web/src/link.js'));
  write('apps/web/src/untracked.js', 'const untracked = "not in git";\n');
  write('.git/HEAD', 'ref: refs/heads/main\n');
  const files = [...allFiles, 'apps/web/src/link.js'];
  for (const [file, quote] of [['apps/web/src/link.js:1', 'localhost.localdomain'], ['apps/web/src/untracked.js:1', 'const untracked = "not in git";'], ['.git/HEAD:1', 'ref: refs/heads/main']]) {
    const r = checkReport(finding({ file, quote }), { root, fileReads: 1, allFiles: files });
    assert.equal(r.kept.length, 0, file);
  }
});


test('a quote that contains a "## " line stays one finding', () => {
  write('scripts/deploy.sh', '#!/bin/sh\n## Build the image\ndocker build -t reviewer .\n');
  const answer = "### [P2] The build ignores the platform\nFile: scripts/deploy.sh:2\nQuote:\n```\n## Build the image\ndocker build -t reviewer .\n```\n";
  const r = checkReport(answer, { root, fileReads: 1, allFiles: [...allFiles, 'scripts/deploy.sh'] });
  assert.equal(r.kept.length, 1);
});

test('numbered or lower-case critical headings are read; a stray [P1] fails, one in Needs a test does not', () => {
  const numbered = `### 1. [p1] Lower case and numbered\nFile: apps/web/src/pages/dashboard/streams.js:41\nQuote:\n\`\`\`\n${MONTH}\n\`\`\`\n`;
  assert.match(checkReport(numbered, { root, fileReads: 1, allFiles }).gate, /^FAIL \(1 critical finding\)/);
  assert.match(checkReport('Overall fine.\n[P1] the rate can be zero\n', { root, fileReads: 1, allFiles }).gate, /^FAIL \(1 critical/);
  assert.match(checkReport('Overall fine, but see the rate ([P1]) below.\n', { root, fileReads: 1, allFiles }).gate, /^FAIL \(1 critical tag outside/);
  assert.equal(checkReport('NO FINDINGS\n\n## Needs a test\n- could this be a [P1] if rates are missing?\n', { root, fileReads: 1, allFiles }).gate, 'PASS (no findings)');
});

test('an absolute path into the checkout is resolved, not dropped', () => {
  const r = checkReport(finding({ sev: 'P1', file: `${root}/apps/web/src/pages/dashboard/streams.js:41`, quote: MONTH }), { root, fileReads: 1, allFiles });
  assert.equal(r.kept[0]?.where, 'apps/web/src/pages/dashboard/streams.js:41');
});

test('a P1 with a too-generic quote fails the gate rather than vanishing', () => {
  const r = checkReport(finding({ sev: 'P1', file: 'apps/web/src/pages/dashboard/streams.js:41', quote: 'return 0;' }), { root, fileReads: 1, allFiles });
  assert.match(r.gate, /^FAIL \(1 critical finding without a checkable File: and Quote:\)/);
});

const ev = (...events) => events.map((e) => JSON.stringify(e)).join('\n');
test('the event stream yields the files really read, the answer and the tools used', () => {
  const s = parseStream(ev(
    { type: 'tool_use', tool_id: 'a', tool_name: 'read_file', parameters: { file_path: `${root}/apps/web/src/metrics/xirr.js` } },
    { type: 'tool_result', tool_id: 'a', status: 'success' },
    { type: 'tool_use', tool_id: 'b', tool_name: 'read_file', parameters: { file_path: 'missing.js' } },
    { type: 'tool_result', tool_id: 'b', status: 'error' },
    { type: 'tool_use', tool_id: 'c', tool_name: 'read_many_files', parameters: { include: ['**/*.nothing'] } },
    { type: 'tool_result', tool_id: 'c', status: 'success' },
    { type: 'tool_use', tool_id: 'd', tool_name: 'run_shell_command', parameters: { command: 'id' } },
    { type: 'tool_use', tool_id: 'e', tool_name: 'write_file', parameters: { file_path: 'x' } },
    { type: 'tool_result', tool_id: 'e', status: 'error', error: { type: 'tool_not_registered', message: 'Tool "write_file" not found.' } },
    { type: 'message', role: 'assistant', content: 'NO ', delta: true },
    { type: 'message', role: 'assistant', content: 'FINDINGS', delta: true },
    { type: 'result', status: 'success', stats: { total_tokens: 1000, input_tokens: 900, input: 700, cached: 200 } },
  ), root);
  assert.deepEqual([...s.reads], ['apps/web/src/metrics/xirr.js']);
  assert.equal(s.answer, 'NO FINDINGS');
  assert.deepEqual(s.forbiddenTools, ['read_many_files', 'run_shell_command', 'write_file']);
  assert.deepEqual(s.toolCalls, {
    read_file: { success: 1, 'error:unknown': 1 },
    read_many_files: { success: 1 },
    run_shell_command: { none: 1 },
    write_file: { 'error:tool_not_registered': 1 },
  });
  assert.deepEqual(s.tokens, { input: 700, cached: 200, output: 100, total: 1000 });
  assert.equal(s.completed, true);
  assert.match(checkReport(s.answer, { root, fileReads: s.reads.size, allFiles, forbiddenTools: s.forbiddenTools }).gate, /^FAIL \(used a tool outside the read allowlist: read_many_files, run_shell_command, write_file\)/);
});

test('an answer with no findings must say NO FINDINGS (or carry only side sections)', () => {
  assert.match(checkReport('Unable to review this diff.', { root, fileReads: 1, allFiles }).gate, /^FAIL \(no findings and no "NO FINDINGS"/);
  assert.equal(checkReport('## Needs a test\n- what if the rate is missing?\n', { root, fileReads: 1, allFiles }).gate, 'PASS (no findings)');
});

test('a Known issues section is a side section', () => {
  assert.equal(checkReport('## Known issues\n- the caption wraps at 360px\n', { root, fileReads: 1, allFiles }).gate, 'PASS (no findings)');
  assert.equal(checkReport('NO FINDINGS\n\n## Known issues\n- not a [P1]: the label reads 0 on an empty account\n', { root, fileReads: 1, allFiles }).gate, 'PASS (no findings)');
});

test('a malformed critical heading inside another finding still fails the gate', () => {
  const answer = finding({ sev: 'P2', file: 'apps/web/src/pages/dashboard/streams.js:41', quote: MONTH }) + '##### [P1] Critical crash on a missing rate\n';
  assert.match(checkReport(answer, { root, fileReads: 1, allFiles }).gate, /^FAIL \(1 critical tag outside/);
});

test('a finding repeated at a higher severity keeps the higher one', () => {
  const t = 'The unknown term is a payment of 0';
  const r = checkReport(finding({ sev: 'P2', title: t, file: 'apps/web/src/pages/dashboard/streams.js:41', quote: MONTH }) + finding({ sev: 'P1', title: t, file: 'apps/web/src/pages/dashboard/streams.js:41', quote: MONTH }), { root, fileReads: 1, allFiles });
  assert.equal(r.kept.length, 1);
  assert.equal(r.kept[0].severity, 'P1');
  assert.match(r.gate, /^FAIL \(1 critical finding\)/);
});

test('a critical finding citing a deleted file fails as uncheckable', () => {
  const r = checkReport(finding({ sev: 'P1', file: 'apps/web/src/auth/guard.js:3', quote: 'if (!session) throw new Error("signed out");' }), { root, fileReads: 1, allFiles, baseFiles: [...allFiles, 'apps/web/src/auth/guard.js'] });
  assert.match(r.dropped[0].verdict, /deleted/);
  assert.match(r.gate, /^FAIL \(1 critical finding without a checkable/);
});

test('a deleted-file critical is caught when cited by absolute path, or by a name a surviving file shares', () => {
  const baseFiles = [...allFiles, 'apps/web/src/auth/guard.js', 'apps/web/src/old/xirr.js'];
  const absolute = checkReport(finding({ sev: 'P1', file: `${root}/apps/web/src/auth/guard.js:3`, quote: 'if (!session) throw new Error("signed out");' }), { root, fileReads: 1, allFiles, baseFiles });
  assert.match(absolute.dropped[0].verdict, /deleted/);
  assert.match(absolute.gate, /^FAIL \(1 critical finding without a checkable/);
  // Path repair would move this onto metrics/xirr.js, the one surviving xirr.js.
  const namesake = checkReport(finding({ sev: 'P1', file: 'apps/web/src/old/xirr.js:3', quote: 'return solveOldWay(flows, guess);' }), { root, fileReads: 1, allFiles, baseFiles });
  assert.match(namesake.dropped[0].verdict, /deleted/);
  assert.match(namesake.gate, /^FAIL \(1 critical finding without a checkable/);
  const tail = checkReport(finding({ sev: 'P1', file: 'old/xirr.js:3', quote: 'return solveOldWay(flows, guess);' }), { root, fileReads: 1, allFiles, baseFiles });
  assert.match(tail.dropped[0].verdict, /deleted/);
  assert.match(tail.gate, /^FAIL \(1 critical finding without a checkable/);
  const quote = '    if ((high - low) / 2 < TOLERANCE) return Math.abs(atMiddle) <= 1e-6 * size(middle) ? middle : null;';
  const survivor = checkReport(finding({ sev: 'P2', file: 'apps/web/src/metrics/xirr.js:72', quote }), { root, fileReads: 1, allFiles, baseFiles });
  assert.equal(survivor.kept.length, 1);
  const shared = checkReport(finding({ sev: 'P2', file: 'xirr.js:72', quote }), { root, fileReads: 1, allFiles, baseFiles });
  assert.equal(shared.kept.length, 1);
  assert.equal(shared.kept[0].where, 'apps/web/src/metrics/xirr.js:72');
});

test('NO FINDINGS counts only on a line of its own', () => {
  assert.match(checkReport('Unable to review; I cannot say NO FINDINGS here.', { root, fileReads: 1, allFiles }).gate, /^FAIL \(no findings and no "NO FINDINGS"/);
  for (const ok of ['NO FINDINGS', 'NO FINDINGS.', '**NO FINDINGS**', 'I read the change.\n\nNO FINDINGS.\n']) {
    assert.equal(checkReport(ok, { root, fileReads: 1, allFiles }).gate, 'PASS (no findings)', ok);
  }
});

test('assistant turns split by a tool call do not fuse', () => {
  const s = parseStream(ev(
    { type: 'message', role: 'assistant', content: 'Reading ', delta: true },
    { type: 'message', role: 'assistant', content: 'xirr.js', delta: true },
    { type: 'tool_use', tool_id: 'a', tool_name: 'read_file', parameters: { file_path: 'apps/web/src/metrics/xirr.js' } },
    { type: 'tool_result', tool_id: 'a', status: 'success' },
    { type: 'message', role: 'assistant', content: 'NO FINDINGS', delta: true },
    { type: 'result', status: 'success', stats: {} },
  ), root);
  assert.equal(s.answer, 'Reading xirr.js\n\nNO FINDINGS');
  assert.equal(checkReport(s.answer, { root, fileReads: s.reads.size, allFiles }).gate, 'PASS (no findings)');
});

test('a read through the real path counts for a checkout named by a symlink', () => {
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quotes-link-')), 'repo');
  fs.symlinkSync(root, link);
  const s = parseStream(ev(
    { type: 'tool_use', tool_id: 'a', tool_name: 'read_file', parameters: { file_path: `${fs.realpathSync(root)}/apps/web/src/metrics/xirr.js` } },
    { type: 'tool_result', tool_id: 'a', status: 'success' },
  ), link);
  assert.deepEqual([...s.reads], ['apps/web/src/metrics/xirr.js']);
});

test('a critical finding on an unreadable file fails as uncheckable', { skip: process.getuid?.() === 0 && 'root reads any file' }, () => {
  write('apps/web/src/locked.js', 'export const guard = (session) => session.ok;\n');
  fs.chmodSync(path.join(root, 'apps/web/src/locked.js'), 0o000);
  try {
    const r = checkReport(finding({ sev: 'P1', file: 'apps/web/src/locked.js:1', quote: 'export const guard = (session) => session.ok;' }), { root, fileReads: 1, allFiles: [...allFiles, 'apps/web/src/locked.js'] });
    assert.match(r.dropped[0].verdict, /unreadable \(EACCES\)/);
    assert.match(r.gate, /^FAIL \(1 critical finding without a checkable/);
  } finally {
    fs.chmodSync(path.join(root, 'apps/web/src/locked.js'), 0o644);
  }
});

test('a repeat under the same title merges; a reworded or sibling claim never does', () => {
  const line41 = "  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });";
  const line42 = '  return month ?? { payment: 0, interest: 0, principal: 0, unknown: true };';
  const file = 'apps/web/src/pages/dashboard/streams.js';
  const run = (...fs) => checkReport(fs.map((f) => finding({ ...f, file: `${file}:${f.line}`, quote: f.line === 41 ? line41 : line42 })).join(''), { root, fileReads: 1, allFiles });

  const apart = run({ sev: 'P2', title: 'Unknown term reads as zero', line: 41 }, { sev: 'P1', title: 'Unknown term reads as zero', line: 42 });
  assert.equal(apart.kept.length, 1);
  assert.equal(apart.kept[0].severity, 'P1');
  assert.equal(apart.kept[0].where, `${file}:42`);
  assert.equal(run({ title: 'Term reads as zero', line: 41 }, { sev: 'P1', title: 'Term reads as zero', line: 42 }, { title: 'Term reads as zero', line: 41 }).kept.length, 1);

  for (const [titles, criticals] of [
    [['Round balance for deposits incorrectly', 'Round balance for withdrawals incorrectly'], 2],
    [['Round balance for deposits incorrectly', 'Round balance incorrectly', 'Round balance for withdrawals incorrectly'], 3],
    [['Deposit timing wrong', 'Timing wrong', 'Timing wrong'], 2],
    [['Money in converted at the wrong day', 'Money in is temporarily converted at the wrong day'], 2],
  ]) {
    const r = run(...titles.map((title, i) => ({ sev: 'P1', title, line: i === 2 ? 42 : 41 })));
    assert.equal(r.kept.length, criticals, titles.join(' | '));
    assert.equal(r.gate, `FAIL (${criticals} critical findings)`, titles.join(' | '));
  }
});

test('a stray critical claim travels with the verdict, with its text', () => {
  const r = checkReport('NO FINDINGS\n\nAlso **[P1]** the auth guard was removed from login.js\nso anyone can sign in.\n', { root, fileReads: 1, allFiles });
  assert.match(r.gate, /^FAIL \(1 critical tag outside a finding/);
  assert.equal(r.stray.length, 1);
  assert.match(r.stray[0], /auth guard was removed[\s\S]*anyone can sign in/);
  const long = checkReport(`NO FINDINGS\n\n${'x'.repeat(900)} **[P1]** the session check is gone\n`, { root, fileReads: 1, allFiles });
  assert.match(long.stray[0], /\[P1\]\*\* the session check is gone/);
});

test('a quote of removed lines is checked against the base version', () => {
  write('apps/web/src/auth/login.js', 'export function login(user) {\n  return session(user);\n}\n');
  const files = [...allFiles, 'apps/web/src/auth/login.js'];
  const report = finding({ sev: 'P1', title: 'The verified check was removed', file: 'apps/web/src/auth/login.js:2', quote: '-  if (!user.verified) throw new Error("unverified");' });
  const base = 'export function login(user) {\n  if (!user.verified) throw new Error("unverified");\n  return session(user);\n}\n';
  const kept = checkReport(report, { root, fileReads: 1, allFiles: files, baseFiles: files, readBase: () => base });
  assert.equal(kept.kept.length, 1);
  assert.match(kept.kept[0].verdict, /code this change removed \(base version, line 2\)/);
  assert.match(kept.gate, /^FAIL \(1 critical finding\)/);
  assert.match(checkReport(report, { root, fileReads: 1, allFiles: files, baseFiles: files }).gate, /^FAIL \(1 critical finding without a checkable/);
  assert.equal(checkReport(report, { root, fileReads: 1, allFiles: files, baseFiles: files, readBase: () => 'nothing like it' }).kept.length, 0);
});

test('a quote mixing diff context and changed lines is matched by its after-version', () => {
  const quote = "  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });\n+  return month ?? { payment: 0, interest: 0, principal: 0, unknown: true };\n-  return month;";
  const r = checkReport(finding({ file: 'apps/web/src/pages/dashboard/streams.js:41', quote }), { root, fileReads: 1, allFiles });
  assert.equal(r.kept.length, 1);
  assert.equal(r.kept[0].where, 'apps/web/src/pages/dashboard/streams.js:41');
});

test("a deleted file's quote is checked against its base version", () => {
  const baseFiles = [...allFiles, 'apps/web/src/auth/guard.js'];
  const r = checkReport(finding({ sev: 'P1', file: 'apps/web/src/auth/guard.js:2', quote: 'if (!session) throw new Error("signed out");' }), { root, fileReads: 1, allFiles, baseFiles, readBase: (f) => (f === 'apps/web/src/auth/guard.js' ? 'export const guard = (session) => {\n  if (!session) throw new Error("signed out");\n};\n' : null) });
  assert.equal(r.kept.length, 1);
  assert.match(r.kept[0].verdict, /from the file this change deleted/);
});

test('a bold line mentioning [P1] is prose; one starting with it is a stray tag', () => {
  const base = finding({ file: 'apps/web/src/pages/dashboard/streams.js:41', quote: "  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });" });
  assert.equal(checkReport(base + '**Note:** this is not a [P1] concern.\n', { root, fileReads: 1, allFiles }).gate, 'PASS');
  for (const line of ['**[P1]** the session check is gone', '##### [P1] the session check is gone', '- **[P1]** the session check is gone', '2. [P0] the session check is gone']) {
    assert.match(checkReport(base + line + '\n', { root, fileReads: 1, allFiles }).gate, /^FAIL \(1 critical (finding without a checkable|tag outside a finding)/, line);
  }
});

test('a longer fence holds a shorter one', () => {
  const report = "### [P2] The doc example is wrong\nFile: apps/web/src/metrics/xirr.js:72\nQuote:\n````js\n    // Out of room: an answer only if it is close to solving the sum.\n````\nAlso:\n````\n```\n### [P1] not a heading, inside a fence\n```\n````\nScenario: x.\nFix: y.\n";
  const r = checkReport(report, { root, fileReads: 1, allFiles });
  assert.equal(r.kept.length, 1);
  assert.equal(r.gate, 'PASS');
});

test('removed code in a file the base never had is uncheckable, not invented', () => {
  write('apps/web/src/auth/session.js', 'export function login(user) {\n  return session(user);\n}\n');
  const files = [...allFiles, 'apps/web/src/auth/session.js'];
  const report = finding({ sev: 'P1', title: 'The verified check was removed', file: 'apps/web/src/auth/session.js:2', quote: '-  if (!user.verified) throw new Error("unverified");' });
  const r = checkReport(report, { root, fileReads: 1, allFiles: files, baseFiles: allFiles, readBase: () => null });
  assert.equal(r.kept.length, 0);
  assert.match(r.dropped[0].verdict, /the base has no version of this file/);
  assert.match(r.gate, /^FAIL \(1 critical finding without a checkable/);
});

test('a quote is not closed by a fence line with an info string', () => {
  const report = "### [P2] Invented after an inner fence\nFile: apps/web/src/pages/dashboard/streams.js:41\nQuote:\n````\n  const month = compute('loanInstalment', { balance: balanceBase, annualRatePct, years: yearsLeft ?? 0 });\n````js\n  this line is not in the file at all, invented\n````\nScenario: x.\nFix: y.\n";
  const r = checkReport(report, { root, fileReads: 1, allFiles });
  assert.equal(r.kept.length, 0);
  assert.match(r.dropped[0].verdict, /quote not in file/);
});

test('a context line that starts with "-" in the code is not a removal', () => {
  write('rational-trains/ci/steps.yaml', 'steps:\n  - run: install\n  - run: test --shard 2\n  - run: report\n');
  const files = [...allFiles, 'rational-trains/ci/steps.yaml'];
  const report = '### [P2] The shard flag is wrong\nFile: rational-trains/ci/steps.yaml:3\nQuote:\n```diff\n   - run: install\n-  - run: test\n+  - run: test --shard 2\n   - run: report\n```\nScenario: x.\nFix: y.\n';
  const r = checkReport(report, { root, fileReads: 1, allFiles: files });
  assert.equal(r.kept.length, 1);
  assert.equal(r.kept[0].where, 'rational-trains/ci/steps.yaml:2');
});

test("a renamed file's removed code is checked under its old name", () => {
  write('apps/web/src/auth/session.js', 'export function login(user) {\n  return session(user);\n}\n');
  const files = [...allFiles, 'apps/web/src/auth/session.js'];
  const report = finding({ sev: 'P1', title: 'The verified check was removed', file: 'apps/web/src/auth/session.js:2', quote: '-  if (!user.verified) throw new Error("unverified");' });
  const base = { 'apps/web/src/auth/login.js': 'export function login(user) {\n  if (!user.verified) throw new Error("unverified");\n  return session(user);\n}\n' };
  const r = checkReport(report, { root, fileReads: 1, allFiles: files, baseFiles: [...allFiles, 'apps/web/src/auth/login.js'], readBase: (f) => base[f] ?? null, renames: { 'apps/web/src/auth/session.js': 'apps/web/src/auth/login.js' } });
  assert.equal(r.kept.length, 1);
  assert.equal(r.kept[0].where, 'apps/web/src/auth/login.js:2');
});

test("a deleted file's critical quote missing from its base fails the run", () => {
  const baseFiles = [...allFiles, 'apps/web/src/auth/guard.js'];
  const r = checkReport(finding({ sev: 'P1', file: 'apps/web/src/auth/guard.js:2', quote: 'if (!session) throw new Error("signed out");' }), { root, fileReads: 1, allFiles, baseFiles, readBase: () => 'export const guard = () => true;\n' });
  assert.equal(r.kept.length, 0);
  assert.match(r.gate, /^FAIL \(1 critical finding without a checkable/);
});

test('removed lines must be in the base before the context anchors the quote', () => {
  write('apps/web/src/auth/user.js', 'export function current(user) {\n  return user;\n}\n');
  const files = [...allFiles, 'apps/web/src/auth/user.js'];
  const report = '### [P2] The session guard was dropped\nFile: apps/web/src/auth/user.js:2\nQuote:\n```diff\n-  if (!session) throw new Error("signed out");\n   return user;\n```\nScenario: x.\nFix: y.\n';
  const invented = checkReport(report, { root, fileReads: 1, allFiles: files, baseFiles: files, readBase: () => 'export function current(user) {\n  return user;\n}\n' });
  assert.equal(invented.kept.length, 0);
  const real = checkReport(report, { root, fileReads: 1, allFiles: files, baseFiles: files, readBase: () => 'export function current(user) {\n  if (!session) throw new Error("signed out");\n  return user;\n}\n' });
  assert.equal(real.kept.length, 1);
  assert.equal(real.kept[0].where, 'apps/web/src/auth/user.js:2');
});

test('#971: "I found no [P1] or [P2] defect" is prose, not a stray tag', () => {
  const round1 = 'NO FINDINGS\n\nI opened every source file the diff touches (`Login.js`, `styles.js`, `TermsGate`) and the code they depend on. I found no [P1] or [P2] defect. The three things you asked to be checked:\n\n- **Terms gate.** fine.\n\n## Disputed design\n- consent is taken at the tap.\n';
  const round2 = 'NO FINDINGS\n\nI read the RLS migration and the display-currency store. I found no defect that meets the [P1]/[P2] bar. I couldn\'t run anything, so the "Needs a test" items are open.\n\n## Disputed design\n\n- **Sign-up consent is taken at the tap, not at the send.**\n';
  for (const answer of [round1, round2]) {
    const r = checkReport(answer, { root, fileReads: 3, allFiles });
    assert.equal(r.gate, 'PASS (no findings)', answer.split('\n')[2]);
    assert.deepEqual(r.stray, []);
  }
  for (const line of ['Nothing here is a [P1].', 'No [P0] or [P1] issue found.', 'No [P2] or [P1] here.', 'There is no [P1] here.', "I didn't find a [P1] in the diff.", 'None of the changes rises to [P1].', 'Nothing in the diff qualifies as a [P0] or [P1].']) {
    assert.equal(checkReport(`NO FINDINGS\n\n${line}\n`, { root, fileReads: 1, allFiles }).gate, 'PASS (no findings)', line);
  }
  for (const line of ['I found no tests, but money.js:12 is a [P1].', 'There is no doubt that this is a [P1].', 'No [P2] here; the rate in streams.js is a [P1].', 'No issue in a.js. The total in b.js is [P1].', 'Not much to say - [P1] the guard is gone.', '- [P1] nothing guards the session',
    'No test covers the import dedupe and the double count is a [P1].', 'Nothing validates the rate and the total is a [P1].', 'there are no problems here and money.js is a [P1]', 'I found no fewer than three [P1] defects.', 'Without a test I would not call it anything but [P1].',
    'No doubt the total is a [P1].', 'No question the rounding is a [P1].', 'No doubt the change is a [P1].', 'No way the fee is a [P1].', "money.js doesn't validate [P1]", "the check isn't safe [P1]"]) {
    assert.match(checkReport(`NO FINDINGS\n\n${line}\n`, { root, fileReads: 1, allFiles }).gate, /^FAIL \(1 critical tag outside a finding/, line);
  }
  assert.match(checkReport('NO FINDINGS\n\n[P1] nothing guards the session\n', { root, fileReads: 1, allFiles }).gate, /^FAIL \(1 critical finding without a checkable/);
});
