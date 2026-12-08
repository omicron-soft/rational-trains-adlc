-- twin of quality/views/v_railgun_weeks.sql 500fbbbf32c7
-- bool: scaffold
CREATE VIEW v_railgun_weeks AS
WITH commits AS (
  SELECT repo, sha, committed_at, parents, subject
  FROM main_commits_latest
  WHERE path IS NULL
),
lines AS (
  SELECT
    repo,
    sha,
    SUM(if(class = 'code', additions, 0)) AS code_add,
    SUM(if(class = 'code', deletions, 0)) AS code_del,
    SUM(if(class = 'tests', additions, 0)) AS tests_add,
    SUM(if(class = 'tests', deletions, 0)) AS tests_del,
    SUM(if(class = 'docs', additions, 0)) AS docs_add,
    SUM(if(class = 'docs', deletions, 0)) AS docs_del
  FROM railgun_lines
  WHERE kind = 'main'
  GROUP BY repo, sha
),
per_commit AS (
  SELECT
    c.repo,
    date_trunc(date_tz(c.committed_at, '{{time_zone}}'), 'WEEK(MONDAY)') AS week,
    IFNULL(c.parents, 1) > 1 AS is_merge,
    regexp_contains(IFNULL(c.subject, ''), '^Merge pull request #\d+ from [^ ]+/train/') AS train_merge,
    regexp_contains(IFNULL(c.subject, ''), '^Merge pull request #32 from [^ ]+/feat/react-app-scaffold$') AS scaffold,
    IFNULL(l.code_add, 0) AS code_add,
    IFNULL(l.code_del, 0) AS code_del,
    IFNULL(l.tests_add, 0) AS tests_add,
    IFNULL(l.tests_del, 0) AS tests_del,
    IFNULL(l.docs_add, 0) AS docs_add,
    IFNULL(l.docs_del, 0) AS docs_del
  FROM commits AS c
  LEFT JOIN lines AS l ON l.repo = c.repo AND l.sha = c.sha
  WHERE c.committed_at IS NOT NULL
),
week AS (
  SELECT
    week,
    COUNT(*) AS commits,
    countif(is_merge) AS merges,
    countif(train_merge) AS train_merges,
    logical_or(scaffold) AS scaffold,
    SUM(if(scaffold, code_add + tests_add, 0)) AS scaffold_add,
    SUM(code_add) AS code_add,
    SUM(code_del) AS code_del,
    SUM(tests_add) AS tests_add,
    SUM(tests_del) AS tests_del,
    SUM(docs_add) AS docs_add,
    SUM(docs_del) AS docs_del,
    max(1, min(7, CAST(julianday(current_date_tz('{{time_zone}}')) - julianday(week) AS INTEGER) + 1)) AS days,
    repo
  FROM per_commit
  GROUP BY repo, week
)
SELECT
  *,
  (code_add + tests_add) / CAST(days AS REAL) AS per_day,
  if(code_add + tests_add > 0, tests_add / CAST(code_add + tests_add AS REAL), NULL) AS tests_share
FROM week
