-- A run whose push went out wrote its row twice, the second with `pushed`: that one is kept.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.probe_runs_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), target, recorded_at ORDER BY pushed IS NULL, rt_version DESC) AS rn
  FROM `{{project}}.{{dataset}}.probe_runs`
)
WHERE rn = 1
