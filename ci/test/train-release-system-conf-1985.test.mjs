import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { migrateProductFile } from '../../train/update-migrate.mjs';

const BILLING = 'acme-project1.billing_export.gcp_billing_export_v1_000000';

/** The journal as the 0.8.0 readers query it: the cost views' table, and a go recorded by @alice. @param {string} sql */
const journal = (sql) => (sql.includes('INFORMATION_SCHEMA.VIEWS') ? [{ view_definition: `SELECT cost FROM \`${BILLING}\`` }] : [{ repo: null, value: 'digest abc at 2026-12-01T00:00:00Z by alice' }]);

// protects: [2075-56b40b] an installed product's copy still takes 0.8.0's settings lines, which only the system's own release skips
test("[2075-56b40b] a product's copy: the 0.8.0 update writes RT_SYSTEM_REPO, RT_BILLING_EXPORT and RT_OWNERS into its product file", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2075-copy-')));
  try {
    fs.mkdirSync(path.join(dir, 'rational-trains'));
    fs.writeFileSync(path.join(dir, PRODUCT_FILE), 'RT_VERSION_LINE=none\n');
    const env = { HOME: dir, RT_REPO_OWNER: 'acme', RT_REPO_NAME: 'shop', RT_GCP_PROJECT: 'acme-project1', RT_DATASET: 'rt_quality' };
    const out = migrateProductFile({ root: dir, from: '0.7.47', to: '0.8.0', env, readers: { journal, run: () => '' } });
    const lines = (out?.text ?? '').split('\n');
    for (const line of ['RT_SYSTEM_REPO=none', `RT_BILLING_EXPORT=${BILLING}`, 'RT_OWNERS=alice']) assert.ok(lines.includes(line), `${line}\n${out?.text}`);
    assert.equal(fs.readFileSync(path.join(dir, PRODUCT_FILE), 'utf8'), 'RT_VERSION_LINE=none\n', 'the migration returns the text; the update writes it');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
