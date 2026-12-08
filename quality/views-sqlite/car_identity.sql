-- twin of quality/views/car_identity.sql bb3c7da554ef
CREATE VIEW car_identity AS
SELECT repo, pr, car_issue, train_issue
FROM cars_latest
