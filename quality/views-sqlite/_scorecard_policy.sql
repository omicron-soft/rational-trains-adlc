-- helper of v_train_scorecard
CREATE VIEW _scorecard_policy AS
SELECT
  repo,
  MAX(if(moment = 'no_per_car_codex_from', at, NULL)) AS no_per_car_codex_from,
  MAX(if(moment = 'deepseek_from', at, NULL)) AS deepseek_from,
  MAX(if(moment = 'deepseek_closeout_from', at, NULL)) AS deepseek_closeout_from,
  MAX(if(moment = 'reliability_from', at, NULL)) AS reliability_from
FROM policy_moments_latest
GROUP BY repo
