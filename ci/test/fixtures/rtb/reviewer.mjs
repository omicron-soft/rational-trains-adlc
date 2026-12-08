import fs from 'node:fs';
import path from 'node:path';

/** reviewLocal's `run` for one checkout: a `# BUG Pn` line in calc.py is one finding of that severity, none is NO FINDINGS. @param {string} cwd */
export const standInReviewer = (cwd) => async () => {
  const file = path.join(cwd, 'calc.py');
  const text = fs.readFileSync(file, 'utf8');
  const bug = text.split('\n').find((l) => l.includes('# BUG'));
  const answer = bug ? [`### [${bug.match(/P\d/)[0]}] add() drops a value`, 'File: calc.py:2', 'Quote:', '```', bug, '```', 'Scenario: add(1, 0) -> 0.', 'Fix: return a + b.'].join('\n') : 'NO FINDINGS';
  const events = [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: file } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } },
    { type: 'result', subtype: 'success', is_error: false, result: answer, num_turns: 2, total_cost_usd: 0.1, usage: { input_tokens: 10, output_tokens: 5 } },
  ];
  return { code: 0, signal: null, error: null, stdout: `${events.map((e) => JSON.stringify(e)).join('\n')}\n`, stderr: '' };
};
