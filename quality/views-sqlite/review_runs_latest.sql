-- twin of quality/views/review_runs_latest.sql f6d5494917f5
CREATE VIEW review_runs_latest AS
SELECT {{columns:review_runs -train_run_at -repo -rt_version -car_issue -train_issue @l}}, l.repo_key AS repo, l.rt_version, l.run_key AS train_run_at,
  COALESCE(l.car_issue, i.car_issue) AS car_issue, COALESCE(l.train_issue, i.train_issue) AS train_issue
FROM (
  SELECT
    *,
    COALESCE(repo, '{{repo}}') AS repo_key,
    if(round IS NULL, COALESCE(train_run_at, recorded_at), NULL) AS run_key,
    ROW_NUMBER() OVER (
      PARTITION BY COALESCE(repo, '{{repo}}'), pr, head, reviewer, if(round IS NULL, COALESCE(train_run_at, recorded_at), NULL)
      ORDER BY recorded_at DESC
    ) AS rn
  FROM review_runs
) AS l
LEFT JOIN car_identity AS i ON i.repo = l.repo_key AND i.pr = l.pr
WHERE l.rn = 1
