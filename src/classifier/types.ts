import type { PlanService } from '../data/index.js';
import type { PaperlessDocumentInput } from './prompt.js';

export type SearchOrigin = 'hierarchie' | 'lexikalisch' | 'einzelakte';

export interface DocumentFacts {
  readonly mainConcern: string;
  readonly searchTerms: readonly string[];
  readonly documentType: string;
  readonly language: string;
  readonly direction: 'incoming' | 'outgoing' | 'unknown';
  readonly counterparty: string | null;
  readonly subjects: readonly string[];
  readonly issueDate: string | null;
  readonly referencePeriod: string | null;
  readonly subject: string;
  readonly additionalInformation: readonly string[];
  readonly objects: readonly string[];
  readonly privateContext: boolean;
  readonly ambiguous: boolean;
  readonly events: readonly DocumentEvent[];
  /** Abstrakte fachliche Suchbegriffe (vor konkreten Details priorisiert). */
  readonly abstractTerms?: readonly string[];
  /** Konkrete dokumentbezogene Suchbegriffe. */
  readonly concreteTerms?: readonly string[];
  /** Synonyme der Dokumentart. */
  readonly documentTypeSynonyms?: readonly string[];
  /** Bis zu drei aus der kompakten Aktenplanübersicht vorgeschlagene Sachgruppen. */
  readonly suggestedGroups?: readonly string[];
  /** Kurze Begründung der Sachgruppenauswahl. */
  readonly groupRationale?: string;
  /** Erwähnte Nebeninformationen, die nicht das Hauptanliegen darstellen. */
  readonly secondaryInformation?: readonly string[];
}

export interface DocumentEvent {
  readonly title: string;
  readonly date: string;
  /** Leer bei ganztägigen Terminen. */
  readonly time: string;
  readonly kind: string;
}

export interface ClassificationCandidate {
  readonly id: string;
  readonly code: string;
  readonly label: string;
  readonly path: readonly string[];
  readonly keywords: readonly string[];
  readonly evidence: number;
  /** Suchwege, über die der Kandidat gefunden wurde. */
  readonly origins?: readonly SearchOrigin[];
}

export interface EvidenceBreakdown {
  readonly mainConcern: number;
  readonly documentType: number;
  readonly abstract: number;
  readonly concrete: number;
  readonly keyword: number;
  readonly object: number;
  readonly hierarchy: number;
  readonly secondary: number;
  readonly total: number;
}

export type DiagnosticStatus = 'running' | 'classified' | 'review' | 'technical_error' | 'aborted';

/** Getrennte Ausweisung von Abweichungen, Reparaturen, verworfenen Werten und harten Fehlern. */
export interface ValidationDetail {
  readonly valid: boolean;
  /** Tatsächlich nicht reparierbare Fehler. */
  readonly violations: readonly string[];
  /** Ursprüngliche Schemaabweichungen der Modellantwort, die toleriert wurden. */
  readonly schemaDeviations?: readonly string[];
  /** Erfolgreich durchgeführte Normalisierungen. */
  readonly normalizations?: readonly string[];
  /** Vergeworfene einzelne Werte. */
  readonly discarded?: readonly string[];
}

