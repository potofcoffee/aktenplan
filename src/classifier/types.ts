import type { PlanService } from '../data/index.js';
import type { PaperlessDocumentInput } from './prompt.js';

export type SearchOrigin = 'hierarchie' | 'lexikalisch' | 'einzelakte';

/** Entscheidungsprofil: Best-Effort für die automatische Ablage, strikt für Diagnostik. */
export type ClassifierMode = 'best-effort' | 'strict';

export type OcrQuality = 'readable' | 'unreadable' | 'empty';

export type FallbackKind =
  'model' | 'parent' | 'best-evidence' | 'fallback-position' | 'unreadable' | 'none';

/** Transparente Kennzeichnung deterministischer fachlicher Rückfälle. */
export interface FallbackInfo {
  readonly used: boolean;
  readonly kind: FallbackKind;
  readonly reason: string | null;
  readonly alternatives: readonly string[];
}

/** Semantisch getrennte Datumsangaben aus der Extraktion (keine erfundenen Werte). */
export interface DocumentDates {
  readonly explicitIssueDate: string | null;
  readonly billingPeriod: string | null;
  readonly contractStart: string | null;
  readonly contractEnd: string | null;
  readonly serviceDate: string | null;
  readonly deadline?: string | null | undefined;
  readonly printDate?: string | null | undefined;
  readonly importDate?: string | null | undefined;
  readonly masterDataDate?: string | null | undefined;
  readonly birthDate?: string | null | undefined;
  /** Gültigkeitsende (etwa „Valid through“) – kein Ausstellungsdatum. */
  readonly validThrough?: string | null | undefined;
  /** Technisches Lieferdatum (etwa ELStAM) – kein Ausstellungsdatum. */
  readonly deliveryDate?: string | null | undefined;
  readonly other: readonly string[];
}

export type DocumentDateSource =
  'explizit' | 'abgeleitet:abrechnungsmonat' | 'abgeleitet:abrechnungszeitraum' | 'fehlt';

export type CorrespondenceRole = 'issuer' | 'recipient' | 'none';

/** Geschützte Identität aus der Anwendungskonfiguration – niemals aus dem Datenrepo. */
export interface PersonIdentity {
  readonly id: string;
  readonly tag: string;
  readonly display: string;
  readonly names: readonly string[];
  readonly aclTag?: string | undefined;
}

export type JointContext = 'none' | 'couple' | 'family';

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
  readonly abstractTerms?: readonly string[] | undefined;
  /** Konkrete dokumentbezogene Suchbegriffe. */
  readonly concreteTerms?: readonly string[] | undefined;
  /** Synonyme der Dokumentart. */
  readonly documentTypeSynonyms?: readonly string[] | undefined;
  /** Bis zu drei aus der kompakten Aktenplanübersicht vorgeschlagene Sachgruppen. */
  readonly suggestedGroups?: readonly string[] | undefined;
  /** Bis zu fünf direkt vorgeschlagene konkrete Positionen (inkl. Untergruppen). */
  readonly suggestedPositions?: readonly string[] | undefined;
  /** Kurze Begründung der Sachgruppenauswahl. */
  readonly groupRationale?: string;
  /** Erwähnte Nebeninformationen, die nicht das Hauptanliegen darstellen. */
  readonly secondaryInformation?: readonly string[] | undefined;
  /** Aussteller des Dokuments (auch bei Versand zwischen zwei externen Stellen). */
  readonly issuer?: string | null | undefined;
  /** Adressat des Dokuments. */
  readonly recipient?: string | null | undefined;
  /** Tatsächlich betroffene Archivpersonen, keine bloß erwähnten Dritten. */
  readonly affectedPersons?: readonly string[] | undefined;
  /** Bestimmende Rolle für den Korrespondenten; none bei unklarer Richtung. */
  readonly correspondenceRole?: CorrespondenceRole | undefined;
  /** Semantisch getrennte Datumsangaben. */
  readonly dates?: DocumentDates | null | undefined;
  /** Herkunft des verwendeten Dokumentdatums. */
  readonly issueDateSource?: DocumentDateSource | null | undefined;
  /** Intern erkannter, differenzierter Typ (z. B. Mietvertrag statt Vertrag). */
  readonly preciseDocumentType?: string | null | undefined;
  /** Ausdrücklich gemeinsamer Familien- oder Ehepaarbezug. */
  readonly jointContext?: JointContext | undefined;
  /** Nur bei konkretem steuerlichem Nachweis belegt. */
  readonly taxRelevant?: boolean | null | undefined;
  /** Nur bei konkret belegter, noch offener Handlung. */
  readonly actionRequired?: boolean | null | undefined;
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
  /** Fachlicher Zuordnungshinweis des aktiven Snapshots ( Fachdaten, keine Anweisung). */
  readonly classificationHint?: string | null;
  /** Aufgeschlüsselter Herkunft der Evidenzpunkte. */
  readonly evidenceParts?: EvidenceBreakdown;
  /** Tatsächlich übereinstimmende Begriffe. */
  readonly matchedTerms?: readonly string[];
}

