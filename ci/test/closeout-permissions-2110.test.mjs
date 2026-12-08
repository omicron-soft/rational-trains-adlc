// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';

const COPIES = ['.github/ISSUE_TEMPLATE/train-close-out.md', 'train/setup/templates/train-close-out.md'];
const textOf = (/** @type {string} */ rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
const flat = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim();

/** A step's box: from its `- [ ] **<id>.` line to the next top-level box, or the file's end. @param {string} text @param {string} id */
function stepOf(text, id) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`- [ ] **${id}.`));
  assert.ok(start >= 0, `step ${id} is in the template`);
  const next = lines.findIndex((l, i) => i > start && /^- \[ \] \*\*/.test(l));
  return lines.slice(start, next < 0 ? lines.length : next).join('\n');
}

/** Its backticked spans in order, fenced blocks left out, each flattened. @param {string} step */
const spansOf = (step) => [...step.replace(/```[\s\S]*?```/g, '').matchAll(/`([^`]+)`/g)].map((m) => ({ text: flat(m[1]), at: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));

/** A span that is a command a session would run, not a name, a value or a pattern. @param {string} s */
const isCommand = (s) => /^(?:node|bash|sh|npx|npm|git|cd|timeout|env)\s/.test(s) || /^(?:\.\.\/|~\/)?\S*\.sh(?:\s|$)/.test(s) || s.startsWith('../');

const READ_ONLY = [
  /^node rational-trains\/quality\/journal-install\.mjs --tables --diff$/,
  /^node rational-trains\/quality\/journal-install\.mjs --views --diff$/,
  /^node rational-trains\/quality\/check-views\.mjs$/,
  /^node rational-trains\/train\/worktree-reaper\.mjs$/,
  /^node rational-trains\/quality\/effort-check\.mjs$/,
  /^rational-trains\/train\/dispatch\.sh --kick <train issue>$/,
  /^node rational-trains\/train\/close-out-close\.mjs(?: [^&;|]*)?$/,
  /^node rational-trains\/train\/todo-list\.mjs(?: [^&;|]*)?$/,
  // The Looker Studio sentence stays (the issue's What, 1): the owner's one-time step, which opens a link.
  /^node rational-trains\/quality\/dashboard-link\.mjs$/,
];

// protects: [2110-c6ff35] auto mode refusing the close-out's setup.sh, the reaper's --apply and a chained command
test('[2110-c6ff35] steps 0c and 8 of both copies run only commands on the read-only list, none chained, none from ../rt-dispatcher', () => {
  for (const rel of COPIES) {
    const text = textOf(rel);
    for (const id of ['0c', '8']) {
      const step = stepOf(text, id);
      const spans = spansOf(step);
      const commands = spans.filter((s) => isCommand(s.text));
      assert.ok(commands.length > 0, `${rel} step ${id} names its commands`);
      for (const c of commands) {
        assert.ok(READ_ONLY.some((r) => r.test(c.text)), `${rel} step ${id}: \`${c.text}\` is not on the read-only list`);
        assert.doesNotMatch(c.text, /&&|\|\||;/, `${rel} step ${id}: \`${c.text}\` chains two commands`);
        assert.doesNotMatch(c.text, /^cd\s/, `${rel} step ${id}: \`${c.text}\` starts with a cd`);
      }
      const body = step.replace(/```[\s\S]*?```/g, '');
      for (let i = 1; i < spans.length; i++) {
        const gap = body.slice(spans[i - 1].end, spans[i].at);
        if (isCommand(spans[i - 1].text) && isCommand(spans[i].text)) assert.doesNotMatch(gap, /^\s*(?:&&|;|\|\|)\s*$/, `${rel} step ${id}: \`${spans[i - 1].text}\`${gap}\`${spans[i].text}\` is a chain`);
      }
      assert.doesNotMatch(step, /setup\.sh/, `${rel} step ${id} names setup.sh`);
      assert.doesNotMatch(step, /--apply/, `${rel} step ${id} names --apply`);
      assert.doesNotMatch(step, /\.\.\/(?:rt|ratio)-dispatcher/, `${rel} step ${id} names a ../rt-dispatcher or ../ratio-dispatcher path`);
    }
  }
});

