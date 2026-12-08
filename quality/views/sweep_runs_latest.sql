CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.sweep_runs_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), run_id ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.sweep_runs`
)
WHERE rn = 1
