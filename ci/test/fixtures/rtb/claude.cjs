const fs = require('node:fs');

const args = process.argv.slice(2);
if (args[0] === '--version') {
  process.stdout.write('9.9.9 (stand-in)\n');
  process.exit(0);
}
let prompt = '';
process.stdin.on('data', (d) => (prompt += d));
process.stdin.on('end', () => {
  fs.appendFileSync(globalThis.cfg.log, `${JSON.stringify({ prompt })}\n`);
  const say = (e) => process.stdout.write(`${JSON.stringify(e)}\n`);
  const done = (result) => say({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: 0.25, usage: { input_tokens: 100, output_tokens: 20 } });
  if (!prompt.includes('<issue>')) return done([...prompt.matchAll(/^### (\w+) /gm)].map((m) => `${m[1]}=real:read at the cited line`).join('\n'));
  say({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'container', status: 'connected' }] });
  const kind = /<issue>\n([A-Z0-9]+):/.exec(prompt)[1];
  const fixing = prompt.includes('<findings>');
  const body = {
    CLEAN: 'return a + b',
    P2ONCE: fixing ? 'return a + b' : 'return a + b if b else 0  # BUG P2',
    P1ALWAYS: 'return a + b if a else 0  # BUG P1',
  }[kind];
  fs.writeFileSync('calc.py', `def add(a, b):\n    ${body}\n`);
  done('done');
});
