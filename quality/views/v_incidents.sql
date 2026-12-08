-- THE RULE, word for word as quality-metrics.md quotes it (a test holds the two): An outage STARTS at the first of two
-- or more consecutive failed runs of a target, and is RESTORED at the target's next successful run; its length is the
-- time between the two. A single failed run between two successes is no outage. An outage with no successful run after
-- it is open: it has no end and no length. A probe gap, more than 15 minutes between two consecutive runs of a target,
-- ENDS an outage (#2095): the probe was not watching, so its runs on either side are not consecutive, and the outage
-- before the gap has no end and no length, as an open one.
-- breaks counts a target's successes and post-gap runs up to each run: a failure streak shares one value, its ending
-- success that value plus one.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_incidents` AS
WITH gaps AS (
  SELECT
    repo, target, recorded_at, ok, reason,
    IFNULL(TIMESTAMP_DIFF(recorded_at, LAG(recorded_at) OVER (PARTITION BY repo, target ORDER BY recorded_at), MILLISECOND) > 15 * 60 * 1000, FALSE) AS after_gap
  FROM `{{project}}.{{dataset}}.probe_runs_latest`
),
runs AS (
  SELECT
    *,
    COUNTIF(ok OR after_gap) OVER (PARTITION BY repo, target ORDER BY recorded_at ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS breaks
  FROM gaps
),
streaks AS (
  SELECT repo, target, breaks, MIN(recorded_at) AS started_at, COUNT(*) AS failed_runs, ARRAY_AGG(reason IGNORE NULLS ORDER BY recorded_at LIMIT 1)[SAFE_OFFSET(0)] AS reason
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
  TIMESTAMP_DIFF(r.restored_at, s.started_at, SECOND) / 60 AS duration_min,
  s.failed_runs,
  s.reason
FROM streaks AS s
LEFT JOIN restores AS r ON r.repo = s.repo AND r.target = s.target AND r.breaks = s.breaks
WHERE s.failed_runs >= 2
