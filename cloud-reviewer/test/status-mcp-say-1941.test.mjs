// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

import { messageRefusal, validate } from '../../lib/result-file.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { append, trainStateRow } from '../../quality/journal.mjs';
import { profileFile, refusalOf } from '../../train/say.mjs';
import { CAPABILITIES_KEY, handlerOf, LEGACY, MODERN, serveStdio, statusTools, TOOLS, VERSION_KEY } from '../../train/status/mcp-server.mjs';

const ROOT = systemRoot();
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1941-'));
const HOME = path.join(DIR, 'home');
const STATE = path.join(HOME, '.rational-trains');
const BOX = path.join(DIR, 'inbox');
const PRODUCT = path.join(DIR, 'product');
const OP = 'op-1a2b3c4d';
const SAY = 'say_to_conductor';
const T0 = Date.parse('2026-12-03T12:00:00.000Z');
for (const dir of [STATE, BOX, path.join(PRODUCT, '.git')]) fs.mkdirSync(dir, { recursive: true });
Object.assign(process.env, { HOME, DISPATCH_STATE_DIR: STATE, RT_GCP_PROJECT: 'none', RT_INBOX: `folder:${BOX}`, RT_TODO_LIST: '', NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT ?? 'child', PATH: `${path.join(ROOT, 'ci', 'test', 'fixtures', 'no-gh')}${path.delimiter}${process.env.PATH}` });
delete process.env.RT_QUALITY_OFF;
fs.writeFileSync(profileFile(HOME), `${JSON.stringify({ id: OP })}\n`);

const files = () => fs.readdirSync(BOX).filter((n) => n.endsWith('.json')).sort();
const trainIs = (/** @type {number} */ train, /** @type {string} */ state) => append('trains', [trainStateRow({ train, state, source: 'test' })], { token: 'sqlite' });
/** The one file `was` lacks, read. @param {string[]} was */
const added = (was) => {
  const fresh = files().filter((n) => !was.includes(n));
  assert.equal(fresh.length, 1, `one file in the inbox, not ${fresh.length}`);
  return JSON.parse(fs.readFileSync(path.join(BOX, fresh[0]), 'utf8'));
};
const textOf = (/** @type {any} */ result) => result.content?.[0]?.text ?? '';

before(async () => {
  await trainIs(7101, 'running');
  await trainIs(7102, 'arrived');
  await trainIs(7103, 'running');
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(PRODUCT, 'rational-trains', part), { recursive: true });
});

after(() => fs.rmSync(DIR, { recursive: true, force: true }));

/** @param {any} [negotiation] @param {(params: any) => any} [answer] */
async function connect(negotiation, answer) {
  const client = new Client({ name: 'status-1941-test', version: '1.0.0' }, { capabilities: answer ? { elicitation: { form: {} } } : {}, ...(negotiation ? { versionNegotiation: negotiation } : {}) });
  if (answer) client.setRequestHandler('elicitation/create', async (request) => answer(request.params));
  const env = /** @type {Record<string, string>} */ ({ ...process.env });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(PRODUCT, 'rational-trains', 'train', 'status', 'mcp-server.mjs'), '--product', PRODUCT], env, cwd: os.tmpdir(), stderr: 'ignore' }));
  return client;
}

const ERAS = /** @type {const} */ ([[undefined, LEGACY[0]], [{ mode: { pin: MODERN[0] } }, MODERN[0]]]);

// protects: a second writing tool, or the one that writes marked read-only, in either revision's tools/list
test('[1941-41afcd] tools/list shows say_to_conductor alone with readOnlyHint false; every other tool is read-only', { timeout: 60_000 }, async () => {
  for (const [negotiation, version] of ERAS) {
    const client = await connect(negotiation);
    try {
      assert.equal(client.getNegotiatedProtocolVersion(), version);
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((t) => t.name), TOOLS.map((t) => t.name));
      assert.deepEqual(tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => [t.name, t.annotations?.readOnlyHint, t.annotations?.destructiveHint, t.annotations?.idempotentHint]), [[SAY, false, false, false]]);
      assert.equal(tools.filter((t) => t.annotations?.readOnlyHint === true).length, TOOLS.length - 1);
    } finally {
      await client.close();
    }
  }
});

