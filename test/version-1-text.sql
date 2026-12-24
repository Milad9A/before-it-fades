-- The tables of the first version, as they were deployed. Don't change them.
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);
INSERT INTO schema_migrations (version) VALUES (1);
CREATE TABLE credentials (
  id TEXT PRIMARY KEY, public_key TEXT NOT NULL, counter INTEGER NOT NULL,
  transports TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE used_setup_codes (hash TEXT PRIMARY KEY, used_at INTEGER NOT NULL);
CREATE TABLE challenges (challenge TEXT PRIMARY KEY, purpose TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE TABLE dreams (
  id TEXT PRIMARY KEY, recorded_at INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
  status TEXT NOT NULL, status_at INTEGER NOT NULL,
  transcript TEXT, language TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  audio_type TEXT NOT NULL, audio_bytes INTEGER NOT NULL);
CREATE INDEX dreams_by_date ON dreams (recorded_at DESC);