/** Eine einzelne, nachvollziehbare Quelle von Evidenzpunkten. */
export interface EvidenceSource {
  readonly category: string;
  readonly points: number;
  readonly term: string;
  readonly origin: SearchOrigin | 'modellvorauswahl';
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
  /** Exakte Stichwortübereinstimmung (gewichtig). */
  readonly exactKeyword: number;
  /** Vollständige Wortübereinstimmung in Bezeichnung oder Elternbezeichnung. */
  readonly wholeWord: number;
  /** Teilwort-/Kompositaübereinstimmung (schwach, mehrfach gedeckelt). */
  readonly partialWord: number;
  /** Übereinstimmung mit der Positionsbezeichnung. */
  readonly labelMatch: number;
  /** Übereinstimmung mit übergeordneten Bezeichnungen. */
  readonly ancestorMatch: number;
  /** Direkte Modellvorauswahl konkreter Positionen. */
  readonly modelPreselect: number;
  /** Konkrete Objektidentifikation. */
  readonly objectIdentification: number;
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
  readonly evidenceSources: readonly EvidenceSource[];
  /** Fachliche Evidenz ohne Hierarchie- und Vorauswahlpunkte. */
  readonly ownEvidence?: number;
  readonly offered: boolean;
  readonly excludedReason: string | null;
}
export interface SuggestedGroupDiagnostics {
  readonly proposed: readonly string[];
  readonly valid: readonly string[];
  readonly invalid: readonly string[];
  readonly rationale: string;
}

export interface SuggestedPositionDiagnostics {
  readonly proposed: readonly string[];
  readonly valid: readonly string[];
  readonly invalid: readonly string[];
}

export interface DateDiagnostics {
  readonly explicitIssueDate: string | null;
  readonly billingPeriod: string | null;
  readonly contractStart: string | null;
  readonly contractEnd: string | null;
  readonly serviceDate: string | null;
  readonly deadline: string | null | undefined;
  readonly printDate: string | null | undefined;
  readonly importDate: string | null | undefined;
  readonly masterDataDate: string | null | undefined;
  readonly birthDate: string | null | undefined;
  readonly validThrough: string | null | undefined;
  readonly deliveryDate: string | null | undefined;
  readonly otherDates: readonly string[];
  readonly selectedDate: string | null;
  readonly source: DocumentDateSource;
  readonly conflicts: readonly string[];
  /** Kategorie des OCR-Belegs für das gewählte Datum (kein OCR-Inhalt). */
  readonly ocrEvidence: 'nicht_geprueft' | 'explizit' | 'abrechnungszeitraum' | 'fehlt';
  /** Rollen-/Fundstellenkonflikte ohne Datumswerte oder Namen. */
  readonly roleConflicts: readonly string[];
  /** Fachliche Rolle des gewählten Datumswerts. */
  readonly selectedRole: 'ausstellungsdatum' | 'abrechnungstag' | 'abrechnungsmonat' | 'fehlt';
  /** Erfolgreich angewandte Datumsregel aus dem Datenrepository (Issue #20). */
  readonly ruleId: string | null;
  /** Eine Datumsregel wurde tatsächlich angewendet. */
  readonly ruleApplied: boolean;
  /** Konkreter, datensparsammer Grund für Anwendung oder Ablehnung der Regel. */
  readonly ruleReason: string | null;
  /** Eindeutig belegter Abrechnungsmonat im Format JJJJ-MM. */
  readonly billingMonth: string | null;
  /** Herkunft des Archivdatums, etwa „Archivdatum aus Abrechnungsmonat“. */
  readonly dateOrigin: string | null;
  /** Nachvollziehbare, datensparsame Begründung der Auswahl. */
  readonly selectionReason: string;
  /** Kategorien verworfener Datumskandidaten ohne Werte oder Namen. */
  readonly discardedCandidates: readonly string[];
  /** Das Datum ist nicht gesichert; die Klassifikation bleibt mit Prüfhinweis nutzbar. */
  readonly reviewRequired: boolean;
  /** Datensparsammer Grund für den Prüfbedarf. */
  readonly reviewReason: string | null;
}

