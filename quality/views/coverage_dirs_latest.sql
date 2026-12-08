CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.coverage_dirs_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), run_id, dir ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.coverage_dirs`
)
WHERE rn = 1
