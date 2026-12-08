-- helper of v_train_scorecard
CREATE VIEW _scorecard_reviewers AS
WITH codex_runs AS (
  SELECT
    repo,
    train_issue,
    if(countif(failed IS NULL) > 0, NULL, CASE WHEN logical_or(failed = 'balance') THEN 'no balance' WHEN logical_or(failed = 'quota') THEN 'over quota' ELSE 'failing' END) AS codex_failure
  FROM review_runs_facts
  WHERE train_issue IS NOT NULL AND reviewer = 'codex'
  GROUP BY repo, train_issue
)
SELECT
  repo,
  train_issue,
  SUM(if(reviewer = 'sonnet', verified_real, NULL)) AS sonnet_real,
  SUM(if(reviewer = 'sonnet', verified_false, NULL)) AS sonnet_false,
  SUM(if(reviewer = 'gemini', verified_real, NULL)) AS gemini_real,
  SUM(if(reviewer = 'gemini', verified_false, NULL)) AS gemini_false,
  SUM(if(reviewer = 'gemini_toolless', verified_real, NULL)) AS gemini_toolless_real,
  SUM(if(reviewer = 'gemini_toolless', verified_false, NULL)) AS gemini_toolless_false,
  SUM(if(reviewer = 'codex', verified_real, NULL)) AS codex_real,
  SUM(if(reviewer = 'codex', verified_false, NULL)) AS codex_false,
  SUM(if(reviewer IN ('deepseek', 'deepseek_agentic'), verified_real, NULL)) AS deepseek_real,
  SUM(if(reviewer IN ('deepseek', 'deepseek_agentic'), verified_false, NULL)) AS deepseek_false,
  if(logical_or(reviewer = 'codex close-out' AND verdicts_unknown > 0), NULL, SUM(if(reviewer = 'codex close-out', verified_real, NULL))) AS codex_closeout_real,
  if(logical_or(reviewer = 'codex close-out' AND verdicts_unknown > 0), NULL, SUM(if(reviewer = 'codex close-out', verified_false, NULL))) AS codex_closeout_false,
  if(logical_or(reviewer = 'deepseek_agentic close-out' AND verdicts_unknown > 0), NULL, SUM(if(reviewer = 'deepseek_agentic close-out', verified_real, NULL))) AS deepseek_closeout_real,
  if(logical_or(reviewer = 'deepseek_agentic close-out' AND verdicts_unknown > 0), NULL, SUM(if(reviewer = 'deepseek_agentic close-out', verified_false, NULL))) AS deepseek_closeout_false,
  MAX(c.codex_failure) AS codex_failure
FROM (
  SELECT repo, train_issue, reviewer, verdicts_unknown, if(reviews = 0, NULL, verified_real) AS verified_real, if(reviews = 0, NULL, verified_false) AS verified_false
  FROM v_reviewer_stats
)
LEFT JOIN codex_runs AS c USING (repo, train_issue)
WHERE train_issue IS NOT NULL AND reviewer IN ('sonnet', 'gemini', 'gemini_toolless', 'codex', 'deepseek', 'deepseek_agentic', 'codex close-out', 'deepseek_agentic close-out')
GROUP BY repo, train_issue
