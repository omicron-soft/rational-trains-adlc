import fs from 'node:fs';
import path from 'node:path';

const pythonFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) return pythonFiles(at);
    return entry.name.endsWith('.py') ? [at] : [];
  });

export async function run(ctx) {
  const findings = pythonFiles(path.join(ctx.root, 'app')).flatMap((file) =>
    fs.readFileSync(file, 'utf8').split('\n').flatMap((line, i) => (/^\s*print\(/.test(line) ? [{ rule: 'T201', file, line: i + 1 }] : [])),
  );
  return { version: '1.0.0', findings };
}
