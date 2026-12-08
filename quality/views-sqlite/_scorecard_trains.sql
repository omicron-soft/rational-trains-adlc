-- helper of v_train_scorecard
-- bool: released_once
CREATE VIEW _scorecard_trains AS
SELECT
  repo,
  train_issue,
  train_url,
  started_at,
  cars,
  merged,
  released_once,
  release_pr,
  release_version,
  first_version,
  last_version,
  if(released_once, release_live_at, if(merged = cars, last_live_at, NULL)) AS released_at,
  if(released_once, release_version, if(regexp_contains(IFNULL(last_version, ''), '^\d+\.\d+\.\d+\.0$'), last_version, NULL)) AS version,
  dev_time_min,
  dev_time_cars,
  median_release_time_min
FROM v_trains
