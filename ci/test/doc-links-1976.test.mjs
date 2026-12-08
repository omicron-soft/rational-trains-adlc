import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { linksOf } from '../../lib/instructions.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function* unfencedLines(lines) {
  let fence = null;
  for (const [index, line] of lines.entries()) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark?.[0] === fence[0] && mark.length >= fence.length) fence = null;
      continue;
    }
    if (mark) {
      fence = mark;
      continue;
    }
    yield [index, line];
  }
}

// protects: [1976-1daa76] the two published changelog pages linking outside the repository or to missing files
for (const file of ['changelog.d/README.md']) {
  test(`[1976-1daa76] ${file}'s relative Markdown links name existing files within the repository`, () => {
    const broken = [];
    const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
    for (const [index, line] of unfencedLines(lines)) {
      for (const target of linksOf(line)) {
        if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) continue;
        const address = decodeURIComponent(target.split(/[?#]/)[0]);
        if (!address) continue;
        const destination = address.startsWith('/') ? path.join(ROOT, address.slice(1)) : path.resolve(ROOT, path.dirname(file), address);
        const relative = path.relative(ROOT, destination);
        const outside = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
        if (outside || !fs.existsSync(destination)) broken.push(`${file}:${index + 1}: ${target}`);
      }
    }
    assert.deepEqual(broken, [], broken.join('\n'));
  });
}
