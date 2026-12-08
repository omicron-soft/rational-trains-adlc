-- FAILED: before the next train's or cart's release, a hotfix (v_dora_deploys kind `hotfix` from a `fix/` or `hotfix/`
-- branch, or with no branch recorded) followed it, or one of its PRs (its own or a car's in it) was reverted on main. A
-- planned direct release (kind `hotfix` from any other branch, `feat/` above all) neither fails what it follows nor ends
-- its window (rt#168). Train era only: before it failed and settled are NULL, never FALSE.
-- settled: failed, or a vehicle released after it (until then the verdict can change).
-- non_product (#873): a follower whose diff is recorded whole (its commit rows at the head of its file rows) and touches
-- only railgun_lines' copy and release files (no lockfile), the product's settings for the system, the system's issue
-- templates, docs/ and fix/2281's build-machine check remedies nothing; an unrecorded diff keeps the rule above.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_dora_change_failure` AS
WITH non_product AS (
  SELECT d.repo, d.pr
  FROM `{{project}}.{{dataset}}.railgun_lines` AS d
  JOIN (SELECT DISTINCT repo, pr, head FROM `{{project}}.{{dataset}}.car_commits_latest` WHERE path IS NULL) AS c
    ON c.repo = d.repo AND c.pr = d.pr AND c.head = d.head
  WHERE d.kind = 'diff'
  GROUP BY d.repo, d.pr
  HAVING LOGICAL_AND(
    d.class = 'copy'
    OR (d.class = 'release' AND NOT REGEXP_CONTAINS(d.path, r'(npm-shrinkwrap\.json|bun\.lockb|[-.]lock(\.json|\.yaml|\.yml)?)$'))
    OR REGEXP_CONTAINS(d.path, r'^rational-trains\.product\.conf$|^\.github/ISSUE_TEMPLATE/(autopilot-train|ambulance-train|train-close-out)\.md$|^docs/|^scripts/primary-busy\.sh$')
  )
),
deploys AS (
  SELECT d.*, d.kind = 'hotfix' AND IFNULL(REGEXP_CONTAINS(d.branch, r'^(fix|hotfix)/'), TRUE) AND n.pr IS NULL AS remediation
  FROM `{{project}}.{{dataset}}.v_dora_deploys` AS d
  LEFT JOIN non_product AS n ON n.repo = d.repo AND n.pr = d.pr
),
followed AS (
  SELECT
    *,
    FIRST_VALUE(IF(remediation, pr, NULL) IGNORE NULLS) OVER later AS hotfix_pr,
    FIRST_VALUE(IF(remediation, merged_at, NULL) IGNORE NULLS) OVER later AS hotfix_at,
    FIRST_VALUE(IF(kind != 'hotfix', merged_at, NULL) IGNORE NULLS) OVER later AS next_vehicle_at
  FROM deploys
  WINDOW later AS (PARTITION BY repo ORDER BY merged_at ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING)
),
reverted AS (
  SELECT repo, committed_at, CAST(COALESCE(REGEXP_EXTRACT(subject, r'^Revert "Merge pull request #(\d+) '), REGEXP_EXTRACT(subject, r'^Merge pull request #\d+ from [^/ ]+/revert-(\d+)-')) AS INT64) AS pr
  FROM `{{project}}.{{dataset}}.main_commits_latest` WHERE path IS NULL
),
reverts AS (
  SELECT m.repo, m.release_pr, MIN(v.committed_at) AS reverted_at
  FROM (
    SELECT repo, pr AS release_pr, pr FROM `{{project}}.{{dataset}}.v_dora_deploys`
    UNION ALL
    SELECT l.repo, l.release_pr, pr FROM `{{project}}.{{dataset}}.v_dora_lead_time` AS l, UNNEST(l.prs) AS pr
  ) AS m
  JOIN reverted AS v ON v.repo = m.repo AND v.pr = m.pr
  GROUP BY m.repo, m.release_pr
),
judged AS (
  SELECT
    f.repo, f.pr, f.version, f.kind, f.merged_at, f.production_at, f.week, f.train_era,
    IF(f.train_era AND f.hotfix_at < IFNULL(f.next_vehicle_at, TIMESTAMP '9999-12-31'), f.hotfix_pr, NULL) AS failed_by_hotfix_pr,
    IF(f.train_era, v.reverted_at, NULL) AS reverted_at,
    IF(f.train_era, IFNULL(f.hotfix_at < IFNULL(f.next_vehicle_at, TIMESTAMP '9999-12-31') OR v.reverted_at IS NOT NULL, FALSE), NULL) AS failed,
    f.next_vehicle_at IS NOT NULL AS has_next_vehicle
  FROM followed AS f
  LEFT JOIN reverts AS v ON v.repo = f.repo AND v.release_pr = f.pr
  WHERE f.production_at IS NOT NULL
)
SELECT
  * EXCEPT (has_next_vehicle),
  IF(train_era, failed OR has_next_vehicle, NULL) AS settled,
  COUNTIF(train_era) OVER (PARTITION BY repo, week) AS releases_week,
  COUNTIF(failed) OVER (PARTITION BY repo, week) AS failed_week,
  SAFE_DIVIDE(COUNTIF(failed) OVER (PARTITION BY repo, week), COUNTIF(train_era) OVER (PARTITION BY repo, week)) AS rate_week
FROM judged