// protects: [2110-c6ff35] the two copies drifting apart, so a train's issue reads one close-out and the setup copies another
test('[2110-c6ff35] the two close-out templates are identical', () => {
  assert.equal(textOf(COPIES[0]), textOf(COPIES[1]));
});

// protects: [2110-43d264] step 0c asking the session to write the shared journal's tables and views
test('[2110-43d264] step 0c reads the plan with --diff, then checks the views, and leaves a non-empty plan to the activation after the release', () => {
  for (const rel of COPIES) {
    const step = stepOf(textOf(rel), '0c');
    const said = flat(step);
    assert.doesNotMatch(step, /setup\.sh/, `${rel}: 0c names setup.sh`);
    const order = ['node rational-trains/quality/journal-install.mjs --tables --diff', 'node rational-trains/quality/journal-install.mjs --views --diff', 'node rational-trains/quality/check-views.mjs'].map((c) => spansOf(step).findIndex((s) => s.text === c));
    assert.ok(order.every((i) => i >= 0), `${rel}: 0c runs the two --diff plans and check-views.mjs, each as its own command (${order})`);
    assert.deepEqual([...order].sort((a, b) => a - b), order, `${rel}: 0c runs the tables' plan, then the views', then the check`);
    assert.match(said, /the activation after the release applies/i, `${rel}: 0c says the activation after the release applies a non-empty plan`);
  }
});

// protects: [2110-213cc8] step 8's --apply and its ../rt-dispatcher/ path, which a named deployment does not have
test('[2110-213cc8] step 8 runs the reaper without --apply and the kick from the session\'s checkout, and leaves removal to the tick', () => {
  for (const rel of COPIES) {
    const step = stepOf(textOf(rel), '8');
    const said = flat(step);
    const spans = spansOf(step).map((s) => s.text);
    assert.ok(spans.includes('node rational-trains/train/worktree-reaper.mjs'), `${rel}: step 8 runs the reaper as \`node rational-trains/train/worktree-reaper.mjs\``);
    assert.ok(spans.includes('rational-trains/train/dispatch.sh --kick <train issue>'), `${rel}: step 8 kicks as \`rational-trains/train/dispatch.sh --kick <train issue>\``);
    assert.doesNotMatch(step, /--apply/, `${rel}: step 8 names --apply`);
    assert.doesNotMatch(step, /\.\.\/(?:rt|ratio)-dispatcher/, `${rel}: step 8 names a ../ dispatcher path`);
    assert.match(said, /remov\w*[^.]{0,80}dispatcher's tick|dispatcher's tick[^.]{0,60}removes/i, `${rel}: step 8 says removal is the dispatcher's tick's`);
    assert.doesNotMatch(said, /sets it beside the logs/, `${rel}: effort-check is said to set something`);
    assert.match(said, /effort-check\.mjs`?[^.]{0,120}reads only/, `${rel}: effort-check is said to read only`);
  }
});

// protects: [2110-9bf92d] a close-out command joined to another with && or ;, which auto mode refuses as one
test('[2110-9bf92d] steps 0c and 8 of both copies say to run each command on its own, never chained with && or ;', () => {
  for (const rel of COPIES) {
    const text = textOf(rel);
    const rule = (/** @type {string} */ s) => /each command on its own/i.test(flat(s)) && /never chained with `&&` or `;`/i.test(flat(s));
    const both = ['0c', '8'].every((id) => rule(stepOf(text, id)));
    const once = text.split(/\n\s*\n/).some((p) => rule(p) && /\b0c\b/.test(p) && /\b8\b/.test(p));
    assert.ok(both || once, `${rel}: the rule for 0c and 8, "run each command on its own, never chained with \`&&\` or \`;\`"`);
  }
});
