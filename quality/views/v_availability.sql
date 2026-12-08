-- One row per target and day or ISO week (`grain`) in RT_TIME_ZONE, every period from first run to last; no run: NULL, never 100%.
-- Latencies are of runs that got a status (one with none waited out the timeout); mttr_min: outages RESTORED in the period.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_availability` AS
WITH runs AS (
  SELECT repo, target, ok, IF(status IS NULL, NULL, latency_ms) AS latency_ms, DATE(recorded_at, '{{time_zone}}') AS day
  FROM `{{project}}.{{dataset}}.probe_runs_latest`
),
periods AS (
  SELECT repo, target, 'day' AS grain, day AS period, ok, latency_ms FROM runs
  UNION ALL
  SELECT repo, target, 'week' AS grain, DATE_TRUNC(day, ISOWEEK) AS period, ok, latency_ms FROM runs
),
measured AS (
  SELECT repo, target, grain, period, COUNT(*) AS runs, COUNTIF(ok) AS ok_runs, ANY_VALUE(p50) AS p50_latency_ms, ANY_VALUE(p95) AS p95_latency_ms
  FROM (
    SELECT
      *,
      PERCENTILE_CONT(latency_ms, 0.5) OVER (PARTITION BY repo, target, grain, period) AS p50,
      PERCENTILE_CONT(latency_ms, 0.95) OVER (PARTITION BY repo, target, grain, period) AS p95
    FROM periods
  )
  GROUP BY repo, target, grain, period
),
spans AS (
  SELECT repo, target, MIN(day) AS first_day, MAX(day) AS last_day
  FROM runs
  GROUP BY repo, target
),
calendar AS (
  SELECT repo, target, 'day' AS grain, period FROM spans, UNNEST(GENERATE_DATE_ARRAY(first_day, last_day)) AS period
  UNION ALL
  SELECT repo, target, 'week' AS grain, period FROM spans, UNNEST(GENERATE_DATE_ARRAY(DATE_TRUNC(first_day, ISOWEEK), DATE_TRUNC(last_day, ISOWEEK), INTERVAL 1 WEEK)) AS period
),
restored AS (
  SELECT repo, target, grain, period, COUNT(*) AS outages, AVG(duration_min) AS mttr_min
  FROM (
    SELECT repo, target, 'day' AS grain, DATE(restored_at, '{{time_zone}}') AS period, duration_min
    FROM `{{project}}.{{dataset}}.v_incidents` WHERE restored_at IS NOT NULL
    UNION ALL
    SELECT repo, target, 'week' AS grain, DATE_TRUNC(DATE(restored_at, '{{time_zone}}'), ISOWEEK) AS period, duration_min
    FROM `{{project}}.{{dataset}}.v_incidents` WHERE restored_at IS NOT NULL
  )
  GROUP BY repo, target, grain, period
)
SELECT
  c.repo,
  c.target,
  c.grain,
  c.period,
  IFNULL(m.runs, 0) AS runs,
  IFNULL(m.ok_runs, 0) AS ok_runs,
  100 * SAFE_DIVIDE(m.ok_runs, m.runs) AS availability_pct,
  m.p50_latency_ms,
  m.p95_latency_ms,
  IF(m.runs IS NULL, NULL, IFNULL(r.outages, 0)) AS outages_restored,
  r.mttr_min
FROM calendar AS c
LEFT JOIN measured AS m ON m.repo = c.repo AND m.target = c.target AND m.grain = c.grain AND m.period = c.period
LEFT JOIN restored AS r ON r.repo = c.repo AND r.target = c.target AND r.grain = c.grain AND r.period = c.period
