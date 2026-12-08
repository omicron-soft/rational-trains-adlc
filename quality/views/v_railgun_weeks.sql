-- A view over git, not cars: main's first-parent commits per week (Monday, RT_TIME_ZONE), back to the first commit. Throughput
-- per calendar day, NOT a car's figure: never averaged with v_railgun's. train_merges: merges from a train/ branch.
-- scaffold_add: the flatlogic scaffold's import, flagged, never subtracted.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_railgun_weeks` AS
WITH commits AS (
  SELECT repo, sha, committed_at, parents, subject
  FROM `{{project}}.{{dataset}}.main_commits_latest`
  WHERE path IS NULL
),
lines AS (
  SELECT
    repo,
    sha,
    SUM(IF(class = 'code', additions, 0)) AS code_add,
    SUM(IF(class = 'code', deletions, 0)) AS code_del,
    SUM(IF(class = 'tests', additions, 0)) AS tests_add,
    SUM(IF(class = 'tests', deletions, 0)) AS tests_del,
    SUM(IF(class = 'docs', additions, 0)) AS docs_add,
    SUM(IF(class = 'docs', deletions, 0)) AS docs_del
  FROM `{{project}}.{{dataset}}.railgun_lines`
  WHERE kind = 'main'
  GROUP BY repo, sha
),
per_commit AS (
  SELECT
    c.repo,
    DATE_TRUNC(DATE(c.committed_at, '{{time_zone}}'), WEEK(MONDAY)) AS week,
    IFNULL(c.parents, 1) > 1 AS is_merge,
    REGEXP_CONTAINS(IFNULL(c.subject, ''), r'^Merge pull request #\d+ from [^ ]+/train/') AS train_merge,
    REGEXP_CONTAINS(IFNULL(c.subject, ''), r'^Merge pull request #32 from [^ ]+/feat/react-app-scaffold$') AS scaffold,
    IFNULL(l.code_add, 0) AS code_add,
    IFNULL(l.code_del, 0) AS code_del,
    IFNULL(l.tests_add, 0) AS tests_add,
    IFNULL(l.tests_del, 0) AS tests_del,
    IFNULL(l.docs_add, 0) AS docs_add,
    IFNULL(l.docs_del, 0) AS docs_del
  FROM commits AS c
  LEFT JOIN lines AS l USING (repo, sha)
  WHERE c.committed_at IS NOT NULL
),
week AS (
  SELECT
    week,
    COUNT(*) AS commits,
    COUNTIF(is_merge) AS merges,
    COUNTIF(train_merge) AS train_merges,
    LOGICAL_OR(scaffold) AS scaffold,
    SUM(IF(scaffold, code_add + tests_add, 0)) AS scaffold_add,
    SUM(code_add) AS code_add,
    SUM(code_del) AS code_del,
    SUM(tests_add) AS tests_add,
    SUM(tests_del) AS tests_del,
    SUM(docs_add) AS docs_add,
    SUM(docs_del) AS docs_del,
    -- At least 1: a commit dated ahead of today must not divide by zero or make the rate negative.
    GREATEST(1, LEAST(7, DATE_DIFF(CURRENT_DATE('{{time_zone}}'), week, DAY) + 1)) AS days,
    repo
  FROM per_commit
  GROUP BY repo, week
)
SELECT
  *,
  (code_add + tests_add) / days AS per_day,
  IF(code_add + tests_add > 0, tests_add / (code_add + tests_add), NULL) AS tests_share
FROM week
