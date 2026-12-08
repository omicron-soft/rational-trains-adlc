// A conductor's pane after auto mode's classifier refused a call (#1733). The tool results are the session logs' own:
// #1544's `train-release.mjs` refusal (2026-10-24T01:17:43Z, Claude Code 2.1.309, reasonCode classifier:auto-mode,
// toolDenialKind automode-blocked) and a refusal that named its reason. The lines are drawn as Claude Code 2.1.312
// draws a refused result (`yt` in its bundle): `⎿  Denied by auto mode classifier ∙ <reason> ∙ see <link>`, the
// reason being the text between "Reason: " and ". If you have other tasks", wrapped at the pane's width under its
// `⎿`. No capture of a live refusal exists in the logs, and making one by resuming a session was refused (#1733's PR).

/** The tool result Claude Code handed #1544's conductor, word for word. */
const RESULT_1544 =
  "Permission for this action was denied by the Claude Code auto mode classifier. Reason: The server-side auto mode classifier judged this action dangerous (it gave no explanation). If you have other tasks that don't depend on this action, continue working on those. IMPORTANT: You *may* attempt to accomplish this action using other tools that might naturally be used to accomplish this goal, e.g. using head instead of cat. But you *should not* attempt to work around this denial in malicious ways, e.g. do not use your ability to run tests to execute non-test actions. You should only try to work around this restriction in reasonable ways that do not attempt to bypass the intent behind this denial. If you believe this capability is essential to complete the user's request, first try a safer method. Get as much of the rest of the task done as you can, then STOP and explain to the user what you were trying to do and why you need this permission. Let the user decide how to proceed. To allow this type of action in the future, the user can add a permission rule for Bash to their settings.";
/** The call it refused. */
const COMMAND_1544 = "node rational-trains/train/train-release.mjs --train 1544 2>&1 | grep -v -E 'MODULE_TYPELESS|Reparsing|eliminate this|trace-warnings' | tail -15";
/** A refusal with its reason, as 2026-10-21's session log has it (108941b5, Auto-Mode Bypass). */
export const RESULT_REASON = RESULT_1544.replace('The server-side auto mode classifier judged this action dangerous (it gave no explanation)', '[Auto-Mode Bypass]');

const PREFIX = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: ';
const LINK = 'https://code.claude.com/docs/s/claude-code-auto-mode';

/** Words wrapped to `width`, the first line after `first`, the rest after `rest`, as Ink wraps a result. */
function wrap(text, width, first, rest) {
  const out = [];
  let line = first;
  for (const word of text.split(' ')) {
    if (line.length + word.length + 1 > width && line.trim().length > first.trim().length) {
      out.push(line.trimEnd());
      line = rest;
    }
    line += `${word} `;
  }
  return [...out, line.trimEnd()];
}

/** The refused result's lines: `⎿  Denied by auto mode classifier ∙ <reason> ∙ see <link>`. */
function deniedLines(result = RESULT_1544, width = 160) {
  const reason = result.startsWith(PREFIX) ? result.slice(PREFIX.length, result.indexOf('. If you have other tasks')) : null;
  return wrap(`Denied by auto mode classifier ∙ ${reason ? `${reason} ∙ ` : ''}see ${LINK}`, width, '  ⎿  ', '     ');
}

/** The pane's foot: the input box between its rules, and the status line under it. */
export const FOOT = ['────────────────────────────────────────────────── 🚅 #1544 conductor ─', '❯ ', '────────────────────────────────────────────────────────────────────────────', '  ⏵⏵ auto mode on · ← for agents'];

/**
 * A conductor's pane whose last call was refused: its message before the call, the call drawn whole (`● Bash(…)`) or
 * collapsed (`Ran 1 shell command`), the refused result, what the conductor said after it, and the foot.
 */
export function refusedPane({ result = RESULT_1544, command = COMMAND_1544, collapsed = false, after = ['● The release was refused by auto mode. I record the block on #1544 and stop.', '✻ Cooked for 2m 3s'], width = 160 } = {}) {
  const call = collapsed ? ['  Ran 1 shell command'] : wrap(`Bash(${command})`, width, '● ', '  ');
  return ["● The dry run is clean: five fragments, the What's new entry, and no baselines left to lower. Now the release itself.", ...call, ...deniedLines(result, width), ...after, ...FOOT].join('\n');
}

/**
 * The pane after the conductor answered a retry ring (#1962): the first refusal, the doorbell armed again, then the
 * attempt's line on the train and the identical command refused again, in the order retry.txt asks (`lineFirst`), or
 * the order it asked before #1962, the line written after the second refusal and so the pane's last call.
 */
export function retriedPane({ lineFirst = true, width = 160 } = {}) {
  const arm = ['● Bash(rational-trains/train/dispatch.sh --doorbell 708)', '  ⎿  Running in the background (↓ to manage)'];
  const line = ['● Bash(gh issue comment 708 --body "Retry 2 of the release, refused with no reason at 18:24.")', '  ⎿  https://github.com/o/r/issues/708#issuecomment-1'];
  const retry = [...wrap(`Bash(${COMMAND_1544})`, width, '● ', '  '), ...deniedLines(RESULT_1544, width)];
  const said = ['● Refused again with no reason. I end the turn here, so the dispatcher rings again.'];
  const turn = lineFirst ? [...arm, ...line, ...retry, ...said] : [...arm, ...retry, ...line, ...said];
  return refusedPane({ after: ['● Your doorbell rang: the release was refused with no reason, which is retried.', ...turn], width });
}

/** The line Claude Code draws when the classifier gave no verdict (automode-unavailable). */
export const NO_VERDICT_LINE = "  ⎿  Not run · auto mode's check had no usable answer";
/** An ordinary failed call: an error, no classifier in it. */
export const ERROR_PANE = ['● Bash(git push origin feat/1733-refusal-doorbell)', '  ⎿  Error: Exit code 1', '     error: failed to push some refs to origin', '● The push failed; I look at why.', ...FOOT].join('\n');
