import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BARE_SUPPRESSION, bareSuppressions, readOutputs } from '../static/semgrep.mjs';

const RULE = 'javascript.lang.security.audit.detect-non-literal-regexp';
const counted = (lines) => bareSuppressions(lines.join('\n'));

test('a closing delimiter is not a reason: an empty reason in a block or JSX comment is counted', () => {
  assert.deepEqual(
    counted([
      `{/* nosemgrep: ${RULE} -- */}`, // 1 JSX, no reason
      `/* nosemgrep: ${RULE} -- */`, // 2 a block comment, no reason
      `  /* nosemgrep: ${RULE} --   */`, // 3 more than one space before the end
      `/* nosemgrep: ${RULE} -- **/`, // 4 the end written with two stars
      `<!-- nosemgrep: ${RULE} -- -->`, // 5 an HTML comment, no reason
      `x(); /* nosemgrep: ${RULE} -- */ y();`, // 6 code after the comment is not its reason
    ]),
    [1, 2, 3, 4, 5, 6],
  );
});

test('a reason in either documented form passes', () => {
  assert.deepEqual(
    counted([
      `// nosemgrep: ${RULE} -- built from a number`,
      `{/* nosemgrep: ${RULE} -- built from a number */}`,
      `/* nosemgrep: ${RULE} -- built from a number */`,
      `<!-- nosemgrep: ${RULE} -- the template's own text -->`,
      `# nosemgrep: ${RULE} -- a constant`,
      `x(); // nosemgrep: ${RULE}, javascript.lang.security.audit.detect-redos -- both read`,
      `/* nosemgrep: ${RULE} -- x */`,
      `// nosemgrep: ${RULE} -- *.json only, never a path from outside`,
      `// nosemgrep: ${RULE} -- -1 is the only value`,
    ]),
    [],
  );
});

test('a bare suppression is counted as before, and a word Semgrep does not obey is not', () => {
  assert.deepEqual(
    counted([
      '// nosemgrep', //                             1
      `// nosemgrep: ${RULE}`, // 2 a rule, no reason
      `// nosemgrep: ${RULE} --`, //                 3
      `// nosemgrep: ${RULE} -- `, //                4
      'x(); // nosemgrep -- a reason, but no rule', // 5
      'const word = " nosemicolon";', // 6 obeyed on a finding's own line
      'const quoted = "nosemgrep";', // 7 not obeyed: no space before it, not at the start
      'x(); //nosemgrep', // 8 not obeyed
      'const plain = 1;', //                         9
    ]),
    [1, 2, 3, 4, 5, 6],
  );
});

test('the scan reports an empty reason in a JSX comment as nosemgrep-without-reason', () => {
  const files = {
    '/repo/apps/web/src/A.jsx': ['<div>', `  {/* nosemgrep: ${RULE} -- */}`, '  <a href={url} />', '</div>'].join('\n'),
    '/repo/apps/web/src/B.jsx': ['<div>', `  {/* nosemgrep: ${RULE} -- behind an http(s) check */}`, '  <a href={url} />', '</div>'].join('\n'),
  };
  const output = { results: [], errors: [], paths: { scanned: Object.keys(files) } };
  const { findings, metrics } = readOutputs([output], { rel: (file) => file.replace('/repo/', ''), read: (file) => files[file] });
  assert.deepEqual(findings, [{ rule: BARE_SUPPRESSION, severity: 'error', file: 'apps/web/src/A.jsx', line: 2 }]);
  assert.equal(metrics.files, 2);
});
