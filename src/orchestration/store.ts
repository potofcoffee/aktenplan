import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { FilingAction, Job, JobStatus, CreateJobInput, AuditEntry } from './types.js';

interface JobRow {
  id: string;
  source_kind: Job['reference']['kind'];
  source_id: string;
  object_id: string;
  purpose: Job['purpose'];
  profile: Job['profile'];
  strategy: Job['strategy'];
  priority: number;
  dry_run: number;
  approved_by: string | null;
  requested_by: string;
  snapshot_commit: string | null;
  status: JobStatus;
  attempts: number;
  max_attempts: number;
  checkpoint: string | null;
  cancel_requested: number;
  next_attempt_at: string | null;
  last_error: string | null;
  classification_code: string | null;
  review_reason: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  kosten_euro: number;
  fortschritt: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

interface CountRow {
  count: number;
}

interface IdRow {
  id: string;
}

function toJob(row: JobRow): Job {
  return {
    id: row.id,
    reference: { kind: row.source_kind, sourceId: row.source_id, objectId: row.object_id },
    purpose: row.purpose,
    profile: row.profile,
    strategy: row.strategy,
    priority: row.priority,
    dryRun: row.dry_run === 1,
    approvedBy: row.approved_by,
    requestedBy: row.requested_by,
    snapshotCommit: row.snapshot_commit,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    checkpoint: row.checkpoint,
    cancelRequested: row.cancel_requested === 1,
    nextAttemptAt: row.next_attempt_at,
    lastError: row.last_error,
    classificationCode: row.classification_code,
    reviewReason: row.review_reason,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    costEuro: row.kosten_euro,
    progress: row.fortschritt,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };
}

/** Dauerhafte Betriebsdaten ohne Inhalte oder Zugangsdaten. */
export function initializeOrchestrationSchema(database: Database.Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS orchestration_jobs (
      id TEXT PRIMARY KEY,
      source_kind TEXT NOT NULL,
      source_id TEXT NOT NULL,
      object_id TEXT NOT NULL,
      purpose TEXT NOT NULL,
      profile TEXT NOT NULL,
      strategy TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 0,
      dry_run INTEGER NOT NULL DEFAULT 1,
      approved_by TEXT,
      requested_by TEXT NOT NULL,
      snapshot_commit TEXT,
      status TEXT NOT NULL DEFAULT 'offen',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      checkpoint TEXT,
      cancel_requested INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT,
      last_error TEXT,
      classification_code TEXT,
      review_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      finished_at TEXT,
      UNIQUE(source_kind, source_id, object_id, purpose)
    );
    CREATE INDEX IF NOT EXISTS orchestration_jobs_queue
      ON orchestration_jobs(status, priority DESC, created_at);
    CREATE TABLE IF NOT EXISTS orchestration_actions (
      job_id TEXT NOT NULL REFERENCES orchestration_jobs(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      type TEXT NOT NULL,
      target TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'geplant',
      PRIMARY KEY(job_id, seq)
    );
    CREATE TABLE IF NOT EXISTS orchestration_audit (
      id TEXT PRIMARY KEY,
      at TEXT NOT NULL,
      actor TEXT NOT NULL,
      job_id TEXT,
      event TEXT NOT NULL,
      detail TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS orchestration_audit_job ON orchestration_audit(job_id, at);
    CREATE TABLE IF NOT EXISTS orchestration_usage (
      job_id TEXT NOT NULL REFERENCES orchestration_jobs(id) ON DELETE CASCADE,
      at TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      kosten_euro REAL NOT NULL DEFAULT 0,
      PRIMARY KEY(job_id, at)
    );
    CREATE TABLE IF NOT EXISTS orchestration_credentials (
      id TEXT PRIMARY KEY,
      wert TEXT NOT NULL,
      aktualisiert_am TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orchestration_mail_state (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      nachricht_id TEXT NOT NULL,
      uid TEXT,
      uidvalidity TEXT,
      zustand TEXT NOT NULL,
      aktenzeichen TEXT,
      aktualisiert_am TEXT NOT NULL,
      UNIQUE(source_id, nachricht_id)
    );
    CREATE INDEX IF NOT EXISTS orchestration_mail_state_source
      ON orchestration_mail_state(source_id, zustand);
    CREATE TABLE IF NOT EXISTS orchestration_mailboxes (
      id TEXT PRIMARY KEY,
      typ TEXT NOT NULL,
      anzeige_name TEXT NOT NULL,
      aktiv INTEGER NOT NULL DEFAULT 1,
      konfiguration TEXT NOT NULL,
      aktualisiert_am TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orchestration_index (
      id TEXT PRIMARY KEY,
      source_kind TEXT NOT NULL,
      source_id TEXT NOT NULL,
      object_id TEXT NOT NULL,
      code TEXT NOT NULL,
      titel TEXT NOT NULL,
      datum TEXT,
      acl_tag TEXT,
      eingeschraenkt INTEGER NOT NULL DEFAULT 0,
      link TEXT NOT NULL DEFAULT '',
      hash TEXT NOT NULL DEFAULT '',
      aktualisiert_am TEXT NOT NULL,
      UNIQUE(source_kind, source_id, object_id)
    );
    CREATE INDEX IF NOT EXISTS orchestration_index_code ON orchestration_index(code);
    CREATE TABLE IF NOT EXISTS orchestration_imports (
      hash TEXT PRIMARY KEY,
      at TEXT NOT NULL
    );
  `);
  const jobColumns = database.pragma('table_info(orchestration_jobs)') as Array<{ name: string }>;
  const jobColumnSql: Record<string, string> = {
    prompt_tokens: 'INTEGER NOT NULL DEFAULT 0',
    completion_tokens: 'INTEGER NOT NULL DEFAULT 0',
    kosten_euro: 'REAL NOT NULL DEFAULT 0',
    fortschritt: "TEXT NOT NULL DEFAULT ''",
  };
  for (const [column, definition] of Object.entries(jobColumnSql))
    if (!jobColumns.some(({ name }) => name === column))
      database.exec(`ALTER TABLE orchestration_jobs ADD COLUMN ${column} ${definition}`);
}

export function recordAudit(
  database: Database.Database,
  input: {
    readonly actor: string;
    readonly event: string;
    readonly detail: string;
    readonly jobId?: string | undefined;
  },
): void {
  database
    .prepare(
      'INSERT INTO orchestration_audit(id, at, actor, job_id, event, detail) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      randomUUID(),
      new Date().toISOString(),
      input.actor,
      input.jobId ?? null,
      input.event,
      input.detail,
    );
}

/** Idempotent: dieselbe Quellreferenz und derselbe Zweck erzeugen höchstens einen Auftrag. */
export function createJob(
  database: Database.Database,
  input: CreateJobInput,
): { readonly id: string; readonly created: boolean } {
  const at = new Date().toISOString();
  const id = randomUUID();
  const priority = input.purpose === 'eingang' ? 100 : 0;
  const result = database
    .prepare(
      `INSERT OR IGNORE INTO orchestration_jobs(
        id, source_kind, source_id, object_id, purpose, profile, strategy, priority, dry_run,
        approved_by, requested_by, snapshot_commit, status, max_attempts, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'offen', ?, ?, ?)`,
    )
    .run(
      id,
      input.reference.kind,
      input.reference.sourceId,
      input.reference.objectId,
      input.purpose,
      input.profile,
      input.strategy,
      priority,
      input.dryRun ? 1 : 0,
      input.approvedBy,
      input.requestedBy,
      input.snapshotCommit,
      input.maxAttempts ?? 3,
      at,
      at,
    );
  if (result.changes === 0) {
    const existing = database
      .prepare(
        `SELECT id FROM orchestration_jobs WHERE source_kind=? AND source_id=? AND object_id=? AND purpose=?`,
      )
      .get(
        input.reference.kind,
        input.reference.sourceId,
        input.reference.objectId,
        input.purpose,
      ) as IdRow | undefined;
    if (!existing) throw new Error('Auftrag konnte nicht ermittelt werden.');
    return { id: existing.id, created: false };
  }
  recordAudit(database, {
    actor: input.requestedBy,
    jobId: id,
    event: 'auftrag.erstellt',
    detail: `${input.purpose}:${input.reference.kind}:${input.reference.sourceId}`,
  });
  return { id, created: true };
}

export function getJob(database: Database.Database, id: string): Job | null {
  const row = database.prepare('SELECT * FROM orchestration_jobs WHERE id=?').get(id) as
    JobRow | undefined;
  return row ? toJob(row) : null;
}

export function listJobs(
  database: Database.Database,
  limit = 100,
  status?: JobStatus,
): readonly Job[] {
  const rows = (
    status
      ? database
          .prepare(
            'SELECT * FROM orchestration_jobs WHERE status=? ORDER BY priority DESC, created_at ASC LIMIT ?',
          )
          .all(status, limit)
      : database
          .prepare(
            'SELECT * FROM orchestration_jobs ORDER BY priority DESC, created_at ASC LIMIT ?',
          )
          .all(limit)
  ) as JobRow[];
  return rows.map(toJob);
}

function claimNext(database: Database.Database): Job | null {
  const now = new Date().toISOString();
  const row = database
    .prepare(
      `SELECT id FROM orchestration_jobs
       WHERE status='offen' AND cancel_requested=0
         AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
       ORDER BY priority DESC, created_at ASC LIMIT 1`,
    )
    .get(now) as IdRow | undefined;
  if (!row) return null;
  database
    .prepare(
      "UPDATE orchestration_jobs SET status='laufend', attempts=attempts+1, updated_at=? WHERE id=? AND status='offen'",
    )
    .run(now, row.id);
  return getJob(database, row.id);
}

/** Atomisches Reservieren des nächsten fälligen Auftrags; laufende Archivpflege hat Vorrang. */
export function claimNextJob(database: Database.Database): Job | null {
  return database.transaction(() => claimNext(database))();
}

export function saveCheckpoint(database: Database.Database, id: string, checkpoint: string): void {
  database
    .prepare('UPDATE orchestration_jobs SET checkpoint=?, updated_at=? WHERE id=? AND status=?')
    .run(checkpoint, new Date().toISOString(), id, 'laufend');
}

export function setProgress(database: Database.Database, id: string, progress: string): void {
  database
    .prepare('UPDATE orchestration_jobs SET fortschritt=?, updated_at=? WHERE id=? AND status=?')
    .run(progress.slice(0, 120), new Date().toISOString(), id, 'laufend');
}

export function finishJob(
  database: Database.Database,
  id: string,
  outcome: {
    readonly status: 'erledigt' | 'pruefung' | 'abgebrochen';
    readonly code?: string | null | undefined;
    readonly reason?: string | null | undefined;
  },
): boolean {
  const at = new Date().toISOString();
  const result = database
    .prepare(
      `UPDATE orchestration_jobs SET status=?, classification_code=?, review_reason=?,
       finished_at=?, updated_at=? WHERE id=? AND status='laufend'`,
    )
    .run(outcome.status, outcome.code ?? null, outcome.reason ?? null, at, at, id);
  if (result.changes === 1)
    recordAudit(database, {
      actor: 'worker',
      jobId: id,
      event: `auftrag.${outcome.status}`,
      detail: outcome.code ?? outcome.status,
    });
  return result.changes === 1;
}

/**Retry mit exponentiellem Backoff, höchstens eine Stunde, danach endgültig fehlgeschlagen. */
export function failJob(database: Database.Database, id: string, message: string): void {
  const job = getJob(database, id);
  if (!job) return;
  const at = new Date().toISOString();
  if (job.attempts >= job.maxAttempts) {
    database
      .prepare(
        `UPDATE orchestration_jobs SET status='fehlgeschlagen', last_error=?, finished_at=?, updated_at=?
         WHERE id=? AND status='laufend'`,
      )
      .run(message, at, at, id);
    recordAudit(database, {
      actor: 'worker',
      jobId: id,
      event: 'auftrag.fehlgeschlagen',
      detail: `versuche=${job.attempts}`,
    });
    return;
  }
  const delaySeconds = Math.min(60 * 2 ** Math.max(0, job.attempts - 1), 3600);
  database
    .prepare(
      `UPDATE orchestration_jobs SET status='offen', last_error=?, next_attempt_at=?, updated_at=?
       WHERE id=? AND status='laufend'`,
    )
    .run(message, new Date(Date.now() + delaySeconds * 1000).toISOString(), at, id);
  recordAudit(database, {
    actor: 'worker',
    jobId: id,
    event: 'auftrag.wiederholt',
    detail: `versuche=${job.attempts}`,
  });
}

export function pauseJob(database: Database.Database, id: string, actor: string): boolean {
  const result = database
    .prepare(
      `UPDATE orchestration_jobs SET status='pausiert', cancel_requested=1, updated_at=?
       WHERE id=? AND status IN ('offen','laufend','pruefung')`,
    )
    .run(new Date().toISOString(), id);
  if (result.changes === 1)
    recordAudit(database, { actor, jobId: id, event: 'auftrag.pausiert', detail: 'pausiert' });
  return result.changes === 1;
}

export function resumeJob(database: Database.Database, id: string, actor: string): boolean {
  const result = database
    .prepare(
      `UPDATE orchestration_jobs SET status='offen', cancel_requested=0, next_attempt_at=NULL,
       updated_at=? WHERE id=? AND status='pausiert'`,
    )
    .run(new Date().toISOString(), id);
  if (result.changes === 1)
    recordAudit(database, { actor, jobId: id, event: 'auftrag.fortgesetzt', detail: 'offen' });
  return result.changes === 1;
}

export function cancelJob(database: Database.Database, id: string, actor: string): boolean {
  const result = database
    .prepare(
      `UPDATE orchestration_jobs SET cancel_requested=1,
       status=CASE WHEN status='laufend' THEN status ELSE 'abgebrochen' END,
       finished_at=CASE WHEN status='laufend' THEN NULL ELSE ? END,
       updated_at=? WHERE id=? AND status NOT IN ('erledigt','abgebrochen','fehlgeschlagen')`,
    )
    .run(new Date().toISOString(), new Date().toISOString(), id);
  if (result.changes === 1)
    recordAudit(database, {
      actor,
      jobId: id,
      event: 'auftrag.abgebrochen',
      detail: 'abgebrochen',
    });
  return result.changes === 1;
}

/** Nach einem Neustart werden reservierte Aufträge erneut zur Verarbeitung vorgemerkt. */
export function recoverOrchestrationJobs(database: Database.Database): number {
  const rows = database
    .prepare("SELECT id FROM orchestration_jobs WHERE status='laufend'")
    .all() as IdRow[];
  if (rows.length === 0) return 0;
  const at = new Date().toISOString();
  database
    .prepare(
      "UPDATE orchestration_jobs SET status='offen', cancel_requested=0, next_attempt_at=?, updated_at=? WHERE status='laufend'",
    )
    .run(at, at);
  for (const row of rows)
    recordAudit(database, {
      actor: 'system',
      jobId: row.id,
      event: 'auftrag.wiederaufgenommen',
      detail: 'neustart',
    });
  return rows.length;
}

export interface StoredAction {
  readonly seq: number;
  readonly type: string;
  readonly target: string;
  readonly payload: string;
  readonly status: string;
}

export function saveActions(
  database: Database.Database,
  jobId: string,
  actions: readonly FilingAction[],
): void {
  database.transaction(() => {
    database.prepare('DELETE FROM orchestration_actions WHERE job_id=?').run(jobId);
    const insert = database.prepare(
      'INSERT INTO orchestration_actions(job_id, seq, type, target, payload, status) VALUES (?, ?, ?, ?, ?, ?)',
    );
    actions.forEach((action, index) => {
      const target =
        action.type === 'paperless.assign'
          ? action.code
          : action.type === 'file.file'
            ? action.path.join('/')
            : action.type === 'gmail.label'
              ? action.labelNames.join('/')
              : action.type === 'imap.move'
                ? action.path.join('/')
                : action.hash.slice(0, 16);
      insert.run(jobId, index, action.type, target, JSON.stringify(action), 'geplant');
    });
  })();
}

export function listActions(database: Database.Database, jobId: string): readonly StoredAction[] {
  return database
    .prepare(
      'SELECT seq, type, target, payload, status FROM orchestration_actions WHERE job_id=? ORDER BY seq',
    )
    .all(jobId) as StoredAction[];
}

export function markAction(
  database: Database.Database,
  jobId: string,
  seq: number,
  status: 'ausgefuehrt' | 'uebersprungen' | 'fehlgeschlagen',
): void {
  database
    .prepare('UPDATE orchestration_actions SET status=? WHERE job_id=? AND seq=?')
    .run(status, jobId, seq);
}

export function listAudit(
  database: Database.Database,
  jobId: string,
  limit = 100,
): readonly AuditEntry[] {
  const rows = database
    .prepare(
      'SELECT id, at, actor, job_id, event, detail FROM orchestration_audit WHERE job_id=? ORDER BY at DESC LIMIT ?',
    )
    .all(jobId, limit) as Array<{
    id: string;
    at: string;
    actor: string;
    job_id: string | null;
    event: string;
    detail: string;
  }>;
  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    actor: row.actor,
    jobId: row.job_id,
    event: row.event,
    detail: row.detail,
  }));
}

export function jobCounts(database: Database.Database): Readonly<Record<JobStatus, number>> {
  const rows = database
    .prepare('SELECT status, count(*) AS count FROM orchestration_jobs GROUP BY status')
    .all() as Array<{ status: JobStatus; count: number }>;
  const result = Object.fromEntries(
    (
      [
        'offen',
        'laufend',
        'pausiert',
        'pruefung',
        'erledigt',
        'fehlgeschlagen',
        'abgebrochen',
      ] as const
    ).map((status) => [status, 0]),
  ) as Record<JobStatus, number>;
  for (const row of rows) result[row.status] = row.count;
  return result;
}

export function countAllJobs(database: Database.Database): number {
  return (database.prepare('SELECT count(*) AS count FROM orchestration_jobs').get() as CountRow)
    .count;
}

/** Kosten und Tokenverbrauch eines Laufs; Schätzwerte, keine Rechnungsdaten. */
export function recordUsage(
  database: Database.Database,
  jobId: string,
  usage: {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly costEuro: number;
  },
): void {
  const at = new Date().toISOString();
  database
    .prepare(
      `INSERT OR REPLACE INTO orchestration_usage(job_id, at, prompt_tokens, completion_tokens, kosten_euro)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(jobId, at, usage.promptTokens, usage.completionTokens, usage.costEuro);
  database
    .prepare(
      `UPDATE orchestration_jobs SET prompt_tokens=?, completion_tokens=?, kosten_euro=?, updated_at=?
       WHERE id=?`,
    )
    .run(usage.promptTokens, usage.completionTokens, usage.costEuro, at, jobId);
}

export function dailyCost(database: Database.Database): number {
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  const row = database
    .prepare('SELECT coalesce(sum(kosten_euro), 0) AS summe FROM orchestration_usage WHERE at >= ?')
    .get(since.toISOString()) as { summe: number };
  return row.summe;
}

export function storeCredential(database: Database.Database, id: string, value: string): void {
  database
    .prepare(
      `INSERT INTO orchestration_credentials(id, wert, aktualisiert_am) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET wert=excluded.wert, aktualisiert_am=excluded.aktualisiert_am`,
    )
    .run(id, value, new Date().toISOString());
}

export function loadCredential(database: Database.Database, id: string): string | null {
  const row = database.prepare('SELECT wert FROM orchestration_credentials WHERE id=?').get(id) as
    { wert: string } | undefined;
  return row?.wert ?? null;
}

export function deleteCredential(database: Database.Database, id: string): void {
  database.prepare('DELETE FROM orchestration_credentials WHERE id=?').run(id);
}

export interface MailState {
  readonly sourceId: string;
  readonly messageId: string;
  readonly uid: string | null;
  readonly uidvalidity: string | null;
  readonly zustand: string;
  readonly aktenzeichen: string | null;
}

export function loadMailState(
  database: Database.Database,
  sourceId: string,
  messageId: string,
): MailState | null {
  const row = database
    .prepare(
      `SELECT source_id, nachricht_id, uid, uidvalidity, zustand, aktenzeichen
       FROM orchestration_mail_state WHERE source_id=? AND nachricht_id=?`,
    )
    .get(sourceId, messageId) as
    | {
        source_id: string;
        nachricht_id: string;
        uid: string | null;
        uidvalidity: string | null;
        zustand: string;
        aktenzeichen: string | null;
      }
    | undefined;
  return row
    ? {
        sourceId: row.source_id,
        messageId: row.nachricht_id,
        uid: row.uid,
        uidvalidity: row.uidvalidity,
        zustand: row.zustand,
        aktenzeichen: row.aktenzeichen,
      }
    : null;
}

export function saveMailState(database: Database.Database, state: MailState): void {
  database
    .prepare(
      `INSERT INTO orchestration_mail_state(id, source_id, nachricht_id, uid, uidvalidity, zustand, aktenzeichen, aktualisiert_am)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id, nachricht_id) DO UPDATE SET
         uid=excluded.uid, uidvalidity=excluded.uidvalidity, zustand=excluded.zustand,
         aktenzeichen=excluded.aktenzeichen, aktualisiert_am=excluded.aktualisiert_am`,
    )
    .run(
      randomUUID(),
      state.sourceId,
      state.messageId,
      state.uid,
      state.uidvalidity,
      state.zustand,
      state.aktenzeichen,
      new Date().toISOString(),
    );
}

export interface IndexEntry {
  readonly sourceKind: string;
  readonly sourceId: string;
  readonly objectId: string;
  readonly code: string;
  readonly titel: string;
  readonly datum: string | null;
  readonly aclTag: string | null;
  readonly restricted: boolean;
  readonly link: string;
  readonly hash: string;
}

export function saveIndexEntry(database: Database.Database, entry: IndexEntry): void {
  database
    .prepare(
      `INSERT INTO orchestration_index(id, source_kind, source_id, object_id, code, titel, datum,
        acl_tag, eingeschraenkt, link, hash, aktualisiert_am)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_kind, source_id, object_id) DO UPDATE SET
         code=excluded.code, titel=excluded.titel, datum=excluded.datum, acl_tag=excluded.acl_tag,
         eingeschraenkt=excluded.eingeschraenkt, link=excluded.link, hash=excluded.hash,
         aktualisiert_am=excluded.aktualisiert_am`,
    )
    .run(
      randomUUID(),
      entry.sourceKind,
      entry.sourceId,
      entry.objectId,
      entry.code,
      entry.titel,
      entry.datum,
      entry.aclTag,
      entry.restricted ? 1 : 0,
      entry.link,
      entry.hash,
      new Date().toISOString(),
    );
}

export function listIndex(
  database: Database.Database,
  options: { readonly code?: string; readonly includeRestricted: boolean; readonly limit?: number },
): readonly IndexEntry[] {
  const clauses: string[] = [];
  const values: unknown[] = [];
  if (options.code) {
    clauses.push('code=?');
    values.push(options.code);
  }
  if (!options.includeRestricted) clauses.push('eingeschraenkt=0');
  values.push(Math.min(200, Math.max(1, options.limit ?? 100)));
  const rows = database
    .prepare(
      `SELECT source_kind, source_id, object_id, code, titel, datum, acl_tag, eingeschraenkt, link, hash
       FROM orchestration_index ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
       ORDER BY aktualisiert_am DESC LIMIT ?`,
    )
    .all(...values) as Array<{
    source_kind: string;
    source_id: string;
    object_id: string;
    code: string;
    titel: string;
    datum: string | null;
    acl_tag: string | null;
    eingeschraenkt: number;
    link: string;
    hash: string;
  }>;
  return rows.map((row) => ({
    sourceKind: row.source_kind,
    sourceId: row.source_id,
    objectId: row.object_id,
    code: row.code,
    titel: row.titel,
    datum: row.datum,
    aclTag: row.acl_tag,
    restricted: row.eingeschraenkt === 1,
    link: row.link,
    hash: row.hash,
  }));
}

export function hasHash(database: Database.Database, hash: string): boolean {
  return (
    database.prepare('SELECT 1 FROM orchestration_imports WHERE hash=? LIMIT 1').get(hash) !==
      undefined ||
    database.prepare('SELECT 1 FROM orchestration_index WHERE hash=? LIMIT 1').get(hash) !==
      undefined
  );
}

export function markHash(database: Database.Database, hash: string): void {
  database
    .prepare('INSERT OR IGNORE INTO orchestration_imports(hash, at) VALUES (?, ?)')
    .run(hash, new Date().toISOString());
}
