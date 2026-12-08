-- helper of v_train_scorecard
CREATE VIEW _scorecard_known_filed AS
WITH known_events AS (
  SELECT c.repo, c.train_issue, e.stage, e.event_id, e.ts
  FROM car_events_latest AS e
  JOIN _scorecard_cars AS c ON c.repo = e.repo AND c.pr = e.pr
  WHERE e.stage IN ('known_issue_filed', 'known_issue_fixed')
)
SELECT
  repo,
  train_issue,
  COUNT(DISTINCT if(stage = 'known_issue_filed', event_id, NULL)) AS left_known,
  COUNT(DISTINCT if(stage = 'known_issue_fixed', event_id, NULL)) AS fixed_in_ride
FROM known_events
GROUP BY repo, train_issue
