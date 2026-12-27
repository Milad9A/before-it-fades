// The app creates and updates its own tables. To change them, add a new list at the end;
// never edit a list that has already been deployed.

export const TEXT_MIGRATIONS = [
  [
    `CREATE TABLE credentials (
      id TEXT PRIMARY KEY, public_key TEXT NOT NULL, counter INTEGER NOT NULL,
      transports TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE used_setup_codes (hash TEXT PRIMARY KEY, used_at INTEGER NOT NULL)`,
    `CREATE TABLE challenges (challenge TEXT PRIMARY KEY, purpose TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)`,
    `CREATE TABLE dreams (
      id TEXT PRIMARY KEY, recorded_at INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
      status TEXT NOT NULL, status_at INTEGER NOT NULL,
      transcript TEXT, language TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
      audio_type TEXT NOT NULL, audio_bytes INTEGER NOT NULL)`,
    `CREATE INDEX dreams_by_date ON dreams (recorded_at DESC)`,
  ],
  [
    `ALTER TABLE dreams ADD COLUMN title TEXT`,
    // From here on, attempts are counted per step. Dreams that already have a text get their tags next.
    `UPDATE dreams SET attempts = 0 WHERE status = 'transcribed'`,
    `CREATE TABLE labels (
      id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, UNIQUE (kind, name))`,
    `CREATE TABLE dream_labels (
      dream_id TEXT NOT NULL REFERENCES dreams (id) ON DELETE CASCADE,
      label_id INTEGER NOT NULL REFERENCES labels (id) ON DELETE CASCADE,
      PRIMARY KEY (dream_id, label_id))`,
    `CREATE INDEX dream_labels_by_label ON dream_labels (label_id)`,
  ],
  [
    `ALTER TABLE dreams ADD COLUMN starred INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE dreams ADD COLUMN vividness INTEGER`,
    `ALTER TABLE dreams ADD COLUMN lucid INTEGER NOT NULL DEFAULT 0`,
    // kept, temporary (deleted once the text is there) or deleted
    `ALTER TABLE dreams ADD COLUMN audio TEXT NOT NULL DEFAULT 'kept'`,
    `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  ],
  [`ALTER TABLE sessions ADD COLUMN credential_id TEXT`], // unknown for logins from before
  [
    `CREATE TABLE recaps (
      month TEXT PRIMARY KEY, from_at INTEGER NOT NULL, to_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
      dreams INTEGER NOT NULL, text TEXT NOT NULL, strangest_id TEXT NOT NULL, why TEXT NOT NULL)`,
  ],
  [
    `ALTER TABLE dreams ADD COLUMN picture_bytes INTEGER NOT NULL DEFAULT 0`,
    `CREATE TABLE dream_vectors (
      dream_id TEXT PRIMARY KEY REFERENCES dreams (id) ON DELETE CASCADE, vector TEXT NOT NULL)`,
  ],
  [
    // The one account. Email, salt and hash are empty until there is a password.
    `CREATE TABLE account (
      id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL DEFAULT '', picture TEXT NOT NULL DEFAULT 'owl',
      email TEXT, salt TEXT, hash TEXT)`,
    `INSERT INTO account (id) VALUES (1)`,
    `CREATE TABLE login_attempts (address TEXT NOT NULL, at INTEGER NOT NULL)`,
  ],
  [
    `CREATE TABLE push_key (id INTEGER PRIMARY KEY CHECK (id = 1), public_key TEXT NOT NULL, private_key TEXT NOT NULL)`,
    // One for each device that wants a reminder. The endpoint is its address at the push service.
    `CREATE TABLE reminders (
      endpoint TEXT PRIMARY KEY, app TEXT NOT NULL, time TEXT NOT NULL, time_zone TEXT NOT NULL, last_day TEXT)`,
  ],
  [`ALTER TABLE dreams ADD COLUMN example INTEGER NOT NULL DEFAULT 0`],
  [
    // From here on everybody has their own account, and everything belongs to one. What was there before belongs
    // to number 1. Numbers are never used twice, so nothing of a deleted account can turn up in a new one.
    `CREATE TABLE accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '', picture TEXT NOT NULL DEFAULT 'owl', email TEXT UNIQUE, salt TEXT, hash TEXT,
      passkey_user TEXT NOT NULL, keep_recordings INTEGER NOT NULL DEFAULT 1)`,
    `INSERT INTO accounts (id, created_at, name, picture, email, salt, hash, passkey_user, keep_recordings)
     SELECT 1, unixepoch() * 1000, name, picture, email, salt, hash, 'owner',
       NOT EXISTS (SELECT 1 FROM settings WHERE key = 'keep_recordings' AND value = 'no') FROM account`,
    `DROP TABLE account`,
    `DELETE FROM settings`, // now for the whole app

    `ALTER TABLE credentials ADD COLUMN account_id INTEGER`,
    `UPDATE credentials SET account_id = 1`,
    `ALTER TABLE sessions ADD COLUMN account_id INTEGER`,
    `UPDATE sessions SET account_id = 1`,
    `ALTER TABLE challenges ADD COLUMN account_id INTEGER`,

    // Without a default: a dream that nobody was named for is shown to nobody.
    `ALTER TABLE dreams ADD COLUMN account_id INTEGER`,
    `UPDATE dreams SET account_id = 1`,
    `DROP INDEX dreams_by_date`,
    `CREATE INDEX dreams_by_account ON dreams (account_id, recorded_at DESC)`,
    // For adding up the storage. The free plan counts every row that is read, so it skips dreams that are only text.
    `CREATE INDEX dreams_with_media ON dreams (account_id) WHERE audio != 'deleted' OR picture_bytes > 0`,

    // The links go before the labels: deleting a label deletes its links as well.
    `CREATE TABLE new_labels (
      id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE,
      UNIQUE (account_id, kind, name))`,
    `INSERT INTO new_labels (id, account_id, kind, name) SELECT id, 1, kind, name FROM labels`,
    `CREATE TABLE new_dream_labels (
      dream_id TEXT NOT NULL REFERENCES dreams (id) ON DELETE CASCADE,
      label_id INTEGER NOT NULL REFERENCES new_labels (id) ON DELETE CASCADE,
      PRIMARY KEY (dream_id, label_id))`,
    `INSERT INTO new_dream_labels (dream_id, label_id) SELECT dream_id, label_id FROM dream_labels`,
    `DROP TABLE dream_labels`,
    `DROP TABLE labels`,
    `ALTER TABLE new_labels RENAME TO labels`,
    `ALTER TABLE new_dream_labels RENAME TO dream_labels`,
    `CREATE INDEX dream_labels_by_label ON dream_labels (label_id)`,

    `CREATE TABLE new_recaps (
      account_id INTEGER NOT NULL, month TEXT NOT NULL, from_at INTEGER NOT NULL, to_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL, dreams INTEGER NOT NULL, text TEXT NOT NULL, strangest_id TEXT NOT NULL,
      why TEXT NOT NULL, PRIMARY KEY (account_id, month))`,
    `INSERT INTO new_recaps SELECT 1, month, from_at, to_at, created_at, dreams, text, strangest_id, why FROM recaps`,
    `DROP TABLE recaps`,
    `ALTER TABLE new_recaps RENAME TO recaps`,

    // With the next time in it, so that looking for the ones that are due stays quick.
    `CREATE TABLE new_reminders (
      endpoint TEXT PRIMARY KEY, account_id INTEGER NOT NULL, app TEXT NOT NULL, time TEXT NOT NULL,
      time_zone TEXT NOT NULL, next_at INTEGER NOT NULL)`,
    `INSERT INTO new_reminders SELECT endpoint, 1, app, time, time_zone, 0 FROM reminders`,
    `DROP TABLE reminders`,
    `ALTER TABLE new_reminders RENAME TO reminders`,
    `CREATE INDEX reminders_by_time ON reminders (next_at)`,

    `DROP TABLE login_attempts`,
    `CREATE TABLE attempts (kind TEXT NOT NULL, who TEXT NOT NULL, at INTEGER NOT NULL)`,
    `CREATE INDEX attempts_by_who ON attempts (kind, who, at)`,
    `CREATE INDEX attempts_by_time ON attempts (at)`,
    `CREATE TABLE ai_usage (
      day TEXT NOT NULL, account_id INTEGER NOT NULL, neurons INTEGER NOT NULL, PRIMARY KEY (day, account_id))`,
  ],
  [
    // An account is private while this is empty.
    `ALTER TABLE accounts ADD COLUMN public_since INTEGER`,
    // 1 if others may read it, 0 if its account said no, and empty if nobody was ever asked, which also means no.
    `ALTER TABLE dreams ADD COLUMN public INTEGER`,
    `CREATE INDEX public_dreams ON dreams (recorded_at DESC) WHERE public = 1`,
    // No account is special any more: nobody can close the app, and the setup code is gone.
    `DROP TABLE settings`,
    `DROP TABLE used_setup_codes`,
  ],
  [
    // Always in lower case. Empty until somebody chooses one.
    `ALTER TABLE accounts ADD COLUMN username TEXT`,
    `CREATE UNIQUE INDEX accounts_by_username ON accounts (username)`,
    `CREATE TABLE follows (
      follower_id INTEGER NOT NULL, followed_id INTEGER NOT NULL, PRIMARY KEY (follower_id, followed_id)) WITHOUT ROWID`,
    `CREATE INDEX follows_by_followed ON follows (followed_id)`,
  ],
];

export const RECORDINGS_MIGRATIONS = [
  [
    // Audio is kept as base64 text: D1 turns binary values into arrays of numbers,
    // which costs more CPU than the free plan allows per request.
    `CREATE TABLE recording_parts (
      dream_id TEXT NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (dream_id, part))`,
  ],
  [`CREATE TABLE pictures (dream_id TEXT PRIMARY KEY, data TEXT NOT NULL)`], // base64 text as well
];

let ready = false;

export async function ensureSchema(env: Env): Promise<void> {
  if (ready) return;
  await Promise.all([migrate(env.TEXT_DB, TEXT_MIGRATIONS), migrate(env.RECORDINGS_DB, RECORDINGS_MIGRATIONS)]);
  ready = true;
}

async function migrate(db: D1Database, migrations: string[][]): Promise<void> {
  await db.prepare("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)").run();
  for (let next = (await currentVersion(db)) + 1; next <= migrations.length; next++) {
    try {
      // A batch is one transaction: if two requests race, the second one fails as a whole.
      await db.batch([
        db.prepare("INSERT INTO schema_migrations (version) VALUES (?)").bind(next),
        ...(migrations[next - 1] ?? []).map((sql) => db.prepare(sql)),
      ]);
    } catch (error) {
      if ((await currentVersion(db)) < next) throw error;
    }
  }
}

async function currentVersion(db: D1Database): Promise<number> {
  return (await db.prepare("SELECT MAX(version) AS version FROM schema_migrations").first<number>("version")) ?? 0;
}