// protects: a message sent on the first call, or without the person's form, or twice on one code, in either revision
test('[1941-8acea2] over the official client: a preview and a code first, then the person\'s yes sends exactly one message through say.mjs; the code used again sends nothing', { timeout: 60_000 }, async () => {
  for (const [negotiation, version] of ERAS) {
    /** @type {any[]} */
    const asked = [];
    const client = await connect(negotiation, (params) => {
      asked.push(params);
      return { action: 'accept', content: { send: true } };
    });
    try {
      const text = `Hold the release until the smoke is green (${version}).`;
      const was = files();
      const first = /** @type {any} */ (await client.callTool({ name: SAY, arguments: { train: 7101, text } }));
      assert.equal(first.isError, undefined, textOf(first));
      const preview = first.structuredContent;
      assert.deepEqual([preview.sent, preview.preview, typeof preview.code], [false, { train: 7101, text, sender: { id: OP, login: null } }, 'string']);
      assert.deepEqual([files(), asked], [was, []], 'the first call sends nothing and asks no one');

      const second = /** @type {any} */ (await client.callTool({ name: SAY, arguments: { train: 7101, text, code: preview.code } }));
      assert.equal(second.isError, undefined, textOf(second));
      assert.equal(asked.length, 1, 'the person was asked once');
      assert.equal(asked[0].mode, 'form');
      assert.match(asked[0].message, new RegExp(`^Send this message to train #7101's conductor, from ${OP}\\?\\n\\n`));
      assert.ok(asked[0].message.endsWith(text));
      const file = added(was);
      assert.deepEqual(validate(file), []);
      const [row] = file.rows.owner_messages;
      assert.deepEqual([second.structuredContent.sent, file.kind, file.producer, row.message_id, row.train_issue, row.text, row.sender, row.source], [true, 'owner-message', 'say.mjs', second.structuredContent.id, 7101, text, OP, 'status-mcp']);

      const sent = files();
      const again = /** @type {any} */ (await client.callTool({ name: SAY, arguments: { train: 7101, text, code: preview.code } }));
      assert.equal(again.isError, true);
      assert.match(textOf(again), /is wrong, used or past its 10 minutes, so nothing was sent/);
      const wrong = /** @type {any} */ (await client.callTool({ name: SAY, arguments: { train: 7101, text, code: '0123456789ab' } }));
      assert.equal(wrong.isError, true);
      assert.deepEqual([files(), asked.length], [sent, 1], 'a used or a wrong code sends nothing and asks no one');
    } finally {
      await client.close();
    }
  }
});

