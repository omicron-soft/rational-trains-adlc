import { ALLOWED_TOOLS, relativeTo } from './check-quotes.mjs';

/**
 * @param {string} text  the CLI's stdout: one JSON event per line
 * @param {string} repo  the checkout, to make absolute file paths relative
 */
export function parseStream(text, repo) {
  const uses = new Map();
  const results = new Map();
  const answer = [];
  let result = null;
  // A tool call between two turns is a paragraph break: "Reading a.js" and "NO FINDINGS" never fuse.
  let turnBreak = false;
  for (const line of text.split('\n')) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === 'tool_use') uses.set(e.tool_id, { name: e.tool_name, params: e.parameters ?? {} });
    else if (e.type === 'tool_result') results.set(e.tool_id, e.status === 'error' ? `error:${e.error?.type ?? 'unknown'}` : e.status);
    else if (e.type === 'message' && e.role === 'assistant' && typeof e.content === 'string') {
      if (turnBreak && answer.length) answer.push('\n\n');
      answer.push(e.content);
      turnBreak = false;
      continue;
    } else if (e.type === 'result') result = e;
    if (e.type === 'tool_use' || e.type === 'tool_result') turnBreak = true;
  }
  const reads = new Set();
  const used = new Set();
  // Per tool, how its calls ended: "success", "error:<type>" (tool_not_registered: refused, nothing ran) or "none".
  const toolCalls = {};
  for (const [id, use] of uses) {
    used.add(use.name);
    const status = results.get(id) ?? 'none';
    toolCalls[use.name] ??= {};
    toolCalls[use.name][status] = (toolCalls[use.name][status] ?? 0) + 1;
    // Only a successful read_file names a file really read: a read_many_files that matched nothing also succeeds.
    if (use.name === 'read_file' && results.get(id) === 'success' && typeof use.params.file_path === 'string') {
      reads.add(relativeTo(repo, use.params.file_path));
    }
  }
  const stats = result?.stats ?? {};
  const inputTokens = stats.input_tokens ?? 0;
  return {
    answer: answer.join('').trim(),
    completed: result?.status === 'success',
    reads,
    forbiddenTools: [...used].filter((name) => !ALLOWED_TOOLS.includes(name)),
    toolCalls,
    tokens: {
      // `input` is the uncached part; output and thinking are the rest of the total, both at the output price.
      input: stats.input ?? 0,
      cached: stats.cached ?? 0,
      output: Math.max(0, (stats.total_tokens ?? 0) - inputTokens),
      total: stats.total_tokens ?? 0,
    },
  };
}

/**
 * Gemini CLI's own Node heap running out; heapMb is the committed (bracketed) figure of V8's mark-compact lines.
 * @param {string | null | undefined} stderr  the CLI's stderr
 * @returns {null | { heapMb: number | null }}  null when the heap did not run out
 */
export function heapOutOfMemory(stderr) {
  const text = String(stderr ?? '');
  if (!/JavaScript heap out of memory|Ineffective mark-compacts near heap limit|Reached heap limit/.test(text)) return null;
  const committed = [...text.matchAll(/Mark-Compact(?: \(reduce\))? [\d.]+ \(([\d.]+)\) ->/g)].map((m) => Number(m[1]));
  return { heapMb: committed.length ? Math.round(Math.max(...committed)) : null };
}
