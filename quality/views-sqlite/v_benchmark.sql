-- twin of quality/views/v_benchmark.sql 03b62dc8b543
CREATE VIEW v_benchmark AS
WITH latest AS (
  SELECT {{columns:benchmark_runs -repo}}, COALESCE(repo, '{{repo}}') AS repo
  FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), set_name, arm, run_id, task ORDER BY recorded_at DESC) AS rn
    FROM benchmark_runs
  )
  WHERE rn = 1
),
runs AS (
  SELECT
    repo, set_name, arm, run_id, model, effort, rt_version, methodology_version,
    COUNT(*) AS tasks,
    countif(resolved IS NOT NULL) AS evaluated,
    countif(resolved) AS resolved,
    countif(resolved IS NULL) AS not_evaluated,
    countif(status = 'abstained') AS abstained,
    countif(status = 'failed') AS failed,
    SUM(regressions) AS regressions,
    IF(countif(cost_usd IS NULL) > 0, NULL, SUM(cost_usd)) AS cost_usd,
    SUM(tokens) AS tokens,
    SUM(seconds) AS seconds,
    MIN(recorded_at) AS first_row_at,
    MAX(recorded_at) AS last_row_at
  FROM latest
  GROUP BY repo, set_name, arm, run_id, model, effort, rt_version, methodology_version
)
SELECT
  repo, set_name, arm, run_id, model, effort, rt_version, methodology_version,
  tasks, evaluated, resolved, not_evaluated, abstained, failed,
  safe_divide(resolved, tasks) AS resolved_rate,
  regressions,
  cost_usd,
  safe_divide(cost_usd, tasks) AS cost_per_task,
  safe_divide(cost_usd, resolved) AS cost_per_resolved,
  tokens, seconds, first_row_at, last_row_at
FROM runs
