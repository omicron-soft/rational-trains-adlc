-- One row per revision's file: the lock reads the car's highest revision here, never the raw table (#1740).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.locked_tests_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), car_issue, revision, IFNULL(path, '') ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.locked_tests`
)
WHERE rn = 1
