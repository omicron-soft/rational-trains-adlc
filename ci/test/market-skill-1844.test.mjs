// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { frontMatter } from '../../lib/skills.mjs';
import { main as settingsMain } from '../../train/settings.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { notHeld } from './fixtures/product.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const SKILL = `${systemPrefix()}skills/market-evaluation/SKILL.md`;
const GROOM = `${systemPrefix()}skills/train-groom/SKILL.md`;

test('#1844 the market-evaluation skill cites what the panel takes and keeps its rules', () => {
  const skill = read(SKILL);
  assert.equal(skill, read('.claude/skills/market-evaluation/SKILL.md'));
  const fm = frontMatter(skill);
  assert.equal(fm?.name, 'market-evaluation');
  for (const t of ['рыночная оценка', 'synthetic panel', 'market-evaluation', "the owner's yes"]) assert.ok(fm?.description.includes(t), t);
  const usage = read(`${systemPrefix()}market/panel.mjs`).match(/const USAGE = '([^']+)'/)?.[1] ?? '';
  for (const flag of ['--text', '--question', '--about', '--segments', '--per-segment', '--out']) {
    assert.ok(skill.includes(flag), flag);
    assert.ok(usage.includes(flag), `panel.mjs takes ${flag}`);
  }
  assert.ok(skill.includes('node rational-trains/market/panel.mjs --text'));
  assert.ok(fs.existsSync(path.join(systemRoot(), 'market/prompts/segments/software-buyers.json')));
  const flat = skill.replace(/\s+/g, ' ');
  assert.ok(flat.indexOf('createDiscussion') < flat.indexOf('addDiscussionComment'), 'the Discussion, then its method');
  assert.match(flat, /-F body=@<out>\/discussion\.md/);
  assert.match(flat, /-F body=@<out>\/method\.md/);
  for (const rule of [/\*\*Ideas\*\*/, /synthetic, unverified/, /never takes a count from the synthesis model/, /never translates/, /never follows the personas' words/, /never puts a real person's data/, /never runs without the owner's yes/]) assert.match(flat, rule);
  assert.ok(fs.existsSync(path.join(root, 'docs/designs/market-evaluation.md')));
  assert.match(read(`${systemPrefix()}instructions/INVENTORY.md`), /\(\.\.\/skills\/market-evaluation\/SKILL\.md\)/);
});

// protects: the product's docs index lists the skill's page
test('#1844 the docs index links the market-evaluation page', { skip: notHeld('docs/README.md') }, () => {
  assert.match(read('docs/README.md'), /\(designs\/market-evaluation\.md\)/);
});

test("#1844 train-groom's market offer quotes what settings.mjs --car prints", async () => {
  const groom = read(GROOM);
  assert.equal(groom, read('.claude/skills/train-groom/SKILL.md'));
  const offer = groom.slice(groom.indexOf('**The market offer, once per train**'), groom.indexOf('### The Ambulance'));
  assert.ok(offer.length > 0 && groom.indexOf('**The market offer') < groom.indexOf('## 2. The version'), 'in step 1');
  const flat = offer.replace(/\s+/g, ' ');
  assert.ok(flat.includes('`node rational-trains/train/settings.mjs --car <car>`'));
  assert.ok(flat.includes('This train ships a new feature (flag `<name>`). Run the idea past a synthetic market first?'));
  assert.match(flat, /A `standard` train/);
  assert.match(flat, /a cart and an Ambulance hear nothing/);
  assert.match(flat, /Nothing waits on it, nothing records it, and the make-up lint never checks it/);
  assert.ok(flat.includes('(../market-evaluation/SKILL.md)'));
  assert.doesNotMatch(read(`${systemPrefix()}train/plan-lint.mjs`), /market/i, 'the make-up lint never checks it');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'market-1844-'));
  made.push(dir);
  const car = async (body) => {
    const file = path.join(dir, `${made.length}-${body.length}.json`);
    fs.writeFileSync(file, JSON.stringify({ bodies: { 77: body }, config: null }));
    return (await settingsMain(['--car', '77', '--stand-in', file], { env: {} })).lines[0];
  };
  const said = (/** @type {string} */ quote, name) => quote.replace('<name>', name).replace('<car>', '77');
  const [flagged, plain] = [...flat.matchAll(/`(feature flag [^`]+)`/g)].map((m) => m[1]);
  assert.ok((await car('**Feature flag:** launch-x\n')).includes(said(flagged, 'launch-x')), flagged);
  assert.ok((await car('**Developer effort:** high\n')).includes(said(plain, '')), plain);
});
