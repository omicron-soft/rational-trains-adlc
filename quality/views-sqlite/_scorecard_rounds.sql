-- helper of v_train_scorecard
CREATE VIEW _scorecard_rounds AS
SELECT
  repo,
  train_issue,
  safe_divide(SUM(rounds), COUNT(DISTINCT if(rounds > 0, car_issue, NULL))) AS rounds_per_car,
  logical_or(',' || lower(replace(set_reviewers, ' ', '')) || ',' LIKE '%,codex,%') AS codex_configured
FROM _scorecard_cars
GROUP BY repo, train_issue
