-- One row per PR: the car and train its newest cars row names (#1996).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.car_identity` AS
SELECT repo, pr, car_issue, train_issue
FROM `{{project}}.{{dataset}}.cars_latest`
