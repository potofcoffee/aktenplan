import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type {
  AutoArchiveAudit,
  AutoArchiveFehler,
  AutoArchiveJob,
  AutoArchiveStatus,
  AutoArchiveZweck,
  NeuerJob,
  ReviewEintrag,
} from './types.js';

interface JobRow {
  id: string;
  document_id: number;
  zweck: AutoArchiveZweck;
  status: AutoArchiveStatus;
  phase: string;
  attempts: number;
  max_attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  review_reason: string | null;
  snapshot_commit: string | null;
  code: string | null;
  snapshot_code_hash: string | null;
  acl_tag: string | null;
  acl_decision: AutoArchiveJob['aclDecision'];
  readback_ok: number;
  dry_run: number;
  temp_access: number;
  owned_tags: string;
  prompt_tokens: number;
  completion_tokens: number;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

interface ZaehlRow {
  status: string;
  anzahl: number;
}

function toJob(row: JobRow): AutoArchiveJob {
  let ownedTags: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.owned_tags);
    if (Array.isArray(parsed))
      ownedTags = parsed.filter((tag): tag is string => typeof tag === 'string');
  } catch {
    ownedTags = [];
  }
  return {
    id: row.id,
    documentId: row.document_id,
    zweck: row.zweck,
    status: row.status,
    phase: row.phase,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    nextAttemptAt: row.next_attempt_at,
    lastError: row.last_error,
    reviewReason: row.review_reason,
    snapshotCommit: row.snapshot_commit,
    code: row.code,
    codeHash: row.snapshot_code_hash,
    aclTag: row.acl_tag,
    aclDecision: row.acl_decision,
    readbackOk: row.readback_ok === 1,
    dryRun: row.dry_run === 1,
    tempAccess: row.temp_access === 1,
    ownedTags,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };
}

