-- twin of quality/views/v_incidents.sql 47c366e5f98c
CREATE VIEW v_incidents AS
WITH gaps AS (
  SELECT
    repo, target, recorded_at, ok, reason,
    IFNULL(CAST((recorded_at - LAG(recorded_at) OVER (PARTITION BY repo, target ORDER BY recorded_at)) * 1000 AS INTEGER) > 15 * 60 * 1000, FALSE) AS after_gap
  FROM probe_runs_latest
),
runs AS (
  SELECT
    *,
    SUM(if(ok OR after_gap, 1, 0)) OVER (PARTITION BY repo, target ORDER BY recorded_at ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS breaks
  FROM gaps
),
streaks AS (
  SELECT repo, target, breaks, MIN(recorded_at) AS started_at, COUNT(*) AS failed_runs, oldest_nonnull(reason, recorded_at) AS reason
  FROM runs
  WHERE NOT ok
  GROUP BY repo, target, breaks
),
restores AS (
  SELECT repo, target, breaks - 1 AS breaks, recorded_at AS restored_at
  FROM runs
  WHERE ok AND NOT after_gap
)
SELECT
  s.repo,
  s.target,
  s.started_at,
  r.restored_at,
  CAST(r.restored_at - s.started_at AS INTEGER) / 60.0 AS duration_min,
  s.failed_runs,
  s.reason
FROM streaks AS s
LEFT JOIN restores AS r ON r.repo = s.repo AND r.target = s.target AND r.breaks = s.breaks
WHERE s.failed_runs >= 2
