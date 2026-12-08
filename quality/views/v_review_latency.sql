-- wait_min: head up (its fix_pushed, never before the PR opened; a first head: the PR opened) to review_start.
-- run_min: to its own review_landed (one run key); never landed: NULL, never 0. Each reviewer is its own series.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_review_latency` AS
WITH ev AS (
  SELECT * FROM `{{project}}.{{dataset}}.car_events_latest` WHERE pr IS NOT NULL
),
pushed AS (
  SELECT repo, pr, head, MIN(ts) AS pushed_at FROM ev WHERE stage = 'fix_pushed' GROUP BY repo, pr, head
),
timed AS (
  SELECT
    s.repo, s.pr, s.reviewer, s.head, rr.round, rr.late, s.ts AS started_at, l.ts AS landed_at,
    DATE_TRUNC(DATE(s.ts, '{{time_zone}}'), ISOWEEK) AS week,
    TIMESTAMP_DIFF(s.ts, COALESCE(GREATEST(p.pushed_at, c.opened_at), p.pushed_at, c.opened_at), SECOND) / 60 AS wait_min,
    TIMESTAMP_DIFF(l.ts, s.ts, SECOND) / 60 AS run_min
  FROM ev AS s
  LEFT JOIN ev AS l ON l.repo = s.repo AND l.stage = 'review_landed' AND l.event_id = REPLACE(s.event_id, ':review_start:', ':review_landed:')
  LEFT JOIN pushed AS p ON p.repo = s.repo AND p.pr = s.pr AND p.head = s.head
  LEFT JOIN `{{project}}.{{dataset}}.cars_latest` AS c ON c.repo = s.repo AND c.pr = s.pr
  LEFT JOIN `{{project}}.{{dataset}}.review_runs_latest` AS rr ON rr.repo = s.repo AND rr.pr = s.pr AND rr.head = s.head AND rr.reviewer = s.reviewer AND rr.round IS NOT NULL
  WHERE s.stage = 'review_start'
)
SELECT
  *,
  PERCENTILE_CONT(wait_min, 0.5) OVER (PARTITION BY repo, reviewer, week) AS week_median_wait_min,
  PERCENTILE_CONT(run_min, 0.5) OVER (PARTITION BY repo, reviewer, week) AS week_median_run_min
FROM timed
