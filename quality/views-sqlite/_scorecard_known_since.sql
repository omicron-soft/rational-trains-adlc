-- helper of v_train_scorecard
CREATE VIEW _scorecard_known_since AS
SELECT c.repo, MIN(e.ts) AS first_at
FROM car_events AS e
JOIN _scorecard_cars AS c ON c.repo = COALESCE(e.repo, '{{repo}}') AND c.pr = e.pr
WHERE e.stage IN ('known_issue_filed', 'known_issue_fixed')
GROUP BY c.repo
