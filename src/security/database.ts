import Database from 'better-sqlite3';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { initializeOrchestrationSchema } from '../orchestration/store.js';
import { initializeAutoArchiveSchema } from '../autoarchive/store.js';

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
    CREATE TABLE IF NOT EXISTS learning_observations (
      id TEXT PRIMARY KEY,
      repo_id TEXT NOT NULL,
      term TEXT NOT NULL,
      term_label TEXT NOT NULL,
      target_code TEXT NOT NULL,
      doc_key TEXT NOT NULL,
      content_hmac TEXT NOT NULL,
      source_id TEXT,
      origin TEXT NOT NULL,
      snapshot_commit TEXT NOT NULL,
      rationale TEXT NOT NULL DEFAULT '',
      proposed_by_model INTEGER NOT NULL DEFAULT 0,
      document_confirmed INTEGER NOT NULL DEFAULT 0,
      independent_evidence INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(repo_id, term, target_code, doc_key)
    );
    CREATE INDEX IF NOT EXISTS learning_observations_term ON learning_observations(repo_id, term, target_code);
    CREATE INDEX IF NOT EXISTS learning_observations_doc ON learning_observations(repo_id, doc_key);
    CREATE TABLE IF NOT EXISTS learning_suggestions (
      id TEXT PRIMARY KEY,
      repo_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      term TEXT NOT NULL,
      term_label TEXT NOT NULL,
      target_code TEXT NOT NULL,
      parent_code TEXT,
      rationale TEXT NOT NULL,
      sources TEXT NOT NULL DEFAULT '[]',
      proposed_by_model INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'offen',
      blocked INTEGER NOT NULL DEFAULT 0,
      commit_sha TEXT,
      decided_by TEXT,
      decided_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(repo_id, kind, term, target_code)
    );
    CREATE INDEX IF NOT EXISTS learning_suggestions_status ON learning_suggestions(repo_id, status);
    CREATE TABLE IF NOT EXISTS learning_commits (
      sha TEXT PRIMARY KEY,
      repo_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS learning_suggestion_commits (
      suggestion_id TEXT NOT NULL REFERENCES learning_suggestions(id) ON DELETE CASCADE,
      sha TEXT NOT NULL REFERENCES learning_commits(sha),
      PRIMARY KEY(suggestion_id, sha)
    );
    CREATE TABLE IF NOT EXISTS learning_state (
      repo_id TEXT PRIMARY KEY,
      last_error TEXT,
      last_batch_at TEXT
    );
    CREATE TABLE IF NOT EXISTS learning_conflict_resolutions (
      repo_id TEXT NOT NULL,
      term TEXT NOT NULL,
      target_code TEXT NOT NULL,
      decided_by TEXT NOT NULL,
      decided_at TEXT NOT NULL,
      begruendung TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(repo_id, term)
    );
    CREATE TABLE IF NOT EXISTS learning_audit (
      id TEXT PRIMARY KEY,
      repo_id TEXT NOT NULL,
      suggestion_id TEXT NOT NULL,
      actor TEXT NOT NULL,
      actor_type TEXT NOT NULL,
      aktion TEXT NOT NULL,
      begruendung TEXT NOT NULL DEFAULT '',
      vorher TEXT NOT NULL,
      nachher TEXT NOT NULL,
      commit_sha TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS learning_audit_suggestion ON learning_audit(suggestion_id, created_at);
  `);
  const observationColumns = database.pragma('table_info(learning_observations)') as Array<{
    name: string;
  }>;
  if (!observationColumns.some(({ name }) => name === 'content_hmac'))
    database.exec(
      "ALTER TABLE learning_observations ADD COLUMN content_hmac TEXT NOT NULL DEFAULT ''",
    );
  const syncJobColumns = database.pragma('table_info(sync_jobs)') as Array<{ name: string }>;
  if (!syncJobColumns.some(({ name }) => name === 'next_attempt_at'))
    database.exec('ALTER TABLE sync_jobs ADD COLUMN next_attempt_at TEXT');
  initializeOrchestrationSchema(database);
  initializeAutoArchiveSchema(database);
  return database;
}
