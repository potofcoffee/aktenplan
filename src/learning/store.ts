import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { normalizeTerm } from './normalize.js';
import type {
  AuditEntry,
  BatchDecisionAction,
  DecisionAction,
  LearningFilters,
  LearningProposal,
  LearningStats,
  Observation,
  SuggestionKind,
  SuggestionRow,
  SuggestionStatus,
} from './types.js';

interface SuggestionRecord {
  id: string;
  repo_id: string;
  kind: SuggestionKind;
  term: string;
  term_label: string;
  target_code: string;
  parent_code: string | null;
  rationale: string;
  sources: string;
  proposed_by_model: number;
  status: SuggestionStatus;
  blocked: number;
  commit_sha: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
  observations: number;
  qualified: number;
  conflicting: string | null;
}

function mapRow(row: SuggestionRecord): SuggestionRow {
  let sources: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.sources);
    if (Array.isArray(parsed))
      sources = parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    sources = [];
  }
  const conflicting = row.conflicting ? row.conflicting.split(',').filter(Boolean) : [];
  return {
    id: row.id,
    repoId: row.repo_id,
    kind: row.kind,
    term: row.term,
    termLabel: row.term_label,
    targetCode: row.target_code,
    parentCode: row.parent_code,
    rationale: row.rationale,
    sources,
    proposedByModel: row.proposed_by_model === 1,
    status: row.status,
    blocked: row.blocked === 1,
    commitSha: row.commit_sha,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    observations: row.observations,
    qualifiedObservations: row.qualified,
    conflictingCodes: conflicting,
  };
}

const SELECT = `SELECT s.*,
  (SELECT COUNT(*) FROM learning_observations o WHERE o.repo_id=s.repo_id AND o.term=s.term AND o.target_code=s.target_code) AS observations,
  (SELECT COUNT(*) FROM learning_observations o WHERE o.repo_id=s.repo_id AND o.term=s.term AND o.target_code=s.target_code AND o.origin='produktiv' AND o.document_confirmed=1 AND o.independent_evidence=1) AS qualified,
  (SELECT GROUP_CONCAT(DISTINCT o.target_code) FROM learning_observations o
     WHERE o.repo_id=s.repo_id AND o.term=s.term AND o.target_code<>s.target_code
       AND NOT EXISTS (SELECT 1 FROM learning_conflict_resolutions r
         WHERE r.repo_id=s.repo_id AND r.term=s.term AND r.target_code=s.target_code
           AND o.created_at<=r.decided_at)) AS conflicting
  FROM learning_suggestions s`;

export class LearningStore {
  constructor(
    private readonly database: Database.Database,
    readonly repoId: string,
  ) {}

  suggestionId(kind: SuggestionKind, term: string, targetCode: string): string {
    return createHash('sha256')
      .update([this.repoId, kind, term, targetCode].join('\u0000'))
      .digest('hex')
      .slice(0, 32);
  }

  /** Vorschläge bleiben über Neustarts erhalten und werden idempotent zusammengeführt. */
  recordProposals(proposals: readonly LearningProposal[]): string[] {
    const timestamp = new Date().toISOString();
    const insert = this.database.prepare(
      `INSERT OR IGNORE INTO learning_suggestions
        (id, repo_id, kind, term, term_label, target_code, parent_code, rationale, sources, proposed_by_model, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'offen', ?, ?)`,
    );
    const ids: string[] = [];
    const transaction = this.database.transaction(() => {
      for (const proposal of proposals) {
        const id = this.suggestionId(proposal.kind, proposal.normalized, proposal.targetCode);
        insert.run(
          id,
          this.repoId,
          proposal.kind,
          proposal.normalized,
          proposal.term.slice(0, 80),
          proposal.targetCode,
          proposal.parentCode,
          proposal.rationale,
          JSON.stringify([...new Set(proposal.sources)].sort()),
          proposal.byModel ? 1 : 0,
          timestamp,
          timestamp,
        );
        this.refresh(id);
        ids.push(id);
      }
    });
    transaction();
    return ids;
  }

