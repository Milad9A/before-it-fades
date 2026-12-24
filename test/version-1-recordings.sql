-- The tables of the first version, as they were deployed. Don't change them.
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);
INSERT INTO schema_migrations (version) VALUES (1);
CREATE TABLE recording_parts (
  dream_id TEXT NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (dream_id, part));
