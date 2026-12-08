import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { productRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('both train templates carry the conductor’s task list section', () => {
  for (const file of ['autopilot-train.md', 'ambulance-train.md']) {
    const text = read(`.github/ISSUE_TEMPLATE/${file}`);
    const at = text.indexOf("### The conductor's task list (standing rule)");
    assert.ok(at > 0, `${file} has the section`);
    const section = text.slice(at, text.indexOf('### Not in this train'));
    assert.ok(at < text.indexOf('### Not in this train'), `${file}: the section is in "The train, in order"`);
    assert.ok(section.includes('tmux -L rt-trains attach -t train-'), `${file}: the attach command names the dispatcher's socket`);
    for (const word of ['end-to-end flows (1b)', 'first act', 'one per car', 'close-out stage', 'in progress', 'completed', 'A wait is a line too', 'With lanes', 'run\'s memory']) {
      assert.ok(section.includes(word), `${file}: "${word}"`);
    }
  }
});

test('the close-out and the design pages explain the list', () => {
  assert.match(read('.github/ISSUE_TEMPLATE/train-close-out.md'), /task list \(#828/);
  assert.ok(!/tmux attach -t train-/.test(read('docs/designs/train-lanes.md')), 'train-lanes names the socket in every attach command');
  assert.match(read('docs/designs/train-lanes.md'), /A lane's own\s+list is not shown/);
  assert.match(read('docs/designs/train-dispatcher.md'), /It does not show a lane's list/);
});
