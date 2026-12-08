import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (file) => fs.readFileSync(new URL(file, root), 'utf8');

// protects: one licence named everywhere, with its Licensor
test('[1974-3a3478] LICENSE, package.json and the plugin manifest name FSL-1.1-ALv2, Licensor Andrei Fralou', () => {
  const licence = read('LICENSE');
  assert.match(licence, /^# Functional Source License, Version 1\.1, ALv2 Future License$/m);
  assert.match(licence, /^FSL-1\.1-ALv2$/m);
  assert.match(licence, /^Copyright \d{4} Andrei Fralou$/m);
  assert.match(licence, /Apache License, Version 2\.0 that is effective on the second anniversary/);
  assert.equal(JSON.parse(read('package.json')).license, 'FSL-1.1-ALv2');
  assert.equal(JSON.parse(read('.claude-plugin/plugin.json')).license, 'FSL-1.1-ALv2');
});
