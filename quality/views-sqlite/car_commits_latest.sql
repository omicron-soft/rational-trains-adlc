-- twin of quality/views/car_commits_latest.sql 0f2ce5460c4b
CREATE VIEW car_commits_latest AS
WITH commits AS (
  SELECT {{columns:car_commits -repo}}, COALESCE(repo, '{{repo}}') AS repo
  FROM car_commits
),
heads AS (
  SELECT repo, pr, newest(head, recorded_at) AS head
  FROM commits
  GROUP BY repo, pr
)
SELECT {{columns:car_commits}}
FROM (
  SELECT c.*, ROW_NUMBER() OVER (PARTITION BY c.repo, c.pr, c.sha, IFNULL(c.path, '') ORDER BY c.recorded_at DESC) AS rn
  FROM commits AS c
  JOIN heads AS h ON h.repo = c.repo AND h.pr = c.pr AND h.head = c.head
)
WHERE rn = 1
