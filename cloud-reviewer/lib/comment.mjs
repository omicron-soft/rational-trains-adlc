// Every model-written text is untrusted markdown, shown as code: GitHub renders no mention, image, link or HTML there.
// GitHub refuses a comment over 65,536 characters; the full result is always in the job's log.
const TEXT_BUDGET = 40000;
const MAX_DROPPED = 50;
const MAX_TITLE = 200;
const MAX_BODY = 65000;
// A fence is one longer than the longest run inside, so long runs are cut.
const MAX_RUN = 32;

const longestRun = (s, ch) => Math.max(0, ...(s.match(new RegExp(`${ch === '`' ? '`' : '~'}+`, 'g')) ?? []).map((r) => r.length));

export const inlineCode = (text, max = MAX_TITLE) => {
  let s = String(text ?? '').replace(/[\r\n]+/g, ' ');
  if (s.length > max) s = s.slice(0, max) + '…';
  const tick = '`'.repeat(longestRun(s, '`') + 1);
  // The spaces keep a leading or trailing backtick off the delimiter; CommonMark strips one from each side.
  return `${tick} ${s} ${tick}`;
};

export const codeBlock = (text, max) => {
  let s = String(text ?? '').replace(new RegExp(`~{${MAX_RUN + 1},}`, 'g'), '~'.repeat(MAX_RUN) + '…');
  if (s.length > max) s = s.slice(0, max) + '\n… (truncated; the full text is in the job log)';
  const fence = '~'.repeat(Math.max(3, longestRun(s, '~') + 1));
  return `${fence}text\n${s}\n${fence}`;
};

const severity = (s) => (/^P[0-3]$/.test(s) ? s : '?');

/** @param {object} r  review.mjs's result */
export function renderComment(r) {
  const kept = r.kept ?? [];
  const dropped = r.dropped ?? [];
  const blocks = kept.length + (r.sideNotes ? 1 : 0);
  const budget = Math.floor(TEXT_BUDGET / Math.max(1, blocks));
  const out = [
    `### Cloud review (Gemini): ${inlineCode(r.gate)}`,
    '',
    [
      `Files opened: ${Number(r.fileReads) || 0}`,
      r.diffFiles != null ? `changed files read: ${Number(r.changedRead) || 0} of ${Number(r.diffFiles) || 0}` : null,
      `findings kept: ${kept.length}`,
      `dropped by the quote gate: ${dropped.length}`,
      `${Number(r.seconds) || 0}s`,
      `~$${Number(r.costUsd) || 0} (Google for Startups credits)`,
    ]
      .filter(Boolean)
      .join(' · '),
  ];
  if (r.unreadChanged?.length) out.push('', `Changed files it did not open: ${r.unreadChanged.slice(0, 30).map((f) => inlineCode(f)).join(', ')}`);
  for (const k of kept) {
    out.push('', `#### [${severity(k.severity)}] ${inlineCode(k.title)}`, `${inlineCode(k.where)} · ${inlineCode(k.verdict)}`, '', codeBlock(k.text, budget));
  }
  if (dropped.length) {
    out.push('', `<details><summary>Dropped by the quote gate (${dropped.length})</summary>`, '');
    for (const d of dropped.slice(0, MAX_DROPPED)) out.push(`- [${severity(d.severity)}] ${inlineCode(d.title)} · ${inlineCode(d.verdict)}`);
    if (dropped.length > MAX_DROPPED) out.push(`- … ${dropped.length - MAX_DROPPED} more in the job log`);
    out.push('', '</details>');
  }
  if (r.stray?.length) {
    out.push('', `<details open><summary>Critical claims outside a finding (${r.stray.length}): the gate could not check them; judge them from the diff</summary>`, '');
    for (const claim of r.stray.slice(0, 10)) out.push(codeBlock(claim, 1000), '');
    out.push('</details>');
  }
  if (r.sideNotes) out.push('', '<details><summary>Disputed design, tests to add and known issues</summary>', '', codeBlock(r.sideNotes, budget), '', '</details>');
  out.push('', '_Kept findings are verified before any fix (#463)._');
  const body = out.join('\n');
  if (body.length <= MAX_BODY) return body;
  return [out[0], '', out[2], '', `The full review is too long for a comment (${kept.length} findings kept); it is in the job log.`].join('\n');
}
