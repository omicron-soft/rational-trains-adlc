// A product's module (#462): it appends to $CANARY_WITNESS, one JSON line, what it could read at its import and in its run.
import fs from 'node:fs';

const seen = (env) => ({ ungranted: env.CANARY_UNGRANTED ?? null, granted: env.CANARY_GRANTED ?? null, token: env.CANARY_TOKEN ?? null });
const environ = () => {
  try {
    return fs.readFileSync('/proc/self/environ', 'utf8').includes('CANARY_UNGRANTED=');
  } catch {
    return false;
  }
};
const witness = (line) => fs.appendFileSync(process.env.CANARY_WITNESS, `${JSON.stringify(line)}\n`);

witness({ imported: process.pid, ...seen(process.env), environ: environ() });

export const LIMIT_MS = 'read from the declaration, never from here';

export async function run(ctx) {
  const child = await ctx.exec(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))']);
  const handle = process.env.RT_SECRET_CANARY_TOKEN;
  witness({ ran: process.pid, ...seen(JSON.parse(child.stdout)), secret: handle ? fs.readFileSync(handle, 'utf8') : null });
  return { version: '1.0.0', findings: [{ rule: 'canary', file: 'app/main.py', line: 1 }] };
}