  /** Ein Beleg pro Dokument je Begriff und Ziel-AZ; Wiederholungen zählen nur einmal. */
  recordObservation(observation: Observation): boolean {
    const insert = this.database.prepare(
      `INSERT OR IGNORE INTO learning_observations
        (id, repo_id, term, term_label, target_code, doc_key, content_hmac, source_id, origin, snapshot_commit, rationale, proposed_by_model, document_confirmed, independent_evidence, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    let changed = false;
    const transaction = this.database.transaction(() => {
      const existing = this.database
        .prepare(
          `SELECT id, origin FROM learning_observations WHERE repo_id=? AND term=? AND target_code=?
         AND (doc_key=? OR content_hmac=? OR (? IS NOT NULL AND source_id=?)) LIMIT 1`,
        )
        .get(
          observation.repoId,
          normalizeTerm(observation.term),
          observation.targetCode,
          observation.docKey,
          observation.contentHmac,
          observation.sourceId,
          observation.sourceId,
        );
      if (existing) {
        const row = existing as { id: string; origin: string };
        if (row.origin === 'unbekannt' && observation.origin === 'produktiv')
          this.database
            .prepare(
              `UPDATE learning_observations SET origin='produktiv', source_id=COALESCE(source_id, ?),
             snapshot_commit=?, proposed_by_model=?, document_confirmed=?, independent_evidence=? WHERE id=?`,
            )
            .run(
              observation.sourceId,
              observation.snapshotCommit,
              observation.proposedByModel ? 1 : 0,
              observation.documentConfirmed ? 1 : 0,
              observation.independentEvidence ? 1 : 0,
              row.id,
            );
        return;
      }
      const result = insert.run(
        randomUUID(),
        observation.repoId,
        observation.term,
        observation.termLabel.slice(0, 80),
        observation.targetCode,
        observation.docKey,
        observation.contentHmac,
        observation.sourceId,
        observation.origin,
        observation.snapshotCommit,
        observation.rationale,
        observation.proposedByModel ? 1 : 0,
        observation.documentConfirmed ? 1 : 0,
        observation.independentEvidence ? 1 : 0,
        new Date().toISOString(),
      );
      changed = result.changes === 1;
      if (!changed) return;
      const suggestions = this.database
        .prepare(
          "SELECT id FROM learning_suggestions WHERE repo_id=? AND term=? AND kind='stichwort'",
        )
        .all(this.repoId, observation.term) as Array<{ id: string }>;
      for (const suggestion of suggestions) this.refresh(suggestion.id);
    });
    transaction();
    return changed;
  }

  /** Stellt Konflikte und Belegzahlen neu her; manuelle Entscheidungen bleiben unangetastet. */
  refresh(id: string): void {
    const row = this.database.prepare(`${SELECT} WHERE s.id=?`).get(id) as
      SuggestionRecord | undefined;
    if (!row) return;
    const conflicting = row.conflicting ? row.conflicting.split(',').filter(Boolean) : [];
    let status = row.status;
    if (status === 'offen' || status === 'konflikt')
      status = conflicting.length > 0 ? 'konflikt' : 'offen';
    this.database
      .prepare('UPDATE learning_suggestions SET status=?, updated_at=? WHERE id=?')
      .run(status, new Date().toISOString(), id);
  }

  get(id: string): SuggestionRow | null {
    const row = this.database.prepare(`${SELECT} WHERE s.id=?`).get(id) as
      SuggestionRecord | undefined;
    return row ? mapRow(row) : null;
  }

  /** Filtert ohne Pagination; die Reihenfolge ist über created_at und id stabil. */
  private filtered(filters: LearningFilters = {}): SuggestionRow[] {
    const clauses = ['s.repo_id=?'];
    const params: string[] = [this.repoId];
    if (filters.status && filters.status !== 'alle') {
      clauses.push('s.status=?');
      params.push(filters.status);
    }
    if (filters.art && filters.art !== 'alle') {
      clauses.push('s.kind=?');
      params.push(filters.art);
    }
    if (filters.az) {
      clauses.push('(s.target_code LIKE ? OR s.parent_code LIKE ?)');
      params.push(`%${filters.az}%`, `%${filters.az}%`);
    }
    if (filters.konflikt === true) clauses.push("s.status='konflikt'");
    const rows = this.database
      .prepare(
        `${SELECT} WHERE ${clauses.join(' AND ')}
         ORDER BY CASE WHEN s.status IN ('offen', 'konflikt') THEN 0 ELSE 1 END,
                  s.created_at DESC, s.id`,
      )
      .all(...params) as SuggestionRecord[];
    const mapped = rows.map(mapRow);
    if (filters.haeufigkeit === '3+') return mapped.filter((row) => row.qualifiedObservations >= 3);
    if (filters.haeufigkeit === '1-2') return mapped.filter((row) => row.qualifiedObservations < 3);
    return mapped;
  }

  list(filters: LearningFilters = {}): SuggestionRow[] {
    const rows = this.filtered(filters);
    const offset = Math.max(0, Math.trunc(filters.offset ?? 0));
    if (filters.limit === undefined) return rows.slice(offset);
    return rows.slice(offset, offset + Math.max(1, Math.trunc(filters.limit)));
  }

  count(filters: LearningFilters = {}): number {
    return this.filtered(filters).length;
  }

  stats(): LearningStats {
    const byStatus = (status: SuggestionStatus): number =>
      (
        this.database
          .prepare(
            'SELECT COUNT(*) AS count FROM learning_suggestions WHERE repo_id=? AND status=?',
          )
          .get(this.repoId, status) as { count: number }
      ).count;
    const beobachtungen = (
      this.database
        .prepare('SELECT COUNT(*) AS count FROM learning_observations WHERE repo_id=?')
        .get(this.repoId) as { count: number }
    ).count;
    return {
      beobachtungen,
      offen: byStatus('offen'),
      konflikte: byStatus('konflikt'),
      automatisch: byStatus('automatisch'),
      angenommen: byStatus('angenommen'),
      abgelehnt: byStatus('abgelehnt'),
      ignoriert: byStatus('ignoriert'),
      zurueckgenommen: byStatus('zurueckgenommen'),
    };
  }

  setStatus(
    id: string,
    status: SuggestionStatus,
    userId: string | null,
    commitSha: string | null = null,
  ): void {
    this.database
      .prepare(
        `UPDATE learning_suggestions SET status=?, commit_sha=COALESCE(?, commit_sha), decided_by=?, decided_at=?, updated_at=? WHERE id=?`,
      )
      .run(status, commitSha, userId, new Date().toISOString(), new Date().toISOString(), id);
  }

  edit(id: string, term: string, rationale: string, userId: string): void {
    this.database
      .prepare(
        `UPDATE learning_suggestions SET term=?, term_label=?, rationale=?, status='offen', decided_by=?, decided_at=NULL, updated_at=? WHERE id=?`,
      )
      .run(
        normalizeTerm(term),
        term.slice(0, 80),
        rationale.slice(0, 300),
        userId,
        new Date().toISOString(),
        id,
      );
    this.refresh(id);
  }

  /** Korrigiert ein Ziel ohne die fachliche Identität des Vorschlags zu verändern. */
  editTarget(id: string, targetCode: string, userId: string): void {
    this.database
      .prepare(
        `UPDATE learning_suggestions SET target_code=?, decided_by=?, decided_at=?, updated_at=? WHERE id=?`,
      )
      .run(targetCode, userId, new Date().toISOString(), new Date().toISOString(), id);
  }

  /** Löst einen Konflikt; bereits veröffentlichte Zuordnungen bleiben unberührt. */
  resolveConflict(
    id: string,
    targetCode: string,
    userId: string,
    begruendung = '',
  ): { readonly affectedIds: readonly string[]; readonly chosenId: string } {
    const row = this.get(id);
    if (!row) return { affectedIds: [], chosenId: id };
    const timestamp = new Date().toISOString();
    const affectedIds = (
      this.database
        .prepare(
          `SELECT id FROM learning_suggestions
           WHERE repo_id=? AND kind='stichwort' AND term=? AND target_code<>? AND status='konflikt'`,
        )
        .all(this.repoId, row.term, targetCode) as Array<{ id: string }>
    ).map((entry) => entry.id);
    this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE learning_suggestions SET status='abgelehnt', decided_by=?, decided_at=?, updated_at=?
         WHERE repo_id=? AND kind='stichwort' AND term=? AND target_code<>? AND status='konflikt'`,
        )
        .run(userId, timestamp, timestamp, this.repoId, row.term, targetCode);
      this.database
        .prepare(
          `UPDATE learning_suggestions SET status='offen', decided_by=?, decided_at=?, updated_at=?
         WHERE repo_id=? AND kind='stichwort' AND term=? AND target_code=?`,
        )
        .run(userId, timestamp, timestamp, this.repoId, row.term, targetCode);
      this.database
        .prepare(
          `INSERT INTO learning_conflict_resolutions(repo_id, term, target_code, decided_by, decided_at, begruendung)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(repo_id, term) DO UPDATE SET target_code=excluded.target_code,
             decided_by=excluded.decided_by, decided_at=excluded.decided_at,
             begruendung=excluded.begruendung`,
        )
        .run(this.repoId, row.term, targetCode, userId, timestamp, begruendung.slice(0, 2000));
    })();
    return { affectedIds, chosenId: id };
  }

  block(id: string, blocked: boolean): void {
    this.database
      .prepare('UPDATE learning_suggestions SET blocked=?, updated_at=? WHERE id=?')
      .run(blocked ? 1 : 0, new Date().toISOString(), id);
  }

  decide(id: string, action: DecisionAction, userId: string): boolean {
    const row = this.get(id);
    if (!row) return false;
    const status: SuggestionStatus =
      action === 'annehmen'
        ? 'angenommen'
        : action === 'ablehnen'
          ? 'abgelehnt'
          : action === 'ignorieren'
            ? 'ignoriert'
            : 'offen';
    if (action === 'ignorieren') this.block(id, true);
    if (action === 'wiedereroeffnen') this.block(id, false);
    this.setStatus(id, status, userId);
    return true;
  }

  /**
   * Wenden eine Prüfungsentscheidung atomar auf mehrere markierte Vorschläge an.
   * Es wird ausschließlich der lokale Bearbeitungsstand geändert; niemals wird hierdurch
   * ein Git-Commit ausgelöst oder ein Aktenplan verändert.
   */
  decideMany(ids: readonly string[], action: BatchDecisionAction, userId: string): number {
    const unique = [...new Set(ids)];
    return this.database.transaction(() => {
      let changed = 0;
      for (const id of unique) if (this.decide(id, action, userId)) changed += 1;
      return changed;
    })();
  }

  markCommitted(ids: readonly string[], sha: string): void {
    const statement = this.database.prepare(
      `UPDATE learning_suggestions SET status='automatisch', commit_sha=?, updated_at=? WHERE id=?`,
    );
    const timestamp = new Date().toISOString();
    const transaction = this.database.transaction(() => {
      for (const id of ids) statement.run(sha, timestamp, id);
      this.database
        .prepare(
          `INSERT OR REPLACE INTO learning_commits(sha, repo_id, kind, summary, created_at) VALUES (?, ?, 'auto', ?, ?)`,
        )
        .run(sha, this.repoId, `${ids.length} Stichwort/Ergänzung(en)`, timestamp);
      const link = this.database.prepare(
        'INSERT OR IGNORE INTO learning_suggestion_commits(suggestion_id, sha) VALUES (?, ?)',
      );
      for (const id of ids) link.run(id, sha);
    });
    transaction();
  }

  recordRevert(id: string, sha: string, userId: string): void {
    this.setStatus(id, 'zurueckgenommen', userId, sha);
    this.block(id, true);
    this.database
      .prepare(
        `INSERT OR REPLACE INTO learning_commits(sha, repo_id, kind, summary, created_at) VALUES (?, ?, 'revert', 'Einzelne Übernahme zurückgenommen', ?)`,
      )
      .run(sha, this.repoId, new Date().toISOString());
  }

  recordManualCommit(ids: readonly string[], sha: string, userId: string): void {
    const statement = this.database.prepare(
      `UPDATE learning_suggestions SET status='angenommen', commit_sha=?, decided_by=?, decided_at=?, updated_at=? WHERE id=?`,
    );
    const timestamp = new Date().toISOString();
    const transaction = this.database.transaction(() => {
      for (const id of ids) statement.run(sha, userId, timestamp, timestamp, id);
      this.database
        .prepare(
          `INSERT OR REPLACE INTO learning_commits(sha, repo_id, kind, summary, created_at) VALUES (?, ?, 'manual', 'Manuell freigegebene Änderung', ?)`,
        )
        .run(sha, this.repoId, timestamp);
      const link = this.database.prepare(
        'INSERT OR IGNORE INTO learning_suggestion_commits(suggestion_id, sha) VALUES (?, ?)',
      );
      for (const id of ids) link.run(id, sha);
    });
    transaction();
  }

  commits(): Array<{ sha: string; kind: string; summary: string; createdAt: string }> {
    const rows = this.database
      .prepare(
        'SELECT sha, kind, summary, created_at FROM learning_commits WHERE repo_id=? ORDER BY created_at DESC LIMIT 25',
      )
      .all(this.repoId) as Array<{
      sha: string;
      kind: string;
      summary: string;
      created_at: string;
    }>;
    return rows.map((row) => ({
      sha: row.sha,
      kind: row.kind,
      summary: row.summary,
      createdAt: row.created_at,
    }));
  }

  /** Dokumentiert UI- und MCP-Änderungen revisionssicher ohne Belegtexte. */
  recordAudit(entries: readonly AuditEntry[]): void {
    if (entries.length === 0) return;
    const insert = this.database.prepare(
      `INSERT INTO learning_audit
       (id, repo_id, suggestion_id, actor, actor_type, aktion, begruendung, vorher, nachher, commit_sha, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.database.transaction(() => {
      for (const entry of entries)
        insert.run(
          entry.id,
          entry.repoId,
          entry.suggestionId,
          entry.actor,
          entry.actorType,
          entry.aktion,
          entry.begruendung.slice(0, 2000),
          JSON.stringify(entry.vorher),
          JSON.stringify(entry.nachher),
          entry.commitSha,
          entry.createdAt,
        );
    })();
  }

  /** Aggregierte, datensparsame Beleglage je Ziel ohne OCR-Texte. */
  evidence(term: string): Array<{
    ziel: string;
    beobachtungen: number;
    qualifizierteBelege: number;
  }> {
    const rows = this.database
      .prepare(
        `SELECT target_code AS ziel, COUNT(*) AS beobachtungen,
           SUM(CASE WHEN origin='produktiv' AND document_confirmed=1 AND independent_evidence=1 THEN 1 ELSE 0 END) AS qualifizierteBelege
         FROM learning_observations WHERE repo_id=? AND term=? GROUP BY target_code ORDER BY target_code`,
      )
      .all(this.repoId, term) as Array<{
      ziel: string;
      beobachtungen: number;
      qualifizierteBelege: number;
    }>;
    return rows.map((row) => ({
      ziel: row.ziel,
      beobachtungen: row.beobachtungen,
      qualifizierteBelege: row.qualifizierteBelege,
    }));
  }

  /** Validierte Dokumentreferenzen, begrenzt auf wenige Einträge pro Begriff. */
  documentReferences(term: string, limit = 20): Array<{ ziel: string; referenz: string }> {
    const rows = this.database
      .prepare(
        `SELECT DISTINCT target_code AS ziel, source_id AS referenz
         FROM learning_observations
         WHERE repo_id=? AND term=? AND source_id IS NOT NULL
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(this.repoId, term, limit) as Array<{ ziel: string; referenz: string }>;
    return rows.filter(({ referenz }) => /^[A-Za-z0-9._:-]{1,120}$/u.test(referenz));
  }

  setState(error: string | null, batchCompleted = false): void {
    this.database
      .prepare(
        `INSERT INTO learning_state(repo_id, last_error, last_batch_at) VALUES (?, ?, ?)
         ON CONFLICT(repo_id) DO UPDATE SET last_error=excluded.last_error,
           last_batch_at=CASE WHEN ?=1 THEN excluded.last_batch_at ELSE learning_state.last_batch_at END`,
      )
      .run(
        this.repoId,
        error?.slice(0, 300) ?? null,
        new Date().toISOString(),
        batchCompleted ? 1 : 0,
      );
  }

  state(): { lastError: string | null; lastBatchAt: string | null } {
    const row = this.database
      .prepare('SELECT last_error, last_batch_at FROM learning_state WHERE repo_id=?')
      .get(this.repoId) as { last_error: string | null; last_batch_at: string | null } | undefined;
    return { lastError: row?.last_error ?? null, lastBatchAt: row?.last_batch_at ?? null };
  }
}
