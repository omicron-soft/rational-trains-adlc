-- Spans pair by the event id without its stage, as train-status.mjs does. Tests and reviews overlap (they run in parallel),
-- so stages do not add up to the lead time. A test run with no events comes from test_runs.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_car_stages` AS
WITH ev AS (
  SELECT *, REPLACE(event_id, CONCAT(':', stage), ':') AS pair
  FROM `{{project}}.{{dataset}}.car_events_latest`
  WHERE pr IS NOT NULL
),
spans AS (
  SELECT
    s.repo,
    s.pr,
    IF(s.stage = 'tests_start', 'tests', CONCAT('review: ', s.reviewer)) AS stage,
    TIMESTAMP_DIFF(e.ts, s.ts, SECOND) AS seconds
  FROM ev AS s
  JOIN ev AS e
    ON e.repo = s.repo AND e.pr = s.pr AND e.pair = s.pair
   AND ((s.stage = 'tests_start' AND e.stage = 'tests_end') OR (s.stage = 'review_start' AND e.stage = 'review_landed'))
),
old_tests AS (
  SELECT t.repo, t.car_pr AS pr, 'tests' AS stage, COALESCE(t.wall_seconds, t.run_seconds) AS seconds
  FROM `{{project}}.{{dataset}}.test_runs_cars` AS t
  WHERE t.car_pr IS NOT NULL
    AND NOT IFNULL(t.coverage_build, FALSE)
    AND NOT IFNULL(t.dirty, FALSE)
    AND COALESCE(t.wall_seconds, t.run_seconds) IS NOT NULL
    AND CONCAT(t.run_id, ':tests_start') NOT IN (SELECT event_id FROM ev WHERE ev.repo = t.repo)
),
work AS (
  SELECT repo, pr, stage, SUM(seconds) / 60 AS minutes, COUNT(*) AS spans
  FROM (SELECT * FROM spans UNION ALL SELECT * FROM old_tests)
  GROUP BY repo, pr, stage
),
handover AS (
  SELECT repo, pr, 'PR opened → merged' AS stage, TIMESTAMP_DIFF(merged_at, opened_at, SECOND) / 60 AS minutes, 1 AS spans FROM `{{project}}.{{dataset}}.v_cars` WHERE merged_at IS NOT NULL
  UNION ALL
  SELECT repo, pr, 'merged → live', TIMESTAMP_DIFF(live_at, merged_at, SECOND) / 60, 1 FROM `{{project}}.{{dataset}}.v_cars` WHERE live_at IS NOT NULL AND merged_at IS NOT NULL
  UNION ALL
  SELECT repo, pr, 'live → verified', TIMESTAMP_DIFF(verified_at, live_at, SECOND) / 60, 1 FROM `{{project}}.{{dataset}}.v_cars` WHERE verified_at IS NOT NULL AND live_at IS NOT NULL
)
SELECT c.train_issue, c.car_issue, c.version, x.pr, x.stage, x.minutes, x.spans, x.repo
FROM (SELECT * FROM work UNION ALL SELECT * FROM handover) AS x
JOIN `{{project}}.{{dataset}}.cars_latest` AS c USING (repo, pr)