export interface DiagnosticModelCall {
  readonly step: 'facts' | 'selection';
  readonly model: string;
  durationMs: number;
  promptTokens: number;
  completionTokens: number;
  validation: ValidationDetail | null;
  error: string | null;
  temperature: number | null;
}
export interface DiagnosticCandidate extends ClassificationCandidate {
  readonly kind: 'group' | 'subject' | 'subsubject' | 'file';
  readonly searchScore: number;
  readonly specificityBonus: number;
  readonly rank: number;
  readonly matchedKeywords: readonly string[];
  readonly matchedAncestorTerms: readonly string[];
  readonly triggeredBy: readonly string[];
  readonly origins: readonly SearchOrigin[];
  readonly evidenceParts: EvidenceBreakdown;
  readonly offered: boolean;
  readonly excludedReason: string | null;
}
export interface SuggestedGroupDiagnostics {
  readonly proposed: readonly string[];
  readonly valid: readonly string[];
  readonly invalid: readonly string[];
  readonly rationale: string;
}
export interface ClassificationTrace {
  readonly version: 1;
  readonly model: string;
  readonly snapshotCommit: string;
  readonly startedAt: string;
  readonly input: {
    ocrCharacters: number;
    instructionCharacters: number;
    estimatedInputTokens: number;
    truncations: string[];
    referenceDate: string;
  };
  /** Aufbereitung der ersten KI-Stufe. */
  readonly extraction: {
    overviewCharacters: number;
    overviewTruncated: boolean;
    instructionsTruncated: boolean;
    membersProvided: number;
  };
  readonly modelCalls: DiagnosticModelCall[];
  facts: DocumentFacts | null;
  factsValidation: ValidationDetail | null;
  /** Datenschutzgerechte Hinweise auf deterministische Reparaturen. */
  normalizationWarnings: readonly string[];
  suggestedGroups: SuggestedGroupDiagnostics | null;
  readonly search: {
    queries: string[];
    candidates: DiagnosticCandidate[];
    filtered: { code: string; query: string; reason: string }[];
    originCounts: Readonly<Record<SearchOrigin, number>>;
  };
  selection: {
    offered: readonly ClassificationCandidate[];
    candidateId: string | null;
    code: string | null;
    reason: string | null;
    alternativeId: string | null;
    ambiguous: boolean;
    accepted: boolean;
    acceptedCode: string | null;
    rejectionReasons: readonly string[];
    validation: ValidationDetail | null;
  } | null;
  readonly validation: { id: string; label: string; passed: boolean | null; detail: string }[];
  readonly skippedRules: string[];
  expected: { code: string | null; matches: boolean | null };
  error: { step: string; category: string; message: string } | null;
  durationMs: number;
  status: DiagnosticStatus;
  outcome: ClassificationResult | null;
}

export function createClassificationTrace(
  input: PaperlessDocumentInput,
  model: string,
  snapshotCommit: string,
): ClassificationTrace {
  return {
    version: 1,
    model,
    snapshotCommit,
    startedAt: new Date().toISOString(),
    input: {
      ocrCharacters: input.content.length,
      instructionCharacters: input.paperlessInstructions.length,
      estimatedInputTokens: Math.ceil(
        (input.content.length + input.paperlessInstructions.length) / 4,
      ),
      truncations: [],
      referenceDate: input.today,
    },
    extraction: {
      overviewCharacters: 0,
      overviewTruncated: false,
      instructionsTruncated: false,
      membersProvided: 0,
    },
    modelCalls: [],
    facts: null,
    factsValidation: null,
    normalizationWarnings: [],
    suggestedGroups: null,
    search: {
      queries: [],
      candidates: [],
      filtered: [],
      originCounts: { hierarchie: 0, lexikalisch: 0, einzelakte: 0 },
    },
    selection: null,
    validation: [],
    skippedRules: [],
    expected: { code: null, matches: null },
    error: null,
    durationMs: 0,
    status: 'running',
    outcome: null,
  };
}

export type ClassificationResult =
  | {
      readonly kind: 'classified';
      readonly code: string;
      readonly title: string;
      readonly documentDate: string;
      readonly correspondent: string | null;
      readonly documentType: string | null;
      readonly language: string;
      readonly tags: readonly string[];
      readonly customFields: readonly { field_name: string; value: string }[];
      readonly events: readonly DocumentEvent[];
      readonly facts: DocumentFacts;
      readonly snapshotCommit: string;
      readonly candidates: readonly ClassificationCandidate[];
    }
  | {
      readonly kind: 'review';
      readonly message: string;
      readonly code: 'classification_review_required';
    }
  | { readonly kind: 'technical_error'; readonly code: string; readonly message: string };

export interface ClassifierOptions {
  readonly maxCandidates: number;
  readonly archiveMembers: readonly string[];
  readonly aliases: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  /** Explizite Temperatur für beide KI-Stufen; Standard 0. */
  readonly temperature?: number;
  /** Konfigurierte Archivfamilie für gemeinsame Familienbezüge. */
  readonly archiveFamily?: string;
}

export interface ModelClient {
  complete(
    messages: readonly { role: 'system' | 'user'; content: string }[],
    schema: Record<string, unknown>,
    signal: AbortSignal,
    maxTokens: number,
    temperature?: number,
  ): Promise<{
    readonly content: string;
    readonly promptTokens?: number;
    readonly completionTokens?: number;
  }>;
  usage(): { readonly promptTokens: number; readonly completionTokens: number };
}

export interface ClassifierDependencies {
  readonly getPlan: () => PlanService | null;
  readonly model: ModelClient;
  readonly options: ClassifierOptions;
}
