-- A row written before the identity columns (#1197) reads as the empty identity, '', as one written with none does.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.test_files_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo, IFNULL(suite, '') AS suite, IFNULL(component, '') AS component, IFNULL(target, '') AS target)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), run_id, path, IFNULL(suite, ''), IFNULL(component, ''), IFNULL(target, '') ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.test_files`
)
WHERE rn = 1
