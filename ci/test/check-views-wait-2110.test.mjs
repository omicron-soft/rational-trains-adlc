// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';

const FILES = ['quality/check-views.mjs', 'quality/check-views/provenance.mjs'];
const QUERIES = 'quality/check-views/queries.mjs';

const read = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');

/** The body of a top-level function, from its `function name(` to the closing brace at column 0. */
function bodyOf(source, name) {
  const start = source.search(new RegExp(`function\\s+${name}\\s*\\(`));
  if (start < 0) return null;
  const end = source.indexOf('\n}', start);
  return source.slice(start, end < 0 ? undefined : end + 2);
}

// protects: [2110-2fb0eb] a WAIT line sending the close-out's reader to setup.sh, a schema write on the shared journal
test('[2110-2fb0eb] no WAIT line of check-views names setup.sh; each file names the activation\'s machine step', () => {
  for (const rel of FILES) {
    const source = read(rel);
    const waits = source.split('\n').filter((l) => /['"`]WAIT\s/.test(l));
    assert.ok(waits.length > 0, `${rel} prints WAIT lines`);
    for (const line of waits) assert.doesNotMatch(line, /setup\.sh/, `${rel}: ${line.trim()}`);
    assert.match(source, /the activation's machine step/, `${rel} names the activation's machine step`);
  }
});

// protects: [2110-2fb0eb] the view and query dry runs' WAIT lines, whose reason waitOf builds on lines apart from the WAIT literal
test('[2110-2fb0eb] the reasons the dry runs print after WAIT (queries.mjs, waitOf) name no setup.sh', () => {
  const source = read(QUERIES);
  const waits = source.split('\n').filter((l) => /['"`]WAIT\s/.test(l));
  assert.ok(waits.length > 0, `${QUERIES} prints WAIT lines`);
  for (const line of waits) assert.doesNotMatch(line, /setup\.sh/, `${QUERIES}: ${line.trim()}`);
  const reasons = bodyOf(source, 'waitOf');
  if (reasons === null) return; // the reason is built elsewhere now: the WAIT lines above are then the check
  for (const line of reasons.split('\n')) assert.doesNotMatch(line, /setup\.sh/, `${QUERIES}, waitOf: ${line.trim()}`);
});
