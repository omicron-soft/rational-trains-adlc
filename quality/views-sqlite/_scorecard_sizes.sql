-- helper of v_train_scorecard
CREATE VIEW _scorecard_sizes AS
-- The release PR is left out: it is the cars' lines again.
WITH size_rows AS (
  SELECT repo, train_issue, recorded, large, max_code_lines, bare_partial, bare_code_lines, code_lines, total_lines
  FROM v_pr_size
  WHERE train_issue IS NOT NULL AND NOT release_pr
)
SELECT
  repo,
  train_issue,
  COUNT(*) AS merged_prs,
  countif(recorded) AS sized_prs,
  countif(large) AS large_prs,
  countif(recorded AND max_code_lines IS NULL) AS uncapped_prs,
  MIN(if(recorded, max_code_lines, NULL)) AS cap_min,
  MAX(if(recorded, max_code_lines, NULL)) AS cap_max,
  countif(bare_partial) AS partial_prs,
  percentile_cont(bare_code_lines, 0.5) AS median_bare,
  percentile_cont(code_lines, 0.5) AS median_code,
  percentile_cont(total_lines, 0.5) AS median_total
FROM size_rows
GROUP BY repo, train_issue
