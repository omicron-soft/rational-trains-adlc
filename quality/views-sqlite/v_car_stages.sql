-- twin of quality/views/v_car_stages.sql b2ff32478b11
CREATE VIEW v_car_stages AS
WITH ev AS (
  SELECT *, replace(event_id, concat(':', stage), ':') AS pair
  FROM car_events_latest
  WHERE pr IS NOT NULL
),
spans AS (
  SELECT
    s.repo,
    s.pr,
    if(s.stage = 'tests_start', 'tests', concat('review: ', s.reviewer)) AS stage,
    CAST(e.ts - s.ts AS INTEGER) AS seconds
  FROM ev AS s
  JOIN ev AS e
    ON e.repo = s.repo AND e.pr = s.pr AND e.pair = s.pair
   AND ((s.stage = 'tests_start' AND e.stage = 'tests_end') OR (s.stage = 'review_start' AND e.stage = 'review_landed'))
),
old_tests AS (
  SELECT t.repo, t.car_pr AS pr, 'tests' AS stage, COALESCE(t.wall_seconds, t.run_seconds) AS seconds
  FROM test_runs_cars AS t
  WHERE t.car_pr IS NOT NULL
    AND NOT IFNULL(t.coverage_build, FALSE)
    AND NOT IFNULL(t.dirty, FALSE)
    AND COALESCE(t.wall_seconds, t.run_seconds) IS NOT NULL
    AND concat(t.run_id, ':tests_start') NOT IN (SELECT event_id FROM ev WHERE ev.repo = t.repo)
),
work AS (
  SELECT repo, pr, stage, SUM(seconds) / 60.0 AS minutes, COUNT(*) AS spans
  FROM (SELECT * FROM spans UNION ALL SELECT * FROM old_tests)
  GROUP BY repo, pr, stage
),
handover AS (
  SELECT repo, pr, 'PR opened → merged' AS stage, CAST(merged_at - opened_at AS INTEGER) / 60.0 AS minutes, 1 AS spans FROM v_cars WHERE merged_at IS NOT NULL
  UNION ALL
  SELECT repo, pr, 'merged → live', CAST(live_at - merged_at AS INTEGER) / 60.0, 1 FROM v_cars WHERE live_at IS NOT NULL AND merged_at IS NOT NULL
  UNION ALL
  SELECT repo, pr, 'live → verified', CAST(verified_at - live_at AS INTEGER) / 60.0, 1 FROM v_cars WHERE verified_at IS NOT NULL AND live_at IS NOT NULL
)
SELECT c.train_issue, c.car_issue, c.version, x.pr, x.stage, x.minutes, x.spans, x.repo
FROM (SELECT * FROM work UNION ALL SELECT * FROM handover) AS x
JOIN cars_latest AS c ON c.repo = x.repo AND c.pr = x.pr
