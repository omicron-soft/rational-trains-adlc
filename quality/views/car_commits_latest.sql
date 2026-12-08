-- One row per commit (path NULL) and per file of it, from the PR's newest head; a merge commit (parents > 1) has no
-- file rows: its lines are another branch's.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.car_commits_latest` AS
WITH commits AS (
  SELECT * REPLACE (COALESCE(repo, '{{repo}}') AS repo)
  FROM `{{project}}.{{dataset}}.car_commits`
),
heads AS (
  SELECT repo, pr, ARRAY_AGG(head ORDER BY recorded_at DESC LIMIT 1)[OFFSET(0)] AS head
  FROM commits
  GROUP BY repo, pr
)
SELECT * EXCEPT (rn)
FROM (
  SELECT c.*, ROW_NUMBER() OVER (PARTITION BY c.repo, c.pr, c.sha, IFNULL(c.path, '') ORDER BY c.recorded_at DESC) AS rn
  FROM commits AS c
  JOIN heads AS h ON h.repo = c.repo AND h.pr = c.pr AND h.head = c.head
)
WHERE rn = 1
