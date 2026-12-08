-- helper of v_train_scorecard
CREATE VIEW _scorecard_briefs AS
SELECT
  repo,
  train_issue,
  reviewer,
  COUNT(*) AS briefs,
  countif(verified_real IS NULL) AS unread,
  string_agg(if(verified_real IS NULL, concat('#', CAST(pr AS TEXT)), NULL), ', ' ORDER BY pr) AS unread_prs
FROM review_runs_facts
WHERE train_issue IS NOT NULL AND reviewer IN ('codex close-out', 'deepseek_agentic close-out')
GROUP BY repo, train_issue, reviewer
