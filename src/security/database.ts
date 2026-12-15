import Database from 'better-sqlite3';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function openDatabase(dataDirectory: string): Promise<Database.Database> {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const database = new Database(path.join(dataDirectory, 'betrieb.sqlite'));
  database.pragma('journal_mode = WAL');
  database.pragma('foreign_keys = ON');
  database.pragma('secure_delete = ON');
  database.exec(`
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, revoked_at TEXT);
    CREATE TABLE IF NOT EXISTS credentials (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL, device_type TEXT NOT NULL DEFAULT 'singleDevice', backed_up INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, revoked_at TEXT);
    CREATE TABLE IF NOT EXISTS webauthn_challenges (id_hash TEXT PRIMARY KEY, purpose TEXT NOT NULL, challenge TEXT NOT NULL, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, invitation_hash TEXT, display_name TEXT, expires_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS invitations (token_hash TEXT PRIMARY KEY, created_by TEXT, expires_at TEXT NOT NULL, used_at TEXT, is_admin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS oauth_clients (client_id TEXT PRIMARY KEY, metadata TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT);
    CREATE TABLE IF NOT EXISTS oauth_grants (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), client_id TEXT NOT NULL, scopes TEXT NOT NULL, resource TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT);
    CREATE TABLE IF NOT EXISTS oidc_artifacts (model TEXT NOT NULL, id_hash TEXT NOT NULL, payload TEXT NOT NULL, expires_at INTEGER, uid_hash TEXT, user_code_hash TEXT, grant_id TEXT, consumed_at INTEGER, PRIMARY KEY(model, id_hash));
    CREATE INDEX IF NOT EXISTS oidc_artifacts_uid ON oidc_artifacts(model, uid_hash);
    CREATE INDEX IF NOT EXISTS oidc_artifacts_user_code ON oidc_artifacts(model, user_code_hash);
    CREATE INDEX IF NOT EXISTS oidc_artifacts_grant ON oidc_artifacts(grant_id);
    CREATE TABLE IF NOT EXISTS sync_jobs (delivery_id TEXT PRIMARY KEY, requested_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_attempt_at TEXT);
    CREATE TABLE IF NOT EXISTS sync_lock (id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT, lease_until INTEGER NOT NULL DEFAULT 0);
    INSERT OR IGNORE INTO sync_lock(id, owner, lease_until) VALUES (1, NULL, 0);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS sync_jobs_status ON sync_jobs(status, requested_at);
  `);
  const syncJobColumns = database.pragma('table_info(sync_jobs)') as Array<{ name: string }>;
  if (!syncJobColumns.some(({ name }) => name === 'next_attempt_at'))
    database.exec('ALTER TABLE sync_jobs ADD COLUMN next_attempt_at TEXT');
  return database;
}