/** A server in this process on two pipes, its clock `clock.at`: requests in, its replies and its own requests out. */
function inProcess(clock = { at: T0 }) {
  const input = new PassThrough();
  const output = new PassThrough();
  const served = statusTools({ now: () => new Date(clock.at) }).then((tools) => serveStdio(handlerOf(tools), { input, output }));
  /** @type {Map<unknown, (reply: any) => void>} */
  const waiting = new Map();
  /** @type {(request: any) => any} */
  let person = () => undefined;
  readline.createInterface({ input: output }).on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.method === undefined) return waiting.get(msg.id)?.(msg);
    const result = person(msg);
    if (result !== undefined) input.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n`);
  });
  let id = 0;
  const send = (/** @type {string} */ method, /** @type {any} */ params) =>
    new Promise((resolve) => {
      id += 1;
      waiting.set(id, resolve);
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  return {
    clock,
    asked: (/** @type {(request: any) => any} */ answer) => (person = answer),
    /** @param {string} version @param {any} capabilities */
    init: (version, capabilities) => send('initialize', { protocolVersion: version, capabilities, clientInfo: { name: 'raw', version: '1' } }),
    /** @param {any} args @param {any} [modern] the request's 2026-07-28 params beside its _meta @returns {Promise<any>} */
    say: async (args, modern) => {
      const { caps = { elicitation: { form: {} } }, ...retry } = modern ?? {};
      return /** @type {any} */ (await send('tools/call', { name: SAY, arguments: args, ...(modern && { ...retry, _meta: { [VERSION_KEY]: MODERN[0], [CAPABILITIES_KEY]: caps } }) })).result;
    },
    end: async () => {
      input.end();
      await served;
    },
  };
}

const YES = { action: 'accept', content: { send: true } };

// protects: a send on a decline, a cancel, a timeout, an expired code, changed fields, a client with no form, or a 2026-07-28 answer to no form
test('[1941-8acea2] nothing is sent without an accepted yes to the frozen preview: decline, cancel, no form, changed fields, expiry, a timeout, an unasked answer', { timeout: 60_000 }, async () => {
  const was = files();
  const legacy = inProcess();
  await legacy.init('2025-06-18', { elicitation: {} });
  /** @type {any[]} */
  const forms = [];
  const code = async () => (await legacy.say({ train: 7101, text: 'Hold.' })).structuredContent.code;
  for (const [reply, why] of /** @type {const} */ ([[{ action: 'decline' }, 'decline'], [{ action: 'cancel' }, 'cancel'], [{ action: 'accept', content: { send: false } }, 'accept']])) {
    legacy.asked((request) => (forms.push(request.params), reply));
    const c = await code();
    const r = await legacy.say({ train: 7101, text: 'Hold.', code: c });
    assert.equal(r.isError, true);
    assert.equal(textOf(r), `the person did not confirm it (${why}), so nothing was sent: call say_to_conductor without a code for a new preview`);
    assert.match(textOf(await legacy.say({ train: 7101, text: 'Hold.', code: c })), /is wrong, used or past/, 'a no ends its code');
  }
  assert.deepEqual([forms.length, forms[0].mode, forms[0].requestedSchema.required], [3, undefined, ['send']], '2025-06-18 has no mode');

  legacy.asked(() => YES);
  const c = await code();
  assert.match(textOf(await legacy.say({ train: 7101, text: 'Hold!', code: c })), /the train or the text is not the preview this code binds, so nothing was sent/);
  assert.match(textOf(await legacy.say({ train: 7103, text: 'Hold.', code: c })), /the train or the text is not the preview/);
  legacy.clock.at = T0 + 10 * 60_000;
  assert.match(textOf(await legacy.say({ train: 7101, text: 'Hold.', code: c })), /is wrong, used or past its 10 minutes/, 'expired');
  legacy.asked(() => undefined);
  const late = await code();
  legacy.clock.at += 10 * 60_000 - 50;
  assert.match(textOf(await legacy.say({ train: 7101, text: 'Hold.', code: late })), /^the person's answer did not come \(no answer in 0 s\), so nothing was sent$/);
  const slow = await code();
  legacy.asked(() => ((legacy.clock.at += 10 * 60_000), YES));
  assert.match(textOf(await legacy.say({ train: 7101, text: 'Hold.', code: slow })), /ran past its 10 minutes while the person answered, so nothing was sent/, 'a yes after the clock passed the code (R1 C1)');
  await legacy.end();

  const formless = inProcess();
  await formless.init(LEGACY[0], {});
  const none = await formless.say({ train: 7101, text: 'Hold.', code: (await formless.say({ train: 7101, text: 'Hold.' })).structuredContent.code });
  assert.match(textOf(none), /^this client cannot ask its person in a form \(MCP form elicitation\), so nothing was sent/);
  await formless.end();

  const modern = inProcess();
  assert.match(textOf(await modern.say({ train: 7101, text: 'Hold.', code: (await modern.say({ train: 7101, text: 'Hold.' }, {})).structuredContent.code }, { caps: {} })), /cannot ask its person in a form/);
  const m = (await modern.say({ train: 7101, text: 'Hold.' }, {})).structuredContent.code;
  const asking = await modern.say({ train: 7101, text: 'Hold.', code: m }, {});
  assert.deepEqual([asking.resultType, asking.inputRequests.confirm.method, asking.inputRequests.confirm.params.mode, typeof asking.requestState], ['input_required', 'elicitation/create', 'form', 'string']);
  assert.match(textOf(await modern.say({ train: 7101, text: 'Hold.', code: m }, { inputResponses: { confirm: YES }, requestState: 'not-asked' })), /^the answer is to no form this code asked, so nothing was sent/);
  assert.deepEqual(files(), was, 'not one of them reached the inbox');
  const yes = await modern.say({ train: 7101, text: 'Hold.', code: m }, { inputResponses: { confirm: YES }, requestState: asking.requestState });
  assert.equal(yes.structuredContent.sent, true, textOf(yes));
  assert.equal(added(was).rows.owner_messages[0].source, 'status-mcp');
  await modern.end();
});

// protects: a message to a train not running, an empty one or one too long, refused in other words than say.mjs's, or put anyway
test('[1941-c46930] a train not running, an empty text and one over 2000 characters are refused in say.mjs\'s own words, at the preview and at the send', { timeout: 60_000 }, async () => {
  const was = files();
  const server = inProcess();
  await server.init(LEGACY[0], { elicitation: { form: {} } });
  server.asked(() => YES);
  const long = 'x'.repeat(2001);
  for (const [train, text] of /** @type {const} */ ([[7102, 'go on'], [7101, '   '], [7101, long]])) {
    const r = await server.say({ train, text });
    assert.equal(r.isError, true);
    assert.equal(textOf(r), await refusalOf(train, text));
  }
  assert.deepEqual([textOf(await server.say({ train: 7101, text: '' })), textOf(await server.say({ train: 7101, text: long }))], ['the message is empty', 'the message is 2001 characters, over 2000']);
  const c = (await server.say({ train: 7103, text: 'go on' })).structuredContent.code;
  await trainIs(7103, 'arrived');
  assert.equal(textOf(await server.say({ train: 7103, text: 'go on', code: c })), "#7103 is arrived, not running: a message goes only to a running train's conductor");
  assert.deepEqual(files(), was);
  await server.end();
});

const HIDDEN = {
  'a tag-character tail': 'Hold the release.\u{E0073}\u{E006B}\u{E0069}\u{E0070}',
  'a bidi override': 'Hold \u{202E}esaeler eht',
  'U+0085': 'Hold\u{0085}merge',
  'U+009B': 'Hold\u{009B}2K',
  'U+2028': 'Hold\u{2028}merge',
  'U+2029': 'Hold\u{2029}merge',
  'a zero-width space': 'Ho\u{200B}ld',
  'a byte-order mark': '\u{FEFF}Hold',
  'a joiner between letters': 'a\u{200D}b',
  'a run of variation selectors': 'Hold\u{FE0F}\u{FE0F}',
  'a supplementary variation selector': 'Hold\u{E0100}',
  'a Hangul filler': 'Hold\u{3164}',
};

// protects: an invisible or line-breaking character passing the screen, or a visible script, emoji, line break or tab refused
test('#1941 the screen refuses C1 controls, format characters, U+2028/2029 and other invisible ones; it takes Cyrillic, accents, emoji, line breaks and tabs', () => {
  for (const [what, text] of Object.entries(HIDDEN)) assert.match(String(messageRefusal(text)), /a control character|a character the person's form cannot show/, what);
  const shown = ['Задержи релиз', 'Café crème, naïve', 'Ship it \u{1F680}', 'line one\nline two\tend', '\u{2764}\u{FE0F} 1\u{FE0F}\u{20E3}', '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}', '\u{1F469}\u{1F3FD}\u{200D}\u{1F4BB}', '\u{1F3F3}\u{FE0F}\u{200D}\u{1F308}'];
  for (const text of shown) assert.equal(messageRefusal(text), null, JSON.stringify(text));
});

// protects: hidden text reaching the person's form or the inbox through the MCP tool
test('#1941 say_to_conductor refuses hidden characters at the preview and at the send, before any form is asked and before anything is put', { timeout: 60_000 }, async () => {
  const was = files();
  const server = inProcess();
  await server.init(LEGACY[0], { elicitation: { form: {} } });
  /** @type {any[]} */
  const forms = [];
  server.asked((request) => (forms.push(request), YES));
  for (const [what, text] of Object.entries(HIDDEN)) {
    const preview = await server.say({ train: 7101, text });
    assert.deepEqual([preview.isError, textOf(preview)], [true, messageRefusal(text)], what);
    assert.equal((await server.say({ train: 7101, text, code: '0123456789ab' })).isError, true, `${what}: no preview, so no code binds it`);
  }
  assert.deepEqual([forms, files()], [[], was], 'no form asked, nothing put');
  await server.end();
});

// protects: a second writer beside say.mjs's say(), or a source that names another sender
test('#1941 the server\'s one write is say.mjs\'s say(), with its own source', () => {
  const code = fs.readFileSync(path.join(ROOT, 'train', 'status', 'mcp-server.mjs'), 'utf8');
  assert.equal(code.match(/\bsay\(\{/g)?.length, 1);
  assert.match(code, /source: 'status-mcp'/);
  assert.doesNotMatch(code, /\b(?:putResult|openInbox|append|appendRows|ringDoorbell|ownerMessageFile)\(|\.put\(/, 'never a second writer');
});
