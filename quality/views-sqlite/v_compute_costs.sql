-- twin of quality/views/v_compute_costs.sql 3177fcc04a43
CREATE VIEW v_compute_costs AS
WITH runs AS (
  SELECT
    t.repo,
    t.run_id,
    t.started_at,
    t.car_pr,
    COALESCE(c.branch, t.branch) AS branch,
    c.car_issue,
    if(starts_with(IFNULL(c.branch, ''), 'train/'), c.car_issue, c.train_issue) AS train_issue,
    IFNULL(t.coverage_build, FALSE) AS coverage_build,
    IFNULL(t.label, '') = 'release-queue' AS queue_run,
    t.verdict,
    t.build_seconds,
    t.cost_usd
  FROM test_runs_cars AS t
  LEFT JOIN v_cars AS c ON c.repo = t.repo AND c.pr = t.car_pr
)
SELECT
  'train' AS grain,
  r.train_issue,
  any_value(v.version) AS train_version,
  NULL AS car_pr,
  NULL AS car_issue,
  NULL AS branch,
  COUNT(*) AS runs,
  countif(r.verdict = 'FAILED' AND NOT r.coverage_build) AS failed_runs,
  countif(r.cost_usd IS NULL) AS unpriced_runs,
  SUM(r.build_seconds) AS build_seconds,
  SUM(r.cost_usd) AS cost_usd,
  countif(NOT r.coverage_build) AS test_runs,
  SUM(if(NOT r.coverage_build, r.cost_usd, NULL)) AS test_cost_usd,
  countif(r.coverage_build) AS coverage_runs,
  SUM(if(r.coverage_build, r.cost_usd, NULL)) AS coverage_cost_usd,
  countif(r.queue_run) AS queue_runs,
  SUM(if(r.queue_run, r.cost_usd, NULL)) AS queue_cost_usd,
  MIN(r.started_at) AS first_run_at,
  MAX(r.started_at) AS last_run_at,
  r.repo
FROM runs AS r
LEFT JOIN v_trains AS v ON v.repo = r.repo AND v.train_issue = r.train_issue
GROUP BY r.repo, r.train_issue
UNION ALL
SELECT
  'car' AS grain,
  any_value(train_issue) AS train_issue,
  NULL AS train_version,
  car_pr,
  any_value(car_issue) AS car_issue,
  any_value(branch) AS branch,
  COUNT(*) AS runs,
  countif(verdict = 'FAILED' AND NOT coverage_build) AS failed_runs,
  countif(cost_usd IS NULL) AS unpriced_runs,
  SUM(build_seconds) AS build_seconds,
  SUM(cost_usd) AS cost_usd,
  countif(NOT coverage_build) AS test_runs,
  SUM(if(NOT coverage_build, cost_usd, NULL)) AS test_cost_usd,
  countif(coverage_build) AS coverage_runs,
  SUM(if(coverage_build, cost_usd, NULL)) AS coverage_cost_usd,
  countif(queue_run) AS queue_runs,
  SUM(if(queue_run, cost_usd, NULL)) AS queue_cost_usd,
  MIN(started_at) AS first_run_at,
  MAX(started_at) AS last_run_at,
  repo
FROM runs
GROUP BY repo, car_pr, if(car_pr IS NULL, branch, NULL)
