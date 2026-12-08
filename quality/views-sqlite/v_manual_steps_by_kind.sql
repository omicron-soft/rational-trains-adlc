-- twin of quality/views/v_manual_steps_by_kind.sql d20bdcd90812
-- bool: allowed
CREATE VIEW v_manual_steps_by_kind AS
SELECT
  s.repo,
  s.train_issue,
  t.version,
  IFNULL(s.kind, 'unknown') AS kind,
  s.kind IN ('migration', 'journal', 'access', 'money', 'decision', 'device') AS allowed,
  SUM(s.status != 'dropped') AS steps,
  SUM(s.status = 'open') AS open_steps,
  SUM(s.status = 'done') AS done_steps,
  SUM(s.status = 'dropped') AS dropped_steps
FROM manual_steps_latest AS s
LEFT JOIN trains_latest AS t ON t.repo = s.repo AND t.train_issue = s.train_issue
GROUP BY s.repo, s.train_issue, t.version, s.kind
