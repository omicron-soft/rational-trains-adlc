-- helper of v_train_scorecard
CREATE VIEW _scorecard_outages AS
SELECT t.repo, t.train_issue, COUNT(*) AS outages, AVG(i.duration_min) AS mttr_min
FROM _scorecard_trains AS t
JOIN v_incidents AS i ON i.repo = t.repo AND i.started_at >= t.released_at AND i.started_at < t.released_at + 7 * 86400
GROUP BY t.repo, t.train_issue
