-- helper of v_train_scorecard
CREATE VIEW _scorecard_manual AS
SELECT repo, regexp_extract(version, '^(\d+\.\d+\.\d+)\.[1-9]\d*$') AS line, COUNT(DISTINCT version) AS releases
FROM v_cars
WHERE state = 'MERGED' AND regexp_contains(IFNULL(version, ''), '^\d+\.\d+\.\d+\.[1-9]\d*$')
GROUP BY repo, line
