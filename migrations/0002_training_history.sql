CREATE TABLE training_history (
  client_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (client_id, position)
);

CREATE TABLE history_migration_snapshot (data TEXT NOT NULL);
INSERT INTO history_migration_snapshot
SELECT group_concat(data, '') FROM (SELECT data FROM workspace_parts ORDER BY part);

INSERT INTO training_history (client_id, position, data)
SELECT json_extract(client.value, '$.id'), week.key, week.value
FROM history_migration_snapshot,
     json_each(data, '$.clients') AS client,
     json_each(client.value, '$.history') AS week;

UPDATE history_migration_snapshot
SET data = json_set(data, '$.clients', json((
  SELECT json_group_array(json_set(value, '$.lastArchivedAt',
    COALESCE(json_extract(value, '$.history[0].archivedAt'), json_extract(value, '$.lastArchivedAt')),
    '$.history', json('[]')))
  FROM json_each(history_migration_snapshot.data, '$.clients')
)));

DELETE FROM workspace_parts;
INSERT INTO workspace_parts (part, data)
WITH RECURSIVE parts(part, offset, total) AS (
  SELECT 0, 1, length(data) FROM history_migration_snapshot
  UNION ALL
  SELECT part + 1, offset + 24000, total FROM parts WHERE offset + 24000 <= total
)
SELECT part, substr(data, offset, 24000) FROM parts CROSS JOIN history_migration_snapshot;

UPDATE workspace SET revision = revision + 1 WHERE id = 1;
DROP TABLE history_migration_snapshot;
