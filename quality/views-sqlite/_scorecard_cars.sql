-- helper of v_train_scorecard
CREATE VIEW _scorecard_cars AS
SELECT repo, pr, car_issue, train_issue, state, rounds, set_reviewers
FROM v_cars
WHERE train_issue IS NOT NULL AND NOT starts_with(IFNULL(branch, ''), 'train/')
