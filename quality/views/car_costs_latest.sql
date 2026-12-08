CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.car_costs_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), pr ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.car_costs`
)
WHERE rn = 1
