-- developer_*: only rows written while the PR was open (merged_at NULL) count; post-merge rows carry the conductor's
-- own. The newest that read the transcript (turns set) wins, its null included. No analytic function inside
-- REPLACE: worked out below. set_max_code_lines, set_reviewers and set_developer_executor: the newest open row's, never a
-- later sync's (#801, #1570, #1737).
-- set_size_*: the PR's first row's, its capture as it opened; a first row that captured nothing is unknown (#1283).
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.cars_latest` AS
SELECT
  * EXCEPT (rn, read_row, kept_developer_effort, kept_developer_model, kept_max_code_lines, kept_set_reviewers, kept_developer_executor, opened_size)
    REPLACE (
      COALESCE(repo, '{{repo}}') AS repo,
      IF(read_row IS NULL, kept_developer_effort, read_row.effort) AS developer_effort,
      IF(read_row IS NULL, kept_developer_model, read_row.model) AS developer_model,
      read_row.turns AS developer_effort_turns,
      kept_max_code_lines AS set_max_code_lines,
      kept_set_reviewers AS set_reviewers,
      kept_developer_executor AS set_developer_executor,
      opened_size.lines AS set_size_lines,
      opened_size.captured AS set_size_captured
    )
FROM (
  SELECT
    *,
    LAST_VALUE(
      IF(merged_at IS NULL AND developer_effort_turns IS NOT NULL, STRUCT(developer_effort AS effort, developer_model AS model, developer_effort_turns AS turns), NULL) IGNORE NULLS
    ) OVER every_row AS read_row,
    LAST_VALUE(IF(merged_at IS NULL, developer_effort, NULL) IGNORE NULLS) OVER every_row AS kept_developer_effort,
    LAST_VALUE(IF(merged_at IS NULL, developer_model, NULL) IGNORE NULLS) OVER every_row AS kept_developer_model,
    LAST_VALUE(IF(merged_at IS NULL, set_max_code_lines, NULL) IGNORE NULLS) OVER every_row AS kept_max_code_lines,
    LAST_VALUE(IF(merged_at IS NULL, set_reviewers, NULL) IGNORE NULLS) OVER every_row AS kept_set_reviewers,
    LAST_VALUE(IF(merged_at IS NULL, set_developer_executor, NULL) IGNORE NULLS) OVER every_row AS kept_developer_executor,
    FIRST_VALUE(STRUCT(set_size_lines AS lines, set_size_captured AS captured)) OVER every_row AS opened_size,
    ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), pr ORDER BY recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.cars`
  WINDOW every_row AS (PARTITION BY COALESCE(repo, '{{repo}}'), pr ORDER BY recorded_at ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
)
WHERE rn = 1