/** Dauerhafte Betriebsdaten ohne Dokumentinhalte, Namen oder Zugangsdaten. */
export function initializeAutoArchiveSchema(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS autoarchive_jobs (
      id TEXT PRIMARY KEY,
      document_id INTEGER NOT NULL,
      zweck TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'offen',
      phase TEXT NOT NULL DEFAULT '',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      next_attempt_at TEXT,
      last_error TEXT,
      review_reason TEXT,
      snapshot_commit TEXT,
      code TEXT,
      snapshot_code_hash TEXT,
      acl_tag TEXT,
      acl_decision TEXT NOT NULL DEFAULT 'ausstehend',
      readback_ok INTEGER NOT NULL DEFAULT 0,
      dry_run INTEGER NOT NULL DEFAULT 1,
      temp_access INTEGER NOT NULL DEFAULT 0,
      owned_tags TEXT NOT NULL DEFAULT '[]',
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      UNIQUE(document_id, zweck)
    );
    CREATE INDEX IF NOT EXISTS autoarchive_jobs_queue ON autoarchive_jobs(status, next_attempt_at, created_at);
    CREATE INDEX IF NOT EXISTS autoarchive_jobs_dokument ON autoarchive_jobs(document_id);
    CREATE TABLE IF NOT EXISTS autoarchive_review (
      id TEXT PRIMARY KEY,
      document_id INTEGER NOT NULL,
      job_id TEXT NOT NULL,
      grund TEXT NOT NULL,
      created_at TEXT NOT NULL,
      erledigt_at TEXT,
      UNIQUE(job_id, grund)
    );
    CREATE INDEX IF NOT EXISTS autoarchive_review_offen ON autoarchive_review(erledigt_at, created_at);
    CREATE TABLE IF NOT EXISTS autoarchive_audit (
      id TEXT PRIMARY KEY,
      at TEXT NOT NULL,
      actor TEXT NOT NULL,
      document_id INTEGER NOT NULL,
      aktion TEXT NOT NULL,
      detail TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS autoarchive_audit_dokument ON autoarchive_audit(document_id, at);
  `);
  const columns = database.pragma('table_info(autoarchive_jobs)') as Array<{ name: string }>;
  if (!columns.some((column) => column.name === 'snapshot_code_hash'))
    database.exec('ALTER TABLE autoarchive_jobs ADD COLUMN snapshot_code_hash TEXT');
}

/** Idempotent: ein Auftrag je Dokument und Zweck; Reklassifizierung wird neu aufgelegt. */
export function createJob(
  database: Database.Database,
  input: NeuerJob,
  maxAttempts: number,
): AutoArchiveJob {
  const now = new Date().toISOString();
  const id = randomUUID();
  const existing = getJobForDocument(database, input.documentId, input.zweck);
  if (existing) {
    if (
      input.zweck === 'reklassifizierung' &&
      ['abgeschlossen', 'fehlgeschlagen', 'pruefung', 'abgebrochen'].includes(existing.status)
    ) {
      database
        .prepare(
          `UPDATE autoarchive_jobs SET status='offen', phase='', attempts=0, next_attempt_at=NULL,
           last_error=NULL, review_reason=NULL, updated_at=?, finished_at=NULL WHERE id=?`,
        )
        .run(now, existing.id);
      return getJob(database, existing.id)!;
    }
    return existing;
  }
  database
    .prepare(
      `INSERT INTO autoarchive_jobs(id, document_id, zweck, max_attempts, dry_run, snapshot_commit,
       created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.documentId,
      input.zweck,
      maxAttempts,
      input.dryRun ? 1 : 0,
      input.snapshotCommit ?? null,
      now,
      now,
    );
  return getJob(database, id)!;
}

export function getJob(database: Database.Database, id: string): AutoArchiveJob | null {
  const row = database.prepare('SELECT * FROM autoarchive_jobs WHERE id=?').get(id) as
    JobRow | undefined;
  return row ? toJob(row) : null;
}

export function getJobForDocument(
  database: Database.Database,
  documentId: number,
  zweck: AutoArchiveZweck,
): AutoArchiveJob | null {
  const row = database
    .prepare('SELECT * FROM autoarchive_jobs WHERE document_id=? AND zweck=?')
    .get(documentId, zweck) as JobRow | undefined;
  return row ? toJob(row) : null;
}

export function listJobs(
  database: Database.Database,
  limit = 100,
  status?: AutoArchiveStatus,
): readonly AutoArchiveJob[] {
  const rows = (
    status
      ? database
          .prepare('SELECT * FROM autoarchive_jobs WHERE status=? ORDER BY created_at DESC LIMIT ?')
          .all(status, limit)
      : database
          .prepare('SELECT * FROM autoarchive_jobs ORDER BY created_at DESC LIMIT ?')
          .all(limit)
  ) as JobRow[];
  return rows.map(toJob);
}

/** Atomare Reservierung; verhindert doppelte Verarbeitung bei Parallelität. */
export function claimNext(database: Database.Database, now: Date): AutoArchiveJob | null {
  const stamp = now.toISOString();
  const claim = database.transaction((): AutoArchiveJob | null => {
    const row = database
      .prepare(
        `SELECT * FROM autoarchive_jobs
         WHERE status IN ('offen', 'fehlgeschlagen')
           AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
         ORDER BY CASE zweck WHEN 'eingang' THEN 0 WHEN 'test' THEN 1 ELSE 2 END, created_at
         LIMIT 1`,
      )
      .get(stamp) as JobRow | undefined;
    if (!row) return null;
    const updated = database
      .prepare(
        `UPDATE autoarchive_jobs SET status='in_arbeit', attempts=attempts+1, updated_at=?
         WHERE id=? AND status=?`,
      )
      .run(stamp, row.id, row.status);
    if (updated.changes !== 1) return null;
    return toJob({ ...row, status: 'in_arbeit', attempts: row.attempts + 1, updated_at: stamp });
  });
  return claim();
}

export interface JobPhase {
  readonly phase: string;
  readonly status?: AutoArchiveStatus;
  readonly code?: string | null;
  readonly codeHash?: string | null;
  readonly snapshotCommit?: string | null;
  readonly aclTag?: string | null;
  readonly aclDecision?: AutoArchiveJob['aclDecision'];
  readonly readbackOk?: boolean;
  readonly ownedTags?: readonly string[];
  readonly promptTokens?: number;
  readonly completionTokens?: number;
}

export function savePhase(database: Database.Database, id: string, phase: JobPhase): void {
  const now = new Date().toISOString();
  const current = getJob(database, id);
  if (!current) return;
  const values = {
    phase: phase.phase,
    status: phase.status ?? current.status,
    code: phase.code === undefined ? current.code : phase.code,
    codeHash: phase.codeHash === undefined ? current.codeHash : phase.codeHash,
    snapshotCommit:
      phase.snapshotCommit === undefined ? current.snapshotCommit : phase.snapshotCommit,
    aclTag: phase.aclTag === undefined ? current.aclTag : phase.aclTag,
    aclDecision: phase.aclDecision ?? current.aclDecision,
    readbackOk: (phase.readbackOk === undefined ? current.readbackOk : phase.readbackOk) ? 1 : 0,
    ownedTags: JSON.stringify(phase.ownedTags ? [...phase.ownedTags] : current.ownedTags),
    promptTokens: phase.promptTokens ?? current.promptTokens,
    completionTokens: phase.completionTokens ?? current.completionTokens,
    now,
    id,
  };
  database
    .prepare(
      `UPDATE autoarchive_jobs SET phase=@phase, status=@status, code=@code,
       snapshot_code_hash=@codeHash, snapshot_commit=@snapshotCommit, acl_tag=@aclTag,
       acl_decision=@aclDecision, readback_ok=@readbackOk, owned_tags=@ownedTags,
       prompt_tokens=@promptTokens, completion_tokens=@completionTokens, updated_at=@now WHERE id=@id`,
    )
    .run(values);
}

export function finishJob(
  database: Database.Database,
  id: string,
  status: AutoArchiveStatus,
  detail: { readonly code?: string | null; readonly fehler?: AutoArchiveFehler } = {},
): void {
  const now = new Date().toISOString();
  database
    .prepare(
      `UPDATE autoarchive_jobs SET status=?, code=COALESCE(?, code), last_error=?,
       review_reason=?, next_attempt_at=NULL, finished_at=?, updated_at=? WHERE id=?`,
    )
    .run(
      status,
      detail.code ?? null,
      detail.fehler ?? null,
      status === 'pruefung' ? (detail.fehler ?? null) : null,
      status === 'abgeschlossen' || status === 'pruefung' || status === 'abgebrochen' ? now : null,
      now,
      id,
    );
}

/** Setzt einen wiederaufnehmbaren Zustand mit begrenztem Backoff. */
export function scheduleRetry(
  database: Database.Database,
  id: string,
  fehler: AutoArchiveFehler,
  delayMs: number,
  now: Date,
): void {
  const next = new Date(now.getTime() + delayMs).toISOString();
  database
    .prepare(
      `UPDATE autoarchive_jobs SET status='fehlgeschlagen', last_error=?, next_attempt_at=?,
       updated_at=? WHERE id=?`,
    )
    .run(fehler, next, now.toISOString(), id);
}

export function addReview(
  database: Database.Database,
  documentId: number,
  jobId: string,
  grund: AutoArchiveFehler,
): void {
  database
    .prepare(
      `INSERT OR IGNORE INTO autoarchive_review(id, document_id, job_id, grund, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(randomUUID(), documentId, jobId, grund, new Date().toISOString());
}

export function listReview(
  database: Database.Database,
  limit = 100,
  nurOffen = true,
): readonly ReviewEintrag[] {
  const rows = database
    .prepare(
      `SELECT * FROM autoarchive_review ${nurOffen ? 'WHERE erledigt_at IS NULL' : ''}
       ORDER BY created_at DESC LIMIT ?`,
    )
    .all(limit) as Array<{
    id: string;
    document_id: number;
    job_id: string;
    grund: AutoArchiveFehler;
    created_at: string;
    erledigt_at: string | null;
  }>;
  return rows.map((row) => ({
    id: row.id,
    documentId: row.document_id,
    jobId: row.job_id,
    grund: row.grund,
    createdAt: row.created_at,
    erledigtAt: row.erledigt_at,
  }));
}

export function markReviewDone(database: Database.Database, id: string): void {
  database
    .prepare('UPDATE autoarchive_review SET erledigt_at=? WHERE id=? AND erledigt_at IS NULL')
    .run(new Date().toISOString(), id);
}

export function recordAudit(
  database: Database.Database,
  input: {
    readonly actor: string;
    readonly documentId: number;
    readonly aktion: string;
    readonly detail: string;
  },
): void {
  database
    .prepare(
      'INSERT INTO autoarchive_audit(id, at, actor, document_id, aktion, detail) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      randomUUID(),
      new Date().toISOString(),
      input.actor.slice(0, 64),
      input.documentId,
      input.aktion.slice(0, 64),
      input.detail.slice(0, 400),
    );
}

export function listAudit(
  database: Database.Database,
  documentId?: number,
  limit = 100,
): readonly AutoArchiveAudit[] {
  const rows = (
    documentId === undefined
      ? database.prepare('SELECT * FROM autoarchive_audit ORDER BY at DESC LIMIT ?').all(limit)
      : database
          .prepare('SELECT * FROM autoarchive_audit WHERE document_id=? ORDER BY at DESC LIMIT ?')
          .all(documentId, limit)
  ) as Array<{
    id: string;
    at: string;
    actor: string;
    document_id: number;
    aktion: string;
    detail: string;
  }>;
  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    actor: row.actor,
    documentId: row.document_id,
    aktion: row.aktion,
    detail: row.detail,
  }));
}

export function jobCounts(database: Database.Database): Readonly<Record<string, number>> {
  const rows = database
    .prepare('SELECT status, COUNT(*) AS anzahl FROM autoarchive_jobs GROUP BY status')
    .all() as ZaehlRow[];
  return Object.fromEntries(rows.map((row) => [row.status, row.anzahl]));
}

/** Nach Neustart werden reservierte Aufträge wiederaufgenommen; Readback schützt vor Doppeleffekten. */
export function recoverAutoArchive(database: Database.Database): number {
  return database
    .prepare("UPDATE autoarchive_jobs SET status='offen', updated_at=? WHERE status='in_arbeit'")
    .run(new Date().toISOString()).changes;
}

/** Dokumente, deren gespeicherter Snapshot nicht mehr dem aktiven entspricht. */
export function listStaleJobs(
  database: Database.Database,
  aktiverCommit: string,
  limit: number,
): readonly AutoArchiveJob[] {
  const rows = database
    .prepare(
      `SELECT * FROM autoarchive_jobs WHERE status='abgeschlossen' AND snapshot_commit IS NOT NULL
       AND snapshot_commit <> ? ORDER BY finished_at DESC LIMIT ?`,
    )
    .all(aktiverCommit, limit) as JobRow[];
  return rows.map(toJob);
}
