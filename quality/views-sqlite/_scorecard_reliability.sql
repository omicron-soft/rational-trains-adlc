-- helper of v_train_scorecard
CREATE VIEW _scorecard_reliability AS
SELECT repo, train_issue, ts AS read_until, exception_session_pct, if(exception_session_pct IS NULL, NULL, new_error_types) AS new_error_types, detail
FROM train_events_latest
WHERE stage = 'prod_reliability'
