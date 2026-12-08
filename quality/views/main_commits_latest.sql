-- path NULL: the commit's own row. RAW, like car_diffs_latest: railgun_lines classifies the lines.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.main_commits_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT m.*, ROW_NUMBER() OVER (PARTITION BY COALESCE(m.repo, '{{repo}}'), m.sha, IFNULL(m.path, '') ORDER BY m.recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.main_commits` AS m
)
WHERE rn = 1
