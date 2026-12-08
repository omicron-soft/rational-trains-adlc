-- One row per owner's message (#1939): its read receipt where the station has it, whatever the two hosts' clocks say, else the message.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.owner_messages_latest` AS
SELECT * EXCEPT (rn) REPLACE (COALESCE(repo, '{{repo}}') AS repo)
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY COALESCE(repo, '{{repo}}'), message_id ORDER BY read_at IS NULL, recorded_at DESC) AS rn
  FROM `{{project}}.{{dataset}}.owner_messages`
)
WHERE rn = 1
