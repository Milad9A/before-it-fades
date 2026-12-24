// The app creates and updates its own tables. To change them, add a new list at the end;
// never edit a list that has already been deployed.

const TEXT_MIGRATIONS = [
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
];

const RECORDINGS_MIGRATIONS = [
  [
    // Audio is kept as base64 text: D1 turns binary values into arrays of numbers,
    // which costs more CPU than the free plan allows per request.
    `CREATE TABLE recording_parts (
      dream_id TEXT NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (dream_id, part))`,
  ],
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
