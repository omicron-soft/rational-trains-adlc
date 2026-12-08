-- One row per turn: a car's turn usage is the sum of its rows here, whatever their PR or outcome, never of the raw table (#1752).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.turn_usage_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), car_issue, execution, turn ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.turn_usage`
)
WHERE rn = 1
