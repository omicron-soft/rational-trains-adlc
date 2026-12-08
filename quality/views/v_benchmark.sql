-- One row per run and arm, and the model, effort and versions its rows carry, over the newest row of each task: no delivery view reads benchmark_runs. #799
-- A rate counts every task of the run, abstained, failed and not evaluated included; one task's unknown cost makes the run's unknown, never $0.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_benchmark` AS
WITH latest AS (
  SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
  FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), set_name, arm, run_id, task ORDER BY recorded_at DESC) AS rn
    FROM `{{project}}.{{dataset}}.benchmark_runs`
  )
  WHERE rn = 1
),
runs AS (
  SELECT
    repo, set_name, arm, run_id, model, effort, rt_version, methodology_version,
    COUNT(*) AS tasks,
    COUNTIF(resolved IS NOT NULL) AS evaluated,
    COUNTIF(resolved) AS resolved,
    COUNTIF(resolved IS NULL) AS not_evaluated,
    COUNTIF(status = 'abstained') AS abstained,
    COUNTIF(status = 'failed') AS failed,
    SUM(regressions) AS regressions,
    IF(COUNTIF(cost_usd IS NULL) > 0, NULL, SUM(cost_usd)) AS cost_usd,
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
  SAFE_DIVIDE(resolved, tasks) AS resolved_rate,
  regressions,
  cost_usd,
  SAFE_DIVIDE(cost_usd, tasks) AS cost_per_task,
  SAFE_DIVIDE(cost_usd, resolved) AS cost_per_resolved,
  tokens, seconds, first_row_at, last_row_at
FROM runs