export interface PersonDiagnostics {
  readonly issuer: string | null;
  readonly recipient: string | null;
  readonly affectedPersons: readonly string[];
  readonly excludedArchivePersons: readonly string[];
  readonly direction: string;
  readonly correspondent: string | null;
  readonly correspondentRole: CorrespondenceRole;
  /** Datensparsame Ablehnungsgründe der OCR-Belegprüfung. */
  readonly evidenceRejections: readonly string[];
}

export interface TitleDiagnostics {
  readonly originalSubject: string;
  readonly cleanedSubject: string;
  readonly fallbackUsed: boolean;
  readonly rule: string;
  readonly removedPersonNames: readonly string[];
}
export interface ClassificationTrace {
  readonly version: 1;
  readonly model: string;
  readonly snapshotCommit: string;
  readonly startedAt: string;
  mode: ClassifierMode;
  /** Maschinenlesbare OCR-Qualitätsdiagnose ohne Dokumenttext. */
  ocr: {
    readonly quality: OcrQuality;
    readonly characters: number;
    readonly letters: number;
    readonly digits: number;
    readonly meaningfulWords: number;
    readonly reason: string;
    readonly required: boolean;
  };
  /** Sekundäre Evidenz aus Dateiname und vorhandenem Titel, ausschließlich datensparsam. */
  secondaryEvidence: {
    readonly fileNamePresent: boolean;
    readonly fileNameHints: readonly string[];
    readonly existingTitleHints: readonly string[];
    readonly used: boolean;
  };
  /** Transparente Entscheidung inklusive Rückfall und Alternativen. */
  decision: {
    readonly mode: ClassifierMode;
    readonly fallbackUsed: boolean;
    readonly fallbackKind: FallbackKind;
    readonly fallbackReason: string | null;
    readonly uncertainty: boolean;
    readonly alternatives: readonly string[];
    readonly modelCandidateId: string | null;
    readonly modelCode: string | null;
    readonly acceptedCode: string | null;
    readonly fallbackCodeConfigured: string | null;
    readonly fallbackCodeValid: boolean;
    readonly missingFallback: boolean;
  } | null;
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
    /** Anzahl tatsächlich in der Übersicht enthaltener Positionen (Gruppen/Sachgruppen/Untergruppen). */
    overviewEntries: number;
  };
  readonly modelCalls: DiagnosticModelCall[];
  facts: DocumentFacts | null;
  factsValidation: ValidationDetail | null;
  /** Datenschutzgerechte Hinweise auf deterministische Reparaturen. */
  normalizationWarnings: readonly string[];
  suggestedGroups: SuggestedGroupDiagnostics | null;
  /** Vorgeschlagene konkrete Positionen einschließlich Untergruppen. */
  suggestedPositions: SuggestedPositionDiagnostics | null;
  /** Verwendete fachliche Hinweise des aktiven Snapshots. */
  classificationHints: readonly { code: string; hint: string; usedInSelection: boolean }[];
  dates: DateDiagnostics | null;
  persons: PersonDiagnostics | null;
  titleWork: TitleDiagnostics | null;
  /** Erkannter und kanonischer Dokumenttyp aus dem Metadatenverzeichnis. */
  documentTypeResolution: {
    readonly recognized: string;
    readonly canonical: string;
    readonly ambiguous: boolean;
    readonly unknown: boolean;
    readonly matchedSynonym: string | null;
  } | null;
  /** Erkannte private Erstattungskonvention ohne Namen, Beträge oder OCR-Inhalt. */
  refund: {
    readonly detected: boolean;
    readonly settled: boolean;
    readonly application: boolean;
    readonly hintCodes: readonly string[];
    /** Kaufdatum des Anhangs, getrennt vom Dokumentdatum; im Export maskiert. */
    readonly receiptDate: string | null;
    readonly reason: string;
  } | null;
  /** Deterministisch abgeleitete Tags inklusive ACL und Regelbegründung. */
  tagProposal: {
    readonly tags: readonly string[];
    readonly personTags: readonly string[];
    readonly aclTag: string | null;
    readonly aclRule: string | null;
    readonly warnings: readonly string[];
    readonly reviewRequired: boolean;
  } | null;
  readonly search: {
    queries: string[];
    candidates: DiagnosticCandidate[];
    filtered: { code: string; query: string; reason: string }[];
    originCounts: Readonly<Record<SearchOrigin, number>>;
    /** Tatsächliche Anzahl Suchanfragen nach Zusammenführung und Bereinigung. */
    queryCount: number;
    /** Anzahl entfernter sensitiver Suchbegriffe. */
    sensitiveTermsRemoved: number;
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
    /** Fachlicher Konflikt mit einem stärker belegten Kandidaten. */
    conflict: string | null;
    /** Begründung der abweichenden Auswahl aus der Modellantwort. */
    deviationJustification: string | null;
    /** Entscheidungsprofil und Rückfallinformationen (Issue #33). */
    decisionMode?: ClassifierMode;
    fallbackUsed?: boolean;
    fallbackKind?: FallbackKind;
    fallbackReason?: string | null;
    alternatives?: readonly string[];
    modelCandidateId?: string | null;
    modelCode?: string | null;
  } | null;
  readonly validation: { id: string; label: string; passed: boolean | null; detail: string }[];
  readonly skippedRules: string[];
  expected: {
    code: string | null;
    matches: boolean | null;
    documentDate?: string | null;
    documentDateMatches?: boolean | null;
    correspondent?: string | null;
    correspondentMatches?: boolean | null;
    title?: string | null;
    titleMatches?: boolean | null;
  };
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
      overviewEntries: 0,
    },
    modelCalls: [],
    facts: null,
    factsValidation: null,
    normalizationWarnings: [],
    suggestedGroups: null,
    suggestedPositions: null,
    classificationHints: [],
    dates: null,
    persons: null,
    titleWork: null,
    documentTypeResolution: null,
    refund: null,
    tagProposal: null,
    search: {
      queries: [],
      candidates: [],
      filtered: [],
      originCounts: { hierarchie: 0, lexikalisch: 0, einzelakte: 0 },
      queryCount: 0,
      sensitiveTermsRemoved: 0,
    },
    mode: 'strict',
    ocr: {
      quality: input.content.trim() === '' ? 'empty' : 'readable',
      characters: input.content.length,
      letters: 0,
      digits: 0,
      meaningfulWords: 0,
      reason: 'nicht geprüft',
      required: false,
    },
    secondaryEvidence: {
      fileNamePresent: Boolean(input.fileName?.trim()),
      fileNameHints: [],
      existingTitleHints: [],
      used: false,
    },
    decision: null,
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
      readonly issueDateSource?: DocumentDateSource;
      /** Das Dokumentdatum konnte nicht gesichert werden; Paperless erhält einen leeren Wert. */
      readonly dateUncertain: boolean;
      /** Datensparsammer Grund des Prüfbedarfs, ohne Datumswerte. */
      readonly dateReviewReason: string | null;
      readonly correspondentRole?: CorrespondenceRole;
      readonly personTags?: readonly string[];
      readonly aclTag?: string;
      readonly aclRule?: string;
      readonly canonicalDocumentType?: string;
      readonly warnings?: readonly string[];
      readonly snapshotCommit: string;
      readonly candidates: readonly ClassificationCandidate[];
      /** Entscheidungsprofil und transparente Rückfallkennzeichnung (Issue #33). */
      readonly decisionMode?: ClassifierMode;
      readonly uncertain?: boolean;
      readonly fallback?: FallbackInfo;
      readonly ocrQuality?: OcrQuality;
    }
  | {
      readonly kind: 'review';
      readonly message: string;
      readonly code: 'classification_review_required';
      readonly decisionMode?: ClassifierMode;
      readonly reasonCode?: string;
      readonly uncertain?: boolean;
      readonly ocrQuality?: OcrQuality;
      readonly alternatives?: readonly string[];
      readonly fallbackMissing?: boolean;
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
  /** Geschützte Personenidentitäten mit Tag-Namen und Namensvarianten. */
  readonly personIdentities?: readonly PersonIdentity[] | undefined;
  /** Ergebnis-Tag für tatsächlich gemeinsame Familienangelegenheiten. */
  readonly familyPersonTag?: string | undefined;
  /** Entscheidungsprofil; Standard ist das Best-Effort-Profil der automatischen Ablage. */
  readonly mode?: ClassifierMode;
  /** Konfigurierte, im Snapshot zu validierende Auffangposition für fachliche Rückfälle. */
  readonly fallbackCode?: string | undefined;
  /** Vorhandener Dokumenttitel als sekundäre Evidenz, nur wenn tatsächlich übermittelt. */
  readonly existingTitle?: string | null | undefined;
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
