// The Gemini job's image as the Dockerfile's COPY lines lay it out, in a scratch folder with nothing of the repository
// above it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { systemRoot } from '../../lib/system-root.mjs';

export const CONTEXT = systemRoot();
const DOCKERFILE = path.join(CONTEXT, 'cloud-reviewer', 'Dockerfile');

export function copies(text = fs.readFileSync(DOCKERFILE, 'utf8')) {
  return [...text.matchAll(/^COPY (.+) (\/\S+)$/gm)].map((m) => ({ from: m[1].trim().split(/\s+/), to: m[2] }));
}

export function copied(rel, list = copies()) {
  const file = rel.split(path.sep).join('/');
  return list.some(({ from }) => from.some((src) => (src.endsWith('/') ? file.startsWith(src) : file === src)));
}

export function imageLayout() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-image-'));
  const at = (p) => path.join(dir, p);
  for (const { from, to } of copies()) {
    for (const src of from) {
      const source = path.join(CONTEXT, src);
      fs.cpSync(source, src.endsWith('/') ? at(to) : path.join(at(to), path.basename(src)), { recursive: true });
    }
  }
  const text = fs.readFileSync(DOCKERFILE, 'utf8');
  for (const [, target, link] of text.matchAll(/ln -s (\/\S+) (\/\S+)/g)) fs.symlinkSync(at(target), at(link));
  return { dir, opt: at('/opt'), reviewer: at('/opt/reviewer'), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
