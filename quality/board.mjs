import { ghText as ghRetry } from './gh.mjs';
import { config } from '../lib/config.mjs';
import { loadSettings, NONE } from '../lib/settings.mjs';

export const BOARD = Object.freeze({
  get owner() {
    return config().repoOwner;
  },
  get number() {
    return config().boardNumber;
  },
});

export const ghText = (args) => ghRetry(args);

/** RT_BOARD_NUMBER unset or none is no board, never the first deployment's (#209). */
export function boardOn({ settings = loadSettings() } = {}) {
  const number = settings.get('boardNumber');
  return number != null && number !== NONE;
}

export class BoardOff extends Error {
  constructor() {
    super('no board: RT_BOARD_NUMBER is none or unset');
    this.name = 'BoardOff';
  }
}

// By id, as the columns get renamed for reading; a field not listed is found by its name.
export const FIELD_IDS = {
  Version: 'PVTF_lAHODiDm884BjIEozhkuciI',
  'PR to live (min)': 'PVTF_lAHODiDm884BjIEozhkucjk',
  Rounds: 'PVTF_lAHODiDm884BjIEozhkuckE',
  'Test runs': 'PVTF_lAHODiDm884BjIEozhkucmU',
  'Passed (%)': 'PVTF_lAHODiDm884BjIEozhkucpA',
  'Findings real': 'PVTF_lAHODiDm884BjIEozhkucpE',
  'Findings false': 'PVTF_lAHODiDm884BjIEozhkucqA',
  'Cost (USD)': 'PVTF_lAHODiDm884BjIEozhkucss',
  'To Pay (USD)': 'PVTF_lAHODiDm884BjIEozhkvVQU',
  'API price (USD)': 'PVTF_lAHODiDm884BjIEozhkviyc',
  'Human equivalent (h)': 'PVTF_lAHODiDm884BjIEozhkvizY',
  Live: 'PVTF_lAHODiDm884BjIEozhkucto',
  Train: 'PVTSSF_lAHODiDm884BjIEozhku5XA',
  'Car #': 'PVTF_lAHODiDm884BjIEozhkv62g',
  'Tests passed (%)': 'PVTF_lAHODiDm884BjIEozhk59iA',
  'Flaky runs': 'PVTF_lAHODiDm884BjIEozhk59j8',
  'Dev Time (min)': 'PVTF_lAHODiDm884BjIEozhk6PbE',
  'Release Time (min)': 'PVTF_lAHODiDm884BjIEozhk6PcA',
  Status: 'PVTSSF_lAHODiDm884BjIEozhh9l14',
};
const KEY_OF_ID = Object.fromEntries(Object.entries(FIELD_IDS).map(([key, id]) => [id, key]));

export const fieldOf = (fields, key) => (fields ?? []).find((f) => f.id === FIELD_IDS[key]) ?? (fields ?? []).find((f) => f.name === key);

export function boardFields({ gh = ghText, on = boardOn() } = {}) {
  if (!on) throw new BoardOff();
  const projectId = gh(['project', 'view', String(BOARD.number), '--owner', BOARD.owner, '--format', 'json', '--jq', '.id']);
  const fields = JSON.parse(gh(['project', 'field-list', String(BOARD.number), '--owner', BOARD.owner, '--format', 'json', '--limit', '100'])).fields ?? [];
  const fieldIds = Object.fromEntries(fields.map((f) => [f.name, f.id]));
  for (const key of Object.keys(FIELD_IDS)) {
    const f = fieldOf(fields, key);
    if (f) fieldIds[key] = f.id;
  }
  return { projectId, fields, fieldIds };
}

// Read so a write sends only what changed: field writes count against ~500/hour.
const VALUES = 'fieldValues(first: 50) { nodes { ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { id name } } } ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2FieldCommon { id name } } } ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { id name } } } ... on ProjectV2ItemFieldSingleSelectValue { optionId field { ... on ProjectV2FieldCommon { id name } } } } }';

export function valuesOf(node) {
  const out = {};
  for (const v of node?.fieldValues?.nodes ?? []) {
    const name = KEY_OF_ID[v?.field?.id] ?? v?.field?.name;
    if (!name) continue;
    out[name] = v.optionId ?? v.text ?? v.date ?? v.number ?? null;
  }
  return out;
}

export function same(type, current, next) {
  if (next == null) return current == null;
  if (current == null) return false;
  return type === 'number' ? Number(current) === Number(next) : String(current) === String(next);
}

// Adds the issue to the board when it is not on it yet.
export function itemState(issue, { gh = ghText, on = boardOn() } = {}) {
  if (!on) throw new BoardOff();
  const q = `query($owner: String!, $name: String!, $n: Int!) { repository(owner: $owner, name: $name) { issue(number: $n) { url projectItems(first: 20) { nodes { id project { number } ${VALUES} } } } } }`;
  const answer = JSON.parse(gh(['api', 'graphql', '-f', `query=${q}`, '-F', `owner=${config().repoOwner}`, '-F', `name=${config().repoName}`, '-F', `n=${Number(issue)}`]));
  const node = answer?.data?.repository?.issue;
  if (!node) throw new Error(`no issue #${issue}`);
  const found = node.projectItems?.nodes?.find((n) => n?.project?.number === BOARD.number);
  if (found) return { id: found.id, values: valuesOf(found) };
  return { id: gh(['project', 'item-add', String(BOARD.number), '--owner', BOARD.owner, '--url', node.url, '--format', 'json', '--jq', '.id']), values: {} };
}

export const itemOf = (issue, opts) => itemState(issue, opts).id;
