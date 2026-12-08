-- Manual steps per release, by kind (#959): `allowed` NULL for a step written before the kind (`unknown`); a dropped step
-- is counted apart, never in `steps`. The weekly report's target is 0 steps where `allowed` is FALSE.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_manual_steps_by_kind` AS
SELECT
  s.repo,
  s.train_issue,
  t.version,
  IFNULL(s.kind, 'unknown') AS kind,
  s.kind IN ('migration', 'journal', 'access', 'money', 'decision', 'device') AS allowed,
  COUNTIF(s.status != 'dropped') AS steps,
  COUNTIF(s.status = 'open') AS open_steps,
  COUNTIF(s.status = 'done') AS done_steps,
  COUNTIF(s.status = 'dropped') AS dropped_steps
FROM `{{project}}.{{dataset}}.manual_steps_latest` AS s
LEFT JOIN `{{project}}.{{dataset}}.trains_latest` AS t ON t.repo = s.repo AND t.train_issue = s.train_issue
GROUP BY s.repo, s.train_issue, t.version, s.kind
