import type { ClassificationResult, ClassificationTrace } from '../classifier/types.js';
import type { PaperlessDocumentInput } from '../classifier/prompt.js';
import type { PlanSnapshot } from '../data/types.js';

export type LearningOrigin = 'produktiv' | 'unbekannt';
export type SuggestionKind = 'stichwort' | 'hinweis' | 'neue_position';
export type SuggestionStatus =
  | 'offen'
  | 'konflikt'
  | 'automatisch'
  | 'angenommen'
  | 'abgelehnt'
  | 'ignoriert'
  | 'zurueckgenommen';

export interface LearningContext {
  readonly input: PaperlessDocumentInput;
  readonly result: ClassificationResult;
  readonly trace: ClassificationTrace | null;
  readonly snapshot: PlanSnapshot;
  readonly origin: LearningOrigin;
  /** Verlässliche externe Quell-ID oder null; niemals aus OCR geraten. */
  readonly sourceId: string | null;
  readonly docKey: string;
  readonly personNames: readonly string[];
}

export interface LearningProposal {
  readonly kind: SuggestionKind;
  readonly term: string;
  readonly normalized: string;
  readonly targetCode: string;
  readonly parentCode: string | null;
  /** Technische, datensparsame Herkunftskategorien – kein Freitext aus OCR. */
  readonly sources: readonly string[];
  readonly rationale: string;
  readonly byModel: boolean;
  readonly inDocument: boolean;
  readonly independent: boolean;
}

export interface Observation {
  readonly repoId: string;
  readonly term: string;
  readonly termLabel: string;
  readonly targetCode: string;
  readonly docKey: string;
  readonly contentHmac: string;
  readonly sourceId: string | null;
  readonly origin: LearningOrigin;
  readonly snapshotCommit: string;
  readonly rationale: string;
  readonly proposedByModel: boolean;
  readonly documentConfirmed: boolean;
  readonly independentEvidence: boolean;
}

export interface SuggestionRow {
  readonly id: string;
  readonly repoId: string;
  readonly kind: SuggestionKind;
  readonly term: string;
  readonly termLabel: string;
  readonly targetCode: string;
  readonly parentCode: string | null;
  readonly rationale: string;
  readonly sources: readonly string[];
  readonly proposedByModel: boolean;
  readonly status: SuggestionStatus;
  readonly blocked: boolean;
  readonly commitSha: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly observations: number;
  readonly qualifiedObservations: number;
  readonly conflictingCodes: readonly string[];
}

export interface LearningStats {
  readonly beobachtungen: number;
  readonly offen: number;
  readonly konflikte: number;
  readonly automatisch: number;
  readonly angenommen: number;
  readonly abgelehnt: number;
  readonly ignoriert: number;
  readonly zurueckgenommen: number;
}

export interface LearningFilters {
  readonly status?: string | undefined;
  readonly art?: string | undefined;
  readonly haeufigkeit?: string | undefined;
  readonly az?: string | undefined;
  /** Nur Vorschläge mit mindestens einem abweichenden Belegziel. */
  readonly konflikt?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

/** Revisionssichere, datensparsame Änderungsdokumentation für UI und MCP. */
export interface AuditEntry {
  readonly id: string;
  readonly repoId: string;
  readonly suggestionId: string;
  readonly actor: string;
  readonly actorType: 'oauth' | 'ui';
  readonly aktion: string;
  readonly begruendung: string;
  readonly vorher: Record<string, unknown>;
  readonly nachher: Record<string, unknown>;
  readonly commitSha: string | null;
  readonly createdAt: string;
}

export type DecisionAction =
  'annehmen' | 'ablehnen' | 'ignorieren' | 'wiedereroeffnen' | 'zuruecknehmen';

/** Stapelaktionen, die nur die Prüfungsentscheidung ändern und keinen Git-Commit auslösen. */
export type BatchDecisionAction = 'ablehnen' | 'ignorieren' | 'wiedereroeffnen';

export interface DecisionResult {
  readonly ok: boolean;
  readonly message: string;
  readonly commitSha?: string;
}
