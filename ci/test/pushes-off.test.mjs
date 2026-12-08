import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as push from '../../train/push-verdict.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { defaultIo, render, runChecks } from '../../train/doctor.mjs';

const FIX = 'node rational-trains/train/setup/wizard.mjs --only machine-install';
const TOPIC = 'fixture-topic-never-shown';
const settingsOf = (command) => ({
  get: (key) => key === 'ntfyTopic' ? TOPIC : key === 'notifyCommand' ? command : null,
  atLevel: (key, level) => key === 'notifyCommand' && level === 'local' ? command : null,
});

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-pushes-off-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, ...push.NOTIFY_ENV);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return { home, file };
}

function off(settings, home) {
  assert.equal(typeof push.pushesOff, 'function', 'pushesOff must explain a missing push channel');
  return push.pushesOff({ settings, home });
}

function line(text) {
  assert.equal(typeof text, 'string');
  assert.match(text, /^pushes are off \(.+\): a train's start, stop and arrival reach no phone; switch them on with /);
  assert.ok(text.endsWith(FIX), text);
  assert.doesNotMatch(text, /\n/);
  assert.ok(!text.includes(TOPIC), 'the topic stays private');
}

test('[2104-5879b4] the deployment command and the notify.env topic are both needed, regardless of a topic in settings', (t) => {
  const { home, file } = fixture(t);
  const missing = off(settingsOf(null), home);
  line(missing);
  assert.match(missing, /WATCHDOG_NOTIFY_CMD unset/);
  const noTopic = off(settingsOf('notify.sh'), home);
  line(noTopic);
  assert.match(noTopic, /no NTFY_TOPIC in ~\/\.config\/rt-train\/notify\.env/);
  fs.writeFileSync(file, `NTFY_TOPIC=${TOPIC}\n`);
  const noCommand = off(settingsOf(null), home);
  line(noCommand);
  assert.match(noCommand, /WATCHDOG_NOTIFY_CMD unset/);
  assert.equal(off(settingsOf('notify.sh'), home), null);
  assert.equal(off(settingsOf('  '), home).includes('WATCHDOG_NOTIFY_CMD unset'), true);
  for (const text of ['# NTFY_TOPIC=comment-only\n', 'NTFY_TOPIC=\n']) {
    fs.writeFileSync(file, text);
    line(off(settingsOf('notify.sh'), home));
  }
});

test('[2104-5879b4] an unreadable notify.env is its own reason, never an exception', (t) => {
  const { home, file } = fixture(t);
  fs.mkdirSync(file);
  let text;
  assert.doesNotThrow(() => { text = off(settingsOf('notify.sh'), home); });
  line(text);
  assert.match(text, /(?:unreadable|cannot be read)/i);
});

test('[2104-fccc96] doctor renders an optional push warning with the reason and fix, and ok only with both settings', (t) => {
  const { home, file } = fixture(t);
  const check = CORE.find((c) => c.id === 'push');
  assert.ok(check, 'the core doctor must include the push channel');
  assert.equal(check.label, 'the push channel');
  assert.equal(check.required, false);
  const run = (command) => {
    const io = defaultIo({
      env: { HOME: home, RT_PLATFORM_STANDIN: 'linux' }, root: home,
      settings: () => settingsOf(command),
      run: () => assert.fail('the push check only reads files'),
    });
    return runChecks(io, [check]);
  };
  for (const command of [null, 'notify.sh']) {
    const result = run(command);
    assert.equal(result.status, 0, 'a missing optional push channel never fails doctor');
    const row = result.checks[0];
    assert.equal(row.level, 'warn');
    assert.equal(row.required, false);
    assert.match(row.found, command ? /NTFY_TOPIC/ : /WATCHDOG_NOTIFY_CMD/);
    assert.equal(row.fix, FIX);
    const output = render(result.checks).join('\n');
    assert.match(output, /^warn the push channel /);
    assert.ok(output.includes(`fix: ${FIX}`));
    assert.ok(!output.includes(TOPIC));
  }
  fs.writeFileSync(file, `NTFY_TOPIC=${TOPIC}\n`);
  assert.equal(run(null).checks[0].level, 'warn');
  assert.deepEqual([run('notify.sh').checks[0].level, run('notify.sh').checks[0].fix], ['ok', null]);
});
