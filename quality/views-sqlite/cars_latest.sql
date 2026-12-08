-- twin of quality/views/cars_latest.sql b52e47b93d11
-- bool: set_size_captured
-- developer_*: only rows written while the PR was open count; the newest that read the transcript wins, its NULL included.
-- set_max_code_lines, set_reviewers and set_developer_executor: the newest open row's, never a later sync's (#801, #1570, #1737). set_size_*: the PR's first row's (#1283).
CREATE VIEW cars_latest AS
WITH open_rows AS (
  SELECT
    COALESCE(repo, '{{repo}}') AS repo,
    pr,
    newest_nonnull(developer_effort, recorded_at) FILTER (WHERE merged_at IS NULL) AS kept_effort,
    newest_nonnull(developer_model, recorded_at) FILTER (WHERE merged_at IS NULL) AS kept_model,
    newest_nonnull(set_max_code_lines, recorded_at) FILTER (WHERE merged_at IS NULL) AS kept_cap,
    newest_nonnull(set_reviewers, recorded_at) FILTER (WHERE merged_at IS NULL) AS kept_reviewers,
    newest_nonnull(set_developer_executor, recorded_at) FILTER (WHERE merged_at IS NULL) AS kept_executor,
    newest(developer_effort, recorded_at) FILTER (WHERE merged_at IS NULL AND developer_effort_turns IS NOT NULL) AS read_effort,
    newest(developer_model, recorded_at) FILTER (WHERE merged_at IS NULL AND developer_effort_turns IS NOT NULL) AS read_model,
    newest(developer_effort_turns, recorded_at) FILTER (WHERE merged_at IS NULL AND developer_effort_turns IS NOT NULL) AS read_turns,
    oldest(set_size_lines, recorded_at) AS opened_lines,
    oldest(set_size_captured, recorded_at) AS opened_captured
  FROM cars
  GROUP BY COALESCE(repo, '{{repo}}'), pr
)
SELECT
  {{columns:cars -developer_effort -developer_model -developer_effort_turns -set_max_code_lines -set_reviewers -set_developer_executor -set_size_lines -set_size_captured -repo @c}},
  if(o.read_turns IS NULL, o.kept_effort, o.read_effort) AS developer_effort,
  if(o.read_turns IS NULL, o.kept_model, o.read_model) AS developer_model,
  o.read_turns AS developer_effort_turns,
  o.kept_cap AS set_max_code_lines,
  o.kept_reviewers AS set_reviewers,
  o.kept_executor AS set_developer_executor,
  o.opened_lines AS set_size_lines,
  o.opened_captured AS set_size_captured,
  c.repo_key AS repo
FROM (
  SELECT *, COALESCE(repo, '{{repo}}') AS repo_key, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), pr ORDER BY recorded_at DESC) AS rn
  FROM cars
) AS c
JOIN open_rows AS o ON o.repo = c.repo_key AND o.pr = c.pr
WHERE c.rn = 1
