#!/usr/bin/env node
// Prints the Linking API URL for the "<display name> quality" report, then each other view's custom query to add by hand:
//   node rational-trains/quality/dashboard-link.mjs
// The link starts one source only: without a template report the aliases ds0..ds8 do not exist.
import { fileURLToPath } from 'node:url';

import { config } from '../lib/config.mjs';
import { namesOf, shownName } from '../lib/settings.mjs';

export const DASHBOARD_VIEWS = ['v_cars', 'v_trains', 'v_car_stages', 'v_reviewer_stats', 'v_reviewer_daily', 'v_tests_trend', 'v_slowest_files', 'v_flaky_files', 'v_coverage_trend', 'v_costs', 'v_gemini_reconcile', 'v_railgun', 'v_railgun_trains', 'v_railgun_weeks', 'v_compute_costs', 'v_dora_deploys', 'v_dora_lead_time', 'v_dora_change_failure', 'v_review_latency', 'v_cost_per_car', 'v_rt_versions', 'v_incidents', 'v_availability'];

// Looker Studio runs this, not query(), so the table names are filled in here.
export const viewQuery = (view, cfg = config()) => `SELECT * FROM ${cfg.table(view)}`;

export function dashboardUrl(view = DASHBOARD_VIEWS[0], cfg = config()) {
  const name = shownName('quality', namesOf(() => cfg));
  const params = new URLSearchParams({
    'r.reportName': name,
    'ds.connector': 'bigQuery',
    'ds.type': 'CUSTOM_QUERY',
    'ds.projectId': cfg.project,
    'ds.billingProjectId': cfg.project,
    'ds.sql': viewQuery(view, cfg),
    'ds.datasourceName': `${name}: ${view}`,
  });
  return `https://lookerstudio.google.com/reporting/create?${params.toString()}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(`1. Open, signed in as the data's owner alone, then click "Edit and share":\n\n${dashboardUrl()}\n`);
  console.log('2. Add each of these as its own data source (Add data → BigQuery → Custom query → billing project Ratio → Add):\n');
  for (const view of DASHBOARD_VIEWS.slice(1)) console.log(`   ${viewQuery(view)}`);
  console.log('\n3. Share the report with its readers.');
}
