-- helper of v_train_scorecard
CREATE VIEW _scorecard_compute AS
SELECT repo, train_issue, runs, cost_usd, unpriced_runs
FROM v_compute_costs
WHERE grain = 'train' AND train_issue IS NOT NULL
