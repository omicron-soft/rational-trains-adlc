-- A RUN IS ONE ROW OF test_runs_latest, never of test_runs: a raw SUM that forgets `source = 'wrapper'` counts runs twice
-- and prices half of them. Unpriced runs (an unfinished wrapper, every coverage-daily build) count in runs and
-- unpriced_runs; cost_usd sums the known prices, NULL when none is. A release PR's runs are its train's own.
-- NEVER GROUP BY `version` for a train: a run's version is the release BEFORE the train it tested.
-- failed_runs leaves coverage builds out: their verdict is not a test result.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_compute_costs` AS
WITH runs AS (
  SELECT
    t.repo,
    t.run_id,
    t.started_at,
    t.car_pr,
    COALESCE(c.branch, t.branch) AS branch,
    c.car_issue,
    IF(STARTS_WITH(IFNULL(c.branch, ''), 'train/'), c.car_issue, c.train_issue) AS train_issue,
    IFNULL(t.coverage_build, FALSE) AS coverage_build,
    IFNULL(t.label, '') = 'release-queue' AS queue_run,
    t.verdict,
    t.build_seconds,
    t.cost_usd
  FROM `{{project}}.{{dataset}}.test_runs_cars` AS t
  LEFT JOIN `{{project}}.{{dataset}}.v_cars` AS c ON c.repo = t.repo AND c.pr = t.car_pr
)
SELECT
  'train' AS grain,
  r.train_issue,
  ANY_VALUE(v.version) AS train_version,
  CAST(NULL AS INT64) AS car_pr,
  CAST(NULL AS INT64) AS car_issue,
  CAST(NULL AS STRING) AS branch,
  COUNT(*) AS runs,
  COUNTIF(r.verdict = 'FAILED' AND NOT r.coverage_build) AS failed_runs,
  COUNTIF(r.cost_usd IS NULL) AS unpriced_runs,
  SUM(r.build_seconds) AS build_seconds,
  SUM(r.cost_usd) AS cost_usd,
  COUNTIF(NOT r.coverage_build) AS test_runs,
  SUM(IF(NOT r.coverage_build, r.cost_usd, NULL)) AS test_cost_usd,
  COUNTIF(r.coverage_build) AS coverage_runs,
  SUM(IF(r.coverage_build, r.cost_usd, NULL)) AS coverage_cost_usd,
  COUNTIF(r.queue_run) AS queue_runs,
  SUM(IF(r.queue_run, r.cost_usd, NULL)) AS queue_cost_usd,
  MIN(r.started_at) AS first_run_at,
  MAX(r.started_at) AS last_run_at,
  r.repo
FROM runs AS r
LEFT JOIN `{{project}}.{{dataset}}.v_trains` AS v ON v.repo = r.repo AND v.train_issue = r.train_issue
GROUP BY r.repo, r.train_issue
UNION ALL
SELECT
  'car' AS grain,
  ANY_VALUE(train_issue) AS train_issue,
  CAST(NULL AS STRING) AS train_version,
  car_pr,
  ANY_VALUE(car_issue) AS car_issue,
  ANY_VALUE(branch) AS branch,
  COUNT(*) AS runs,
  COUNTIF(verdict = 'FAILED' AND NOT coverage_build) AS failed_runs,
  COUNTIF(cost_usd IS NULL) AS unpriced_runs,
  SUM(build_seconds) AS build_seconds,
  SUM(cost_usd) AS cost_usd,
  COUNTIF(NOT coverage_build) AS test_runs,
  SUM(IF(NOT coverage_build, cost_usd, NULL)) AS test_cost_usd,
  COUNTIF(coverage_build) AS coverage_runs,
  SUM(IF(coverage_build, cost_usd, NULL)) AS coverage_cost_usd,
  COUNTIF(queue_run) AS queue_runs,
  SUM(IF(queue_run, cost_usd, NULL)) AS queue_cost_usd,
  MIN(started_at) AS first_run_at,
  MAX(started_at) AS last_run_at,
  repo
FROM runs
-- A run with no PR is its branch's: one row per branch, never one for them all.
GROUP BY repo, car_pr, IF(car_pr IS NULL, branch, NULL)
