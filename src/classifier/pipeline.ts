import type { PlanService } from '../data/index.js';
import type { PlanNode } from '../data/types.js';
import {
  buildCompactPlanOverview,
  buildFactsJsonSchema,
  buildSelectionJsonSchema,
  buildSelectionPayload,
  EXTRACTION_SYSTEM_PROMPT,
  prepareExtractionUserContent,
  SELECTION_SYSTEM_PROMPT,
  validateExtractedFactsDetailed,
  type PaperlessDocumentInput,
} from './prompt.js';
import { buildCandidates } from './candidates.js';
import {
  actionableEvents,
  resolveCorrespondence,
  resolveIdentityTags,
  resolvePersons,
  titleFor,
} from './persons.js';
import {
  assessOcrQuality,
  correspondentOnlyInLocationRole,
  documentFunctionEvidenced,
  hasIssueDateRoleInOcr,
  ocrIllegible,
  redactedFirmPlaceholder,
} from './ocr-evidence.js';
import { extractFileNameHints, extractTitleHints } from './secondary-evidence.js';
import { filingParentFallback, selectFallback, validateFallbackCode } from './fallback.js';
import { detectRefundEvidence, isGenericCorrespondentRole } from './refunds.js';
import { resolveDocumentDate } from './dates.js';
import { evaluateDateRules } from './date-rules.js';
import { buildSubject } from './title.js';
import { resolveDocumentType } from './metadata.js';
import { deriveTags } from './tags.js';
import type {
  ClassificationCandidate,
  ClassificationResult,
  ClassificationTrace,
  ClassifierMode,
  ClassifierOptions,
  DocumentFacts,
  FallbackInfo,
  FallbackKind,
  ModelClient,
  OcrQuality,
  SearchOrigin,
} from './types.js';

interface Selection {
  candidateId: string | null;
  reason: string;
  alternativeId: string | null;
  ambiguous: boolean;
}

type ReviewResult = Extract<ClassificationResult, { kind: 'review' }>;
type ReviewDetails = Omit<ReviewResult, 'kind' | 'code' | 'message'>;

function parseJson(content: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(content);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function review(message: string, details: ReviewDetails = {}): ClassificationResult {
  return { kind: 'review', code: 'classification_review_required', message, ...details };
}

function fallbackInfo(
  used: boolean,
  kind: FallbackKind,
  reason: string | null,
  alternatives: readonly string[] = [],
): FallbackInfo {
  return { used, kind, reason, alternatives };
}

/** Ergänzt datensparsame Ablehnungsgründe, ohne das Ergebnis zu verändern. */
function recordRejection(trace: ClassificationTrace | undefined, reason: string): void {
  if (!trace?.selection || !reason) return;
  if (!trace.selection.rejectionReasons.includes(reason))
    trace.selection.rejectionReasons = [...trace.selection.rejectionReasons, reason];
}

function finishReview(
  trace: ClassificationTrace | undefined,
  outcome: ClassificationResult,
  started: number,
  rejectionReason?: string,
): ClassificationResult {
  if (trace && rejectionReason) {
    if (!trace.selection) {
      trace.selection = {
        offered: [],
        candidateId: null,
        code: null,
        reason: null,
        alternativeId: null,
        ambiguous: false,
        accepted: false,
        acceptedCode: null,
        rejectionReasons: [],
        validation: null,
        conflict: null,
        deviationJustification: null,
      };
    }
    trace.selection.rejectionReasons = [...trace.selection.rejectionReasons, rejectionReason];
    trace.selection.accepted = false;
    trace.selection.acceptedCode = null;
  }
  finishTrace(trace, outcome, started);
  return outcome;
}

function updateDecision(
  trace: ClassificationTrace | undefined,
  decision: NonNullable<ClassificationTrace['decision']>,
): void {
  if (!trace) return;
  trace.decision = decision;
  if (trace.selection) {
    trace.selection.decisionMode = decision.mode;
    trace.selection.fallbackUsed = decision.fallbackUsed;
    trace.selection.fallbackKind = decision.fallbackKind;
    trace.selection.fallbackReason = decision.fallbackReason;
    trace.selection.alternatives = decision.alternatives;
    trace.selection.modelCandidateId = decision.modelCandidateId;
    trace.selection.modelCode = decision.modelCode;
  }
}

function safeFactsForUnreadable(): DocumentFacts {
  return {
    mainConcern: '',
    searchTerms: [],
    documentType: '',
    language: 'unknown',
    direction: 'unknown',
    counterparty: null,
    subjects: [],
    issueDate: null,
    referencePeriod: null,
    subject: '',
    additionalInformation: [],
    objects: [],
    privateContext: true,
    ambiguous: false,
    events: [],
    abstractTerms: [],
    concreteTerms: [],
    documentTypeSynonyms: [],
    suggestedGroups: [],
    suggestedPositions: [],
    groupRationale: '',
    secondaryInformation: [],
    preciseDocumentType: null,
    jointContext: 'none',
    taxRelevant: null,
    actionRequired: null,
    dates: null,
  };
}

async function classifyDocumentPipeline(
  input: PaperlessDocumentInput,
  plan: PlanService,
  model: ModelClient,
  options: ClassifierOptions,
  signal: AbortSignal,
  trace?: ClassificationTrace,
): Promise<ClassificationResult> {
  const totalStarted = Date.now();
  const mode: ClassifierMode = options.mode ?? 'best-effort';
  const bestEffort = mode === 'best-effort';
  const temperature = options.temperature ?? 0;
  const ocrAssessment = assessOcrQuality(input.content);
  const configuredFallback = options.fallbackCode?.trim() || null;
  const fallbackNode = validateFallbackCode(plan, configuredFallback);
  const fileNameHints = extractFileNameHints(input.fileName);
  const titleHints = extractTitleHints(input.existingTitle ?? options.existingTitle ?? null);
  const secondaryHints = [...new Set([...titleHints, ...fileNameHints])].slice(0, 12);
  if (trace) {
    trace.mode = mode;
    trace.ocr = {
      quality: ocrAssessment.quality,
      characters: ocrAssessment.characters,
      letters: ocrAssessment.letters,
      digits: ocrAssessment.digits,
      meaningfulWords: ocrAssessment.meaningfulWords,
      reason: ocrAssessment.reason,
      required: ocrAssessment.quality !== 'readable',
    };
    trace.secondaryEvidence = {
      fileNamePresent: Boolean(input.fileName?.trim()),
      fileNameHints,
      existingTitleHints: titleHints,
      used: false,
    };
  }
  const overview = buildCompactPlanOverview(plan.snapshot);
  const documentInput: PaperlessDocumentInput = {
    ...input,
    existingTitle: input.existingTitle ?? options.existingTitle ?? null,
  };
  const prepared = prepareExtractionUserContent(
    documentInput,
    overview,
    options.archiveMembers,
    options.aliases,
  );
  if (trace) {
    trace.extraction.overviewCharacters = overview.characters;
    trace.extraction.overviewTruncated = overview.truncated;
    trace.extraction.instructionsTruncated = prepared.instructionsTruncated;
    trace.extraction.membersProvided = prepared.membersProvided;
    trace.extraction.overviewEntries = overview.entries;
    if (overview.truncated) trace.input.truncations.push('Aktenplanübersicht gekürzt.');
    if (prepared.instructionsTruncated)
      trace.input.truncations.push('Paperless-Metadatenhinweise gekürzt.');
  }

  const extractionStarted = Date.now();
  let extraction: Awaited<ReturnType<ModelClient['complete']>>;
  try {
    extraction = await model.complete(
      [
        { role: 'system', content: EXTRACTION_SYSTEM_PROMPT },
        { role: 'user', content: prepared.content },
      ],
      buildFactsJsonSchema(plan.snapshot),
      signal,
      1200,
      temperature,
    );
  } catch (error) {
    if (trace) {
      trace.modelCalls.push({
        step: 'facts',
        model: trace.model,
        durationMs: Date.now() - extractionStarted,
        promptTokens: 0,
        completionTokens: 0,
        validation: null,
        error: safeMessage(error, signal),
        temperature,
      });
      trace.error = {
        step: 'facts',
        category: providerCategory(error, signal),
        message: safeMessage(error, signal),
      };
      finishTraceFailure(trace, signal, totalStarted);
    }
    throw error;
  }
  trace?.modelCalls.push({
    step: 'facts',
    model: trace.model,
    durationMs: Date.now() - extractionStarted,
    promptTokens: extraction.promptTokens ?? 0,
    completionTokens: extraction.completionTokens ?? 0,
    validation: null,
    error: null,
    temperature,
  });

  const rawFacts = parseJson(extraction.content);
  const factValidation = validateExtractedFactsDetailed(rawFacts ?? {}, {
    today: input.today,
    snapshot: plan.snapshot,
    members: options.archiveMembers,
    aliases: options.aliases,
    archiveFamily: options.archiveFamily ?? '',
    bestEffort,
  });
  let facts = rawFacts === null ? null : factValidation.facts;
  const violations =
    rawFacts === null ? ['Die Modellantwort ist kein gültiges JSON.'] : factValidation.violations;
  const validationDetail = {
    valid: facts !== null,
    violations,
    schemaDeviations: factValidation.schemaDeviations,
    normalizations: factValidation.normalizations,
    discarded: factValidation.discarded,
  };
  if (trace) trace.normalizationWarnings = [...factValidation.warnings];
  if (!facts) {
    if (trace?.modelCalls.at(-1)) trace.modelCalls.at(-1)!.validation = validationDetail;
    if (trace) {
      trace.factsValidation = validationDetail;
      trace.error = {
        step: 'facts',
        category: rawFacts === null ? 'invalid_model_response' : 'extraction_schema_violation',
        message:
          rawFacts === null
            ? 'Die Modellantwort ist kein gültiges JSON.'
            : 'Die Modellantwort verletzt das Faktenextraktionsschema.',
      };
    }
    const outcome: ClassificationResult = {
      kind: 'technical_error',
      code: 'invalid_model_response',
      message: 'Die Dokumentanalyse konnte nicht ausgewertet werden.',
    };
    finishTrace(trace, outcome, totalStarted);
    return outcome;
  }
  if (trace?.modelCalls.at(-1)) trace.modelCalls.at(-1)!.validation = validationDetail;
  if (trace) {
    trace.facts = facts;
    trace.factsValidation = validationDetail;
    trace.suggestedGroups = factValidation.suggestedGroups;
    trace.suggestedPositions = factValidation.suggestedPositions;
    trace.search.sensitiveTermsRemoved = factValidation.sensitiveTermsRemoved;
  }

  // OCR-Qualität und Funktionsbeleg werden getrennt von fachlicher Unsicherheit
  // ausgewiesen. Ein lesbarer Kurztext wird nicht durch eine zu strenge Heuristik
  // verworfen; bei tatsächlich unleserlichem Inhalt werden keine Personen, Daten,
  // Korrespondenten oder Sachverhalte halluziniert.
  const functionEvidenced = documentFunctionEvidenced(input.content, facts);
  const unreadable = ocrAssessment.quality !== 'readable' && !functionEvidenced;
  const unreadableTriggered = bestEffort
    ? unreadable
    : input.content.trim() !== '' && ocrIllegible(input.content) && !functionEvidenced;
  if (unreadableTriggered) {
    markRule(
      trace,
      'ocr-function-evidence',
      'Dokumentfunktion im OCR belegt',
      false,
      'Der OCR-Text ist praktisch unleserlich; keine Dokumentfunktion belegt.',
    );
    if (trace) trace.ocr = { ...trace.ocr, required: true };
    if (!bestEffort) {
      return finishReview(
        trace,
        review(
          'Der Dokumenttext ist praktisch unleserlich; die Dokumentfunktion ist nicht belegt.',
        ),
        totalStarted,
        'Dokumentfunktion im OCR-Text nicht belegt',
      );
    }
    const safeFacts = safeFactsForUnreadable();
    const typeResolution = resolveDocumentType('', [], plan.snapshot, null);
    const identityResolution = resolveIdentityTags(safeFacts, options, plan.snapshot, null);
    const tagProposal = deriveTags(
      safeFacts,
      typeResolution,
      identityResolution,
      input.today,
      plan.snapshot,
      (options.personIdentities ?? []).map((identity) => identity.tag),
      false,
      true,
      null,
      true,
    );
    const decision = {
      mode,
      fallbackUsed: Boolean(fallbackNode),
      fallbackKind: (fallbackNode ? 'unreadable' : 'none') as FallbackKind,
      fallbackReason: 'ocr_unreadable',
      uncertainty: true,
      alternatives: [] as readonly string[],
      modelCandidateId: null,
      modelCode: null,
      acceptedCode: fallbackNode?.code ?? null,
      fallbackCodeConfigured: configuredFallback,
      fallbackCodeValid: fallbackNode !== null,
      missingFallback: fallbackNode === null,
    } satisfies NonNullable<ClassificationTrace['decision']>;
    updateDecision(trace, decision);
    if (trace) {
      trace.tagProposal = {
        tags: tagProposal.tags,
        personTags: tagProposal.personTags,
        aclTag: tagProposal.aclTag,
        aclRule: tagProposal.aclRule,
        warnings: tagProposal.warnings,
        reviewRequired: tagProposal.reviewRequired,
      };
      trace.selection = {
        offered: [],
        candidateId: null,
        code: null,
        reason: null,
        alternativeId: null,
        ambiguous: false,
        accepted: fallbackNode !== null,
        acceptedCode: fallbackNode?.code ?? null,
        rejectionReasons: ['OCR-Text unleserlich; keine Funktions- oder Personendaten übernommen.'],
        validation: null,
        conflict: null,
        deviationJustification: null,
        decisionMode: mode,
        fallbackUsed: Boolean(fallbackNode),
        fallbackKind: fallbackNode ? 'unreadable' : 'none',
        fallbackReason: 'ocr_unreadable',
        alternatives: [],
        modelCandidateId: null,
        modelCode: null,
      };
    }
    if (!fallbackNode) {
      return finishReview(
        trace,
        review(
          'Der Dokumenttext ist unleserlich; es ist keine gültige Auffangposition konfiguriert. Bitte Auffangposition im Snapshot/Aktenplan prüfen.',
          {
            decisionMode: mode,
            reasonCode: 'ocr_unreadable',
            uncertain: true,
            ocrQuality: ocrAssessment.quality,
            alternatives: [],
            fallbackMissing: true,
          },
        ),
        totalStarted,
        'OCR-Text unleserlich und keine gültige Auffangposition',
      );
    }
    const title = titleFor(fallbackNode.code, '', null, 'Unleserliches Dokument');
    const outcome: ClassificationResult = {
      kind: 'classified',
      code: fallbackNode.code,
      title,
      documentDate: '',
      correspondent: null,
      documentType: null,
      language: 'unknown',
      tags: tagProposal.tags,
      personTags: tagProposal.personTags,
      aclTag: tagProposal.aclTag,
      aclRule: tagProposal.aclRule,
      warnings: [
        ...tagProposal.warnings,
        'OCR-Text unleserlich; nur validierte Auffangposition verwendet, keine Personendaten oder Metadaten erraten.',
      ],
      customFields: [{ field_name: 'Aktenzeichen', value: fallbackNode.code }],
      events: [],
      facts: safeFacts,
      issueDateSource: 'fehlt',
      dateUncertain: true,
      dateReviewReason: 'OCR-Text unleserlich; keine Datumsangabe übernommen.',
      correspondentRole: 'none',
      snapshotCommit: plan.snapshot.commit,
      candidates: [],
      decisionMode: mode,
      uncertain: true,
      fallback: fallbackInfo(true, 'unreadable', 'ocr_unreadable', []),
      ocrQuality: ocrAssessment.quality,
    };
    markRule(
      trace,
      'snapshot-existence',
      'Aktenzeichen im Snapshot vorhanden',
      true,
      fallbackNode.code,
    );
    markRule(
      trace,
      'tag-proposal',
      'Tag- und ACL-Vorschlag',
      !tagProposal.reviewRequired,
      tagProposal.warnings.join(' '),
    );
    finishTrace(trace, outcome, totalStarted);
    return outcome;
  }
  markRule(
    trace,
    'ocr-function-evidence',
    'Dokumentfunktion im OCR belegt',
    true,
    'Der OCR-Text ist leserlich oder die Dokumentfunktion ist belegt.',
  );

  // Keine hartcodierten Aktenzeichen, Namen oder Organisationen: die private
  // Erstattungskonvention kommt aus Snapshot-Hinweisen und geschützter Konfiguration.
  const refund = detectRefundEvidence(facts, input.content, options, plan.snapshot);
  if (trace)
    trace.refund = {
      detected: refund.detected,
      settled: refund.settled,
      application: refund.application,
      hintCodes: refund.hintCodes,
      receiptDate: refund.receiptDate,
      reason: refund.reason,
    };

  const dateResolution = resolveDocumentDate(facts, input.today, input.content);
  const discardedDateCandidates = [...dateResolution.diagnostics.discardedCandidates];
  if (
    factValidation.discarded.some((entry) => entry.includes('Ausstellungsdatum ungültig')) &&
    !discardedDateCandidates.some((entry) => entry.includes('ungültiger Kalendertag'))
  )
    discardedDateCandidates.push('Explizites Ausstellungsdatum: ungültiger Kalendertag');
  if (trace) {
    trace.dates = { ...dateResolution.diagnostics, discardedCandidates: discardedDateCandidates };
    if (dateResolution.source === 'abgeleitet:abrechnungszeitraum')
      trace.normalizationWarnings = [
        ...trace.normalizationWarnings,
        'Dokumentdatum aus einem belegten Kalendertag des Abrechnungszeitraums abgeleitet (kein explizites Ausstellungsdatum).',
      ];
  }
  if (dateResolution.conflicts.length) {
    markRule(
      trace,
      'date-plausibility',
      'Zeitliche Plausibilität',
      false,
      dateResolution.conflicts.join(' '),
    );
  } else {
    markRule(
      trace,
      'date-plausibility',
      'Zeitliche Plausibilität',
      true,
      `Dokumentdatum ${dateResolution.date ?? 'fehlt'} (${dateResolution.source}).`,
    );
  }
  let dateUncertain = dateResolution.uncertain;
  let documentDate = dateResolution.date ?? '';
  if (dateUncertain && trace) {
    trace.normalizationWarnings = [
      ...trace.normalizationWarnings,
      dateResolution.rejectionReason ?? 'Dokumentdatum nicht gesichert; Prüfung erforderlich.',
    ];
  }
  markRule(
    trace,
    'date-valid',
    'Dokumentdatum gültig',
    !dateUncertain,
    dateUncertain
      ? (dateResolution.rejectionReason ?? 'Kein gesicherter Datumswert; leeres Datum ausgegeben.')
      : `${dateResolution.date ?? ''} (${dateResolution.source})`,
  );
  const typeResolution = resolveDocumentType(
    facts.documentType,
    facts.documentTypeSynonyms ?? [],
    plan.snapshot,
    facts.preciseDocumentType,
  );
  // Abgewickelte private Erstattungen sind Abrechnungen, echte Anträge Anträge.
  // Die kanonischen Namen stammen aus dem aktiven Metadatenverzeichnis.
  let effectiveType = typeResolution;
  if (refund.detected) {
    const targetName = refund.settled ? 'Abrechnung' : refund.application ? 'Antrag' : null;
    const target = plan.snapshot.metadata.documentTypes.find((entry) => entry.name === targetName);
    const needsMapping = refund.application
      ? typeResolution.canonical !== 'Antrag'
      : typeResolution.canonical !== 'Abrechnung';
    // Ein unsicherer oder mehrdeutiger Typ behält seinen Prüfbedarf; die
    // Erstattungskonvention senkt die Review-Schwelle nicht pauschal.
    if (target && needsMapping && !typeResolution.unknown && !typeResolution.ambiguous) {
      effectiveType = {
        ...typeResolution,
        canonical: target.name,
      };
      if (trace)
        trace.documentTypeResolution = {
          recognized: effectiveType.precise,
          canonical: effectiveType.canonical,
          ambiguous: effectiveType.ambiguous,
          unknown: effectiveType.unknown,
          matchedSynonym: effectiveType.matchedSynonym,
        };
    }
  }
  if (trace && effectiveType === typeResolution)
    trace.documentTypeResolution = {
      recognized: typeResolution.precise,
      canonical: typeResolution.canonical,
      ambiguous: typeResolution.ambiguous,
      unknown: typeResolution.unknown,
      matchedSynonym: typeResolution.matchedSynonym,
    };
  let uncertaintyReasons: string[] = [];
  if (facts.ambiguous) {
    uncertaintyReasons.push('main_concern_ambiguous');
    markRule(
      trace,
      'facts-unambiguous',
      'Hauptanliegen eindeutig',
      false,
      'Extraktion markiert den Inhalt als mehrdeutig.',
    );
    if (!bestEffort) {
      return finishReview(
        trace,
        review('Das Hauptanliegen des Dokuments ist nicht eindeutig.'),
        totalStarted,
      );
    }
  } else {
    markRule(
      trace,
      'facts-unambiguous',
      'Hauptanliegen eindeutig',
      true,
      'Extraktion markiert den Inhalt als eindeutig.',
    );
  }
  // Ein unsicheres Datum intern als unbekannt führen, aber alle weiteren Prüfungen
  // und die Kandidatensuche fortsetzen (Issue #18).
  facts = {
    ...facts,
    issueDate: dateUncertain ? null : dateResolution.date,
    issueDateSource: dateUncertain ? 'fehlt' : dateResolution.source,
  };
  if (!facts.subjects.every((subject) => subject.length > 0)) {
    markRule(
      trace,
      'person-facts-present',
      'Personenangaben nicht leer',
      false,
      'Mindestens eine Personenangabe ist leer.',
    );
    if (!bestEffort) {
      return finishReview(
        trace,
        review('Der Personen- oder Familienbezug ist nicht eindeutig.'),
        totalStarted,
      );
    }
    facts = { ...facts, subjects: facts.subjects.filter((subject) => subject.length > 0) };
  } else {
    markRule(
      trace,
      'person-facts-present',
      'Personenangaben nicht leer',
      true,
      'Extrahierte Personenangaben sind nicht leer.',
    );
  }
  const validGroups = factValidation.suggestedGroups?.valid.length ?? 0;
  markRule(
    trace,
    'suggested-groups',
    'Sachgruppenvorauswahl gültig',
    null,
    validGroups
      ? `${validGroups} gültige Sachgruppen aus dem Snapshot; unabhängige Suche bleibt aktiv.`
      : 'Keine gültigen Sachgruppen; die lexikalische Suche übernimmt.',
  );

  const { candidates, diagnostics } = buildCandidates(
    plan,
    facts,
    options.maxCandidates,
    trace,
    refund,
    { secondaryHints, expanded: bestEffort },
  );
  if (trace) {
    trace.secondaryEvidence = {
      ...trace.secondaryEvidence,
      used:
        secondaryHints.length > 0 &&
        secondaryHints.some((hint) => trace.search.queries.some((query) => query.includes(hint))),
    };
  }
  if (candidates.length === 0) {
    markRule(
      trace,
      'candidates-available',
      'Kandidaten vorhanden',
      false,
      'Es wurden keine Kandidaten erzeugt.',
    );
    if (!bestEffort) {
      return finishReview(
        trace,
        review('Im aktiven Aktenplan wurde kein passender Treffer gefunden.'),
        totalStarted,
      );
    }
    updateDecision(trace, {
      mode,
      fallbackUsed: Boolean(fallbackNode),
      fallbackKind: fallbackNode ? 'fallback-position' : 'none',
      fallbackReason: 'no_candidates',
      uncertainty: true,
      alternatives: [],
      modelCandidateId: null,
      modelCode: null,
      acceptedCode: fallbackNode?.code ?? null,
      fallbackCodeConfigured: configuredFallback,
      fallbackCodeValid: fallbackNode !== null,
      missingFallback: fallbackNode === null,
    });
    if (trace) {
      trace.selection = {
        offered: [],
        candidateId: null,
        code: null,
        reason: null,
        alternativeId: null,
        ambiguous: false,
        accepted: Boolean(fallbackNode),
        acceptedCode: fallbackNode?.code ?? null,
        rejectionReasons: ['Keine Kandidaten gefunden.'],
        validation: null,
        conflict: null,
        deviationJustification: null,
        decisionMode: mode,
        fallbackUsed: Boolean(fallbackNode),
        fallbackKind: fallbackNode ? 'fallback-position' : 'none',
        fallbackReason: 'no_candidates',
        alternatives: [],
        modelCandidateId: null,
        modelCode: null,
      };
    }
    if (!fallbackNode) {
      return finishReview(
        trace,
        review(
          'Im aktiven Aktenplan wurde kein passender Treffer gefunden; es ist keine gültige Auffangposition konfiguriert. Bitte Aktenplan oder Auffangposition prüfen.',
          {
            decisionMode: mode,
            reasonCode: 'fallback_position_missing',
            uncertain: true,
            ocrQuality: ocrAssessment.quality,
            alternatives: [],
            fallbackMissing: true,
          },
        ),
        totalStarted,
        'Keine Kandidaten und keine gültige Auffangposition',
      );
    }
    return buildClassifiedOutcome({
      plan,
      input,
      facts,
      options,
      node: fallbackNode,
      candidates,
      refund,
      dateResolution,
      documentDate,
      dateUncertain,
      effectiveType,
      trace,
      totalStarted,
      mode,
      uncertaintyReasons: [...uncertaintyReasons, 'no_candidates'],
      fallback: fallbackInfo(true, 'fallback-position', 'no_candidates', []),
      ocrQuality: ocrAssessment.quality,
      priorRejections: ['Keine Kandidaten gefunden.'],
    });
  }
  markRule(
    trace,
    'candidates-available',
    'Kandidaten vorhanden',
    true,
    `${candidates.length} Kandidaten aus Commit ${plan.snapshot.commit}.`,
  );
  if (trace) {
    trace.search.queryCount = trace.search.queries.length;
    const hinted = new Map<string, string>();
    for (const candidate of candidates)
      if (candidate.classificationHint) hinted.set(candidate.code, candidate.classificationHint);
    for (const code of facts.suggestedPositions ?? []) {
      const hint = plan.snapshot.byCode.get(code)?.classificationHint;
      if (hint) hinted.set(code, hint);
    }
    trace.classificationHints = [...hinted].map(([code, hint]) => ({
      code,
      hint,
      usedInSelection: false,
    }));
  }
  if (trace)
    trace.selection = {
      offered: candidates,
      candidateId: null,
      code: null,
      reason: null,
      alternativeId: null,
      ambiguous: false,
      accepted: false,
      acceptedCode: null,
      rejectionReasons: [],
      validation: null,
      conflict: null,
      deviationJustification: null,
      decisionMode: mode,
    };
  if (
    refund.detected &&
    !candidates.some((candidate) => refund.hintCodes.includes(candidate.code))
  ) {
    const limitLoss = refund.hintCodes.some((code) =>
      trace?.search.filtered.some(
        (entry) => entry.code === code && entry.reason.includes('Kandidatenlimit'),
      ),
    );
    recordRejection(
      trace,
      limitLoss
        ? 'Erstattungsposition mit Fachhinweis im Kandidatenlimit verloren.'
        : 'Erstattungsposition mit Fachhinweis von der Suche nicht gefunden.',
    );
  }
  if (dateUncertain) {
    for (const reason of dateResolution.diagnostics.roleConflicts) recordRejection(trace, reason);
    recordRejection(
      trace,
      dateResolution.rejectionReason ?? 'Dokumentdatum nicht gesichert; Prüfung erforderlich.',
    );
  }

  const selectionStarted = Date.now();
  let selection: Awaited<ReturnType<ModelClient['complete']>>;
  try {
    selection = await model.complete(
      [
        { role: 'system', content: SELECTION_SYSTEM_PROMPT },
        { role: 'user', content: buildSelectionPayload(facts, candidates, refund) },
      ],
      buildSelectionJsonSchema(candidates),
      signal,
      500,
      temperature,
    );
  } catch (error) {
    if (trace) {
      trace.modelCalls.push({
        step: 'selection',
        model: trace.model,
        durationMs: Date.now() - selectionStarted,
        promptTokens: 0,
        completionTokens: 0,
        validation: null,
        error: safeMessage(error, signal),
        temperature,
      });
      trace.error = {
        step: 'selection',
        category: providerCategory(error, signal),
        message: safeMessage(error, signal),
      };
      finishTraceFailure(trace, signal, totalStarted);
    }
    throw error;
  }
  trace?.modelCalls.push({
    step: 'selection',
    model: trace.model,
    durationMs: Date.now() - selectionStarted,
    promptTokens: selection.promptTokens ?? 0,
    completionTokens: selection.completionTokens ?? 0,
    validation: null,
    error: null,
    temperature,
  });

  const rawSelection = parseJson(selection.content);
  const candidateIdValue = rawSelection?.['candidateId'];
  const reasonValue = rawSelection?.['reason'];
  const alternativeValue = rawSelection?.['alternativeCandidateId'];
  const ambiguousValue = rawSelection?.['ambiguous'];
  const parsed: Selection | null =
    rawSelection !== null &&
    typeof reasonValue === 'string' &&
    (candidateIdValue === null || typeof candidateIdValue === 'string')
      ? {
          candidateId: candidateIdValue,
          reason: reasonValue.slice(0, 400),
          alternativeId: typeof alternativeValue === 'string' ? alternativeValue : null,
          ambiguous: ambiguousValue === true,
        }
      : null;
  if (!parsed && !bestEffort) {
    const violations =
      rawSelection === null
        ? ['Die Modellantwort ist kein gültiges JSON.']
        : ['candidateId muss string oder null sein; reason muss string sein'];
    const outcome: ClassificationResult = {
      kind: 'technical_error',
      code: 'invalid_model_response',
      message: 'Die Dokumentanalyse konnte nicht ausgewertet werden.',
    };
    if (trace) {
      trace.selection!.validation = { valid: false, violations };
      trace.error = {
        step: 'selection',
        category: rawSelection === null ? 'invalid_model_response' : 'selection_schema_violation',
        message:
          rawSelection === null
            ? 'Die Modellantwort ist kein gültiges JSON.'
            : 'Die Modellantwort verletzt das Auswahlschema.',
      };
    }
    finishTrace(trace, outcome, totalStarted);
    return outcome;
  }

  // Normalisierung der Auswahl: stabile IDs werden getrimmt und case-insensitiv
  // aufgelöst; ein exakt angebotener Code darf als sichere Marke dienen. Fremde
  // IDs/Codes werden im Best-Effort-Profil niemals blind übernommen.
  let triggeredFallbackReason: string | null = null;
  let modelCandidateId: string | null = null;
  let modelCode: string | null = null;
  let parsedSelection: Selection | null = parsed;
  if (!parsedSelection) {
    const violations =
      rawSelection === null
        ? ['Die Modellantwort ist kein gültiges JSON.']
        : ['candidateId muss string oder null sein; reason muss string sein'];
    if (trace) {
      trace.selection!.validation = { valid: false, violations };
      trace.modelCalls.at(-1)!.validation = { valid: false, violations };
    }
    triggeredFallbackReason =
      rawSelection === null ? 'invalid_selection_json' : 'selection_schema_violation';
  } else {
    const rawCandidate = parsedSelection.candidateId;
    let normalizedCandidateId: string | null = null;
    let invalidCandidate = false;
    if (typeof rawCandidate === 'string' && rawCandidate.trim()) {
      const key = rawCandidate.trim();
      const byId = candidates.find(
        (candidate) => candidate.id.toLocaleLowerCase('de') === key.toLocaleLowerCase('de'),
      );
      const byCode = candidates.find(
        (candidate) => candidate.code.toLocaleLowerCase('de') === key.toLocaleLowerCase('de'),
      );
      if (byId) normalizedCandidateId = byId.id;
      else if (byCode) normalizedCandidateId = byCode.id;
      else invalidCandidate = true;
    }
    let normalizedAlternative: string | null = null;
    if (typeof parsedSelection.alternativeId === 'string' && parsedSelection.alternativeId.trim()) {
      const key = parsedSelection.alternativeId.trim();
      normalizedAlternative =
        candidates.find(
          (candidate) => candidate.id.toLocaleLowerCase('de') === key.toLocaleLowerCase('de'),
        )?.id ??
        candidates.find(
          (candidate) => candidate.code.toLocaleLowerCase('de') === key.toLocaleLowerCase('de'),
        )?.id ??
        null;
    }
    parsedSelection = {
      ...parsedSelection,
      candidateId: normalizedCandidateId,
      alternativeId: normalizedAlternative,
    };
    if (invalidCandidate) triggeredFallbackReason = 'invalid_candidate_id';
    if (normalizedCandidateId) {
      const offered = candidates.find((candidate) => candidate.id === normalizedCandidateId);
      modelCandidateId = normalizedCandidateId;
      modelCode = offered?.code ?? null;
    }
    if (trace) {
      trace.selection!.candidateId = rawCandidate;
      trace.selection!.reason = parsedSelection.reason;
      trace.selection!.alternativeId = parsedSelection.alternativeId;
      trace.selection!.ambiguous = parsedSelection.ambiguous;
      trace.selection!.deviationJustification = parsedSelection.reason;
      trace.selection!.validation = { valid: !invalidCandidate, violations: [] };
      trace.modelCalls.at(-1)!.validation = {
        valid: !invalidCandidate,
        violations: invalidCandidate ? ['candidateId gehört nicht zum Kandidatenangebot'] : [],
      };
    }
  }

  let selectedNode: PlanNode | null = null;
  let selectedCandidate: (typeof candidates)[number] | null = null;
  let fallback: FallbackInfo = fallbackInfo(false, 'model', null, []);
  const priorRejections: string[] = [];
  const chosenFallback = (
    selectionFallback: NonNullable<ReturnType<typeof selectFallback>>,
  ): void => {
    const node = plan.snapshot.byCode.get(selectionFallback.code);
    if (!node) return;
    selectedNode = node;
    selectedCandidate = candidates.find((candidate) => candidate.code === node.code) ?? null;
    fallback = fallbackInfo(
      true,
      selectionFallback.kind,
      triggeredFallbackReason
        ? `${triggeredFallbackReason}:${selectionFallback.reason}`
        : selectionFallback.reason,
      selectionFallback.alternatives,
    );
  };
  const chooseFallback = (): boolean => {
    const selectionFallback = selectFallback({
      plan,
      facts,
      offered: candidates,
      fallbackCode: options.fallbackCode,
      diagnostics,
    });
    if (!selectionFallback) return false;
    chosenFallback(selectionFallback);
    return selectedNode !== null;
  };

  if (parsedSelection?.candidateId === null && !triggeredFallbackReason) {
    if (!bestEffort) {
      markRule(
        trace,
        'offered-candidate',
        'Auswahl gehört zum Kandidatenangebot',
        null,
        'KI hat candidateId=null gewählt.',
      );
      return finishReview(
        trace,
        review('Die Zuordnung ist anhand der vorhandenen Treffer nicht eindeutig.'),
        totalStarted,
        'KI ohne Auswahl',
      );
    }
    triggeredFallbackReason = 'model_abstained';
  }

  if (!triggeredFallbackReason && parsedSelection?.candidateId) {
    const offered = candidates.find((candidate) => candidate.id === parsedSelection.candidateId);
    if (!offered) triggeredFallbackReason = 'invalid_candidate_id';
    else {
      if (trace) trace.selection!.code = offered.code;
      const selectedSupport = diagnostics.find((candidate) => candidate.code === offered.code);
      const stronger = diagnostics
        .filter(
          (candidate) =>
            candidate.code !== offered.code && candidate.evidenceParts.exactKeyword > 0,
        )
        .sort((a, b) => b.evidenceParts.exactKeyword - a.evidenceParts.exactKeyword)[0];
      if (stronger && (selectedSupport?.ownEvidence ?? 0) === 0) {
        const conflict = `${stronger.code} hat einen exakten Stichworttreffer für den erkannten Dokumenttyp; ${offered.code} hat keine eigene fachliche Evidenz.`;
        if (trace) trace.selection!.conflict = conflict;
        const justificationTerms = [
          ...(selectedSupport?.label ?? '').split(/\s+/u),
          ...(selectedSupport?.matchedTerms ?? []),
          ...facts.mainConcern.split(/\s+/u),
          ...facts.documentType.split(/\s+/u),
        ].map((term) => term.toLocaleLowerCase('de').replace(/[^\p{L}\p{N}]/gu, ''));
        const reasonKey = parsedSelection.reason
          .toLocaleLowerCase('de')
          .replace(/[^\p{L}\p{N}]/gu, '');
        const justified = justificationTerms.some(
          (term) => term.length >= 4 && reasonKey.includes(term),
        );
        if (!justified) {
          markRule(
            trace,
            'selection-justification',
            'Abweichende Auswahl begründet',
            false,
            conflict,
          );
          if (!bestEffort) {
            return finishReview(
              trace,
              review(
                'Die abweichende Auswahl gegen einen exakten Stichworttreffer ist fachlich nicht begründet.',
              ),
              totalStarted,
              'Unbegründete Abweichung von starkem Stichworttreffer',
            );
          }
          triggeredFallbackReason = 'unjustified_deviation';
          recordRejection(trace, conflict);
        } else {
          markRule(
            trace,
            'selection-justification',
            'Abweichende Auswahl begründet',
            true,
            parsedSelection.reason,
          );
        }
      }
      if (!triggeredFallbackReason) {
        const node = plan.snapshot.byCode.get(offered.code);
        if (!node || node.code !== offered.code) {
          markRule(
            trace,
            'snapshot-existence',
            'Aktenzeichen im Snapshot vorhanden',
            false,
            offered.code,
          );
          if (!bestEffort) {
            return finishReview(
              trace,
              review('Der Aktenplanstand hat sich geändert; bitte erneut prüfen.'),
              totalStarted,
              'Aktenzeichen nicht im Snapshot',
            );
          }
          triggeredFallbackReason = 'snapshot_changed';
          recordRejection(trace, 'Aktenzeichen nicht im Snapshot');
        } else if (
          node.kind === 'file' &&
          facts.objects.length === 0 &&
          !facts.suggestedPositions?.includes(node.code)
        ) {
          markRule(
            trace,
            'plausibility',
            'Fachliche Plausibilität',
            false,
            'Einzelakte ohne belegten Objektbezug.',
          );
          if (!bestEffort) {
            return finishReview(
              trace,
              review('Für die gewählte Einzelakte fehlt ein konkreter Objektbezug.'),
              totalStarted,
              'Einzelakte ohne Objektbezug',
            );
          }
          triggeredFallbackReason = 'file_without_object';
          recordRejection(trace, 'Einzelakte ohne Objektbezug');
          const parent = filingParentFallback(plan, node.code, options.fallbackCode);
          if (parent) chosenFallback(parent);
        } else if (parsedSelection.ambiguous) {
          markRule(
            trace,
            'plausibility',
            'Fachliche Plausibilität',
            false,
            'KI hat eine fachliche Mehrdeutigkeit festgestellt.',
          );
          if (!bestEffort) {
            return finishReview(
              trace,
              review('Es verbleibt eine tatsächliche fachliche Mehrdeutigkeit.'),
              totalStarted,
              'Fachliche Mehrdeutigkeit',
            );
          }
          triggeredFallbackReason = 'model_ambiguous';
          recordRejection(trace, 'Fachliche Mehrdeutigkeit');
          if (!chooseFallback()) {
            selectedNode = node;
            selectedCandidate = offered;
            fallback = fallbackInfo(
              true,
              'model',
              'model_ambiguous',
              candidates
                .filter((candidate) => candidate.code !== node.code)
                .map((candidate) => candidate.code)
                .slice(0, 5),
            );
          }
        } else {
          const support = diagnostics.find((candidate) => candidate.code === node.code);
          const origins: readonly SearchOrigin[] = support?.origins ?? [];
          if (!origins.length) {
            markRule(
              trace,
              'plausibility',
              'Fachliche Plausibilität',
              false,
              'Kein nachvollziehbarer Suchweg.',
            );
            if (!bestEffort) {
              return finishReview(
                trace,
                review('Für die gewählte Position fehlt die fachliche Grundlage.'),
                totalStarted,
                'Keine fachliche Grundlage',
              );
            }
            uncertaintyReasons.push('missing_search_origin');
          }
          if (!selectedNode) {
            selectedNode = node;
            selectedCandidate = offered;
            fallback = fallbackInfo(false, 'model', null, []);
          }
        }
      }
    }
  }

  if (!bestEffort && triggeredFallbackReason) {
    if (triggeredFallbackReason === 'invalid_candidate_id') {
      markRule(
        trace,
        'offered-candidate',
        'Auswahl gehört zum Kandidatenangebot',
        false,
        'Die Kurz-ID war nicht im Angebot enthalten.',
      );
      return finishReview(
        trace,
        review('Die vorgeschlagene Zuordnung gehört nicht zu den angebotenen Treffern.'),
        totalStarted,
        'Ungültige Kandidaten-ID',
      );
    }
    return finishReview(
      trace,
      review('Die Zuordnung ist anhand der vorhandenen Treffer nicht eindeutig.'),
      totalStarted,
      'KI ohne Auswahl',
    );
  }

  if (selectedNode) {
    if (trace) trace.selection!.code = fallback.used ? modelCode : selectedNode.code;
    if (!fallback.used) {
      const alternativeCode = parsedSelection?.alternativeId
        ? candidates.find((candidate) => candidate.id === parsedSelection?.alternativeId)?.code
        : undefined;
      fallback = fallbackInfo(false, 'model', null, alternativeCode ? [alternativeCode] : []);
    }
    markRule(
      trace,
      'offered-candidate',
      'Auswahl gehört zum Kandidatenangebot',
      selectedCandidate !== null,
      selectedCandidate
        ? selectedCandidate.id
        : `Deterministischer Rückfall auf ${selectedNode.code}.`,
    );
    markRule(
      trace,
      'snapshot-existence',
      'Aktenzeichen im Snapshot vorhanden',
      true,
      selectedNode.code,
    );
  } else {
    const fallbackChosen = chooseFallback();
    const fallbackSelected = selectedNode as PlanNode | null;
    if (!fallbackChosen || !fallbackSelected) {
      const missing = fallbackNode === null;
      const reasonCode =
        triggeredFallbackReason === 'invalid_candidate_id'
          ? 'invalid_candidate_selection'
          : (triggeredFallbackReason ?? 'no_valid_selection');
      updateDecision(trace, {
        mode,
        fallbackUsed: false,
        fallbackKind: 'none',
        fallbackReason: triggeredFallbackReason,
        uncertainty: true,
        alternatives: candidates.slice(0, 5).map((candidate) => candidate.code),
        modelCandidateId,
        modelCode,
        acceptedCode: null,
        fallbackCodeConfigured: configuredFallback,
        fallbackCodeValid: fallbackNode !== null,
        missingFallback: missing,
      });
      if (trace) {
        trace.selection!.accepted = false;
        trace.selection!.acceptedCode = null;
      }
      markRule(
        trace,
        'offered-candidate',
        'Auswahl gehört zum Kandidatenangebot',
        false,
        triggeredFallbackReason ?? 'Keine gültige Auswahl und kein zulässiger Rückfall.',
      );
      return finishReview(
        trace,
        review(
          missing
            ? 'Keine gültige Zuordnung möglich; es ist keine gültige Auffangposition konfiguriert. Bitte Aktenplan oder Auffangposition prüfen.'
            : 'Die Zuordnung konnte nicht auf eine zulässige Position zurückgeführt werden; bitte fachlich prüfen.',
          {
            decisionMode: mode,
            reasonCode,
            uncertain: true,
            ocrQuality: ocrAssessment.quality,
            alternatives: candidates.slice(0, 5).map((candidate) => candidate.code),
            fallbackMissing: missing,
          },
        ),
        totalStarted,
        'Keine zulässige Modellauswahl und kein gültiger Rückfall',
      );
    }
    if (trace && trace.selection) {
      trace.selection.code = modelCode;
      trace.selection.candidateId =
        trace.selection.candidateId ?? parsedSelection?.candidateId ?? null;
    }
    markRule(
      trace,
      'offered-candidate',
      'Auswahl gehört zum Kandidatenangebot',
      modelCandidateId !== null && modelCode !== null,
      selectedCandidate
        ? selectedCandidate.id
        : `Deterministischer Rückfall auf ${fallbackSelected.code}.`,
    );
    markRule(
      trace,
      'snapshot-existence',
      'Aktenzeichen im Snapshot vorhanden',
      true,
      fallbackSelected.code,
    );
    selectedNode = fallbackSelected;
  }

  const activeNode = selectedNode as PlanNode | null;
  if (!activeNode) {
    return finishReview(
      trace,
      review('Keine zulässige Position konnte ermittelt werden; bitte fachlich prüfen.', {
        decisionMode: mode,
        reasonCode: 'no_valid_selection',
        uncertain: true,
        ocrQuality: ocrAssessment.quality,
        fallbackMissing: fallbackNode === null,
      }),
      totalStarted,
      'Keine zulässige Position',
    );
  }
  if (trace && selectedCandidate) {
    const origins: readonly SearchOrigin[] = selectedCandidate.origins ?? [];
    markRule(
      trace,
      'plausibility',
      'Fachliche Plausibilität',
      true,
      `Suchwege: ${origins.join(', ') || 'deterministischer Rückfall'}; gewichtete Übereinstimmung ${selectedCandidate.evidence}. Lexikalischer Gleichstand allein ist kein Ablehnungsgrund.`,
    );
  } else {
    markRule(
      trace,
      'plausibility',
      'Fachliche Plausibilität',
      true,
      `Deterministischer fachlicher Rückfall (${fallback.kind}; ${fallback.reason ?? 'ohne Grund'}) auf ${activeNode.code}.`,
    );
  }
  if (fallback.used) {
    markRule(
      trace,
      'fallback-decision',
      'Fachlicher Rückfall',
      true,
      `Rückfallart ${fallback.kind}; Grund ${fallback.reason ?? 'nicht angegeben'}; Alternativen ${fallback.alternatives.join(', ') || 'keine'}.`,
    );
    if (trace)
      trace.selection!.rejectionReasons = [
        ...new Set([...trace.selection!.rejectionReasons, ...priorRejections]),
      ];
  }

  if (trace?.selection) {
    trace.selection.modelCandidateId = modelCandidateId;
    trace.selection.modelCode = modelCode;
  }
  return buildClassifiedOutcome({
    plan,
    input,
    facts,
    options,
    node: activeNode,
    candidates,
    refund,
    dateResolution,
    documentDate,
    dateUncertain,
    effectiveType,
    trace,
    totalStarted,
    mode,
    uncertaintyReasons: [
      ...uncertaintyReasons,
      ...(fallback.used ? [fallback.reason ?? 'fallback'] : []),
    ],
    fallback,
    ocrQuality: ocrAssessment.quality,
  });
}

interface BuildOutcomeInput {
  readonly plan: PlanService;
  readonly input: PaperlessDocumentInput;
  readonly facts: DocumentFacts;
  readonly options: ClassifierOptions;
  readonly node: PlanNode;
  readonly candidates: readonly ClassificationCandidate[];
  readonly refund: ReturnType<typeof detectRefundEvidence>;
  readonly dateResolution: ReturnType<typeof resolveDocumentDate>;
  readonly documentDate: string;
  readonly dateUncertain: boolean;
  readonly effectiveType: ReturnType<typeof resolveDocumentType>;
  readonly trace?: ClassificationTrace | undefined;
  readonly totalStarted: number;
  readonly mode: ClassifierMode;
  readonly uncertaintyReasons: readonly string[];
  readonly fallback: FallbackInfo;
  readonly ocrQuality: OcrQuality;
  readonly priorRejections?: readonly string[] | undefined;
}

function buildClassifiedOutcome(params: BuildOutcomeInput): ClassificationResult {
  const {
    plan,
    input,
    options,
    node,
    candidates,
    refund,
    dateResolution,
    effectiveType,
    trace,
    totalStarted,
    mode,
    uncertaintyReasons,
    fallback,
    ocrQuality,
  } = params;
  let { facts, documentDate, dateUncertain } = params;
  const correspondence = resolveCorrespondence(facts, options);
  const identityResolution = resolveIdentityTags(facts, options, plan.snapshot, input.content);
  const suspiciousFirm =
    redactedFirmPlaceholder(correspondence.correspondent) ||
    isGenericCorrespondentRole(correspondence.correspondent);
  const locatedOnly = correspondentOnlyInLocationRole(input.content, correspondence.correspondent);
  const correspondent = suspiciousFirm || locatedOnly ? null : correspondence.correspondent;
  const correspondentRole = correspondent ? correspondence.role : 'none';
  if (trace)
    trace.persons = {
      issuer: suspiciousFirm ? null : correspondence.issuer,
      recipient: correspondence.recipient,
      affectedPersons: correspondence.affectedPersons,
      excludedArchivePersons: correspondence.excludedArchivePersons,
      direction: facts.direction,
      correspondent,
      correspondentRole,
      evidenceRejections: [
        ...identityResolution.rejections,
        ...(suspiciousFirm ? ['Korrespondent als Platzhalter oder generische Rolle erkannt.'] : []),
        ...(locatedOnly ? ['Korrespondent nur als Orts- oder Schadensstelle belegt.'] : []),
      ],
    };
  if (trace)
    trace.classificationHints = trace.classificationHints.map((entry) => ({
      ...entry,
      usedInSelection: entry.code === node.code,
    }));
  const explicitCandidate = facts.issueDate ?? facts.dates?.explicitIssueDate ?? null;
  const ruleEvaluation = evaluateDateRules({
    rules: plan.snapshot.metadata.dateRules,
    facts,
    code: node.code,
    canonicalDocumentType: effectiveType.canonical,
    issuer: facts.issuer ?? correspondence.issuer ?? correspondent,
    aliases: options.aliases,
    ocr: input.content,
    conflicts: dateResolution.blockingConflicts,
    explicitIssueRole: Boolean(
      explicitCandidate && hasIssueDateRoleInOcr(input.content, explicitCandidate),
    ),
  });
  const ruleApplication = ruleEvaluation.application;
  if (trace)
    trace.dates = {
      ...(trace.dates ?? dateResolution.diagnostics),
      ruleApplied: ruleEvaluation.applied,
      ruleReason: ruleEvaluation.reason,
    };
  if (ruleApplication) {
    documentDate = ruleApplication.date;
    dateUncertain = false;
    facts = {
      ...facts,
      issueDate: documentDate,
      issueDateSource: 'abgeleitet:abrechnungsmonat',
    };
    if (trace) {
      const dateReason = dateResolution.rejectionReason;
      if (dateReason) {
        trace.selection!.rejectionReasons = trace.selection!.rejectionReasons.filter(
          (reason) => reason !== dateReason,
        );
        trace.normalizationWarnings = trace.normalizationWarnings.filter(
          (warning) => warning !== dateReason,
        );
        for (const conflict of dateResolution.diagnostics.roleConflicts)
          trace.selection!.rejectionReasons = trace.selection!.rejectionReasons.filter(
            (reason) => reason !== conflict,
          );
      }
      trace.dates = {
        ...(trace.dates ?? dateResolution.diagnostics),
        selectedDate: documentDate,
        source: 'abgeleitet:abrechnungsmonat',
        selectedRole: 'abrechnungsmonat',
        ocrEvidence: 'abrechnungszeitraum',
        selectionReason: `Archivdatum aus Abrechnungsmonat nach Regel ${ruleApplication.ruleId}.`,
        reviewRequired: false,
        reviewReason: null,
        ruleId: ruleApplication.ruleId,
        billingMonth: ruleApplication.billingMonth,
        dateOrigin: ruleApplication.origin,
      };
      trace.normalizationWarnings = [
        ...trace.normalizationWarnings,
        `Archivdatum aus Abrechnungsmonat nach Regel ${ruleApplication.ruleId} abgeleitet.`,
      ];
      for (const [id, label] of [
        ['date-valid', 'Dokumentdatum gültig'],
        ['date-plausibility', 'Zeitliche Plausibilität'],
      ] as const) {
        const existing = trace.validation.find((item) => item.id === id);
        if (existing) {
          existing.passed = true;
          existing.detail = `Archivdatum aus Abrechnungsmonat (Regel ${ruleApplication.ruleId}).`;
        } else markRule(trace, id, label, true, 'Archivdatum aus Abrechnungsmonat abgeleitet.');
      }
    }
  }
  const fallbackUncertain = fallback.used || uncertaintyReasons.length > 0;
  const tagProposal = deriveTags(
    facts,
    effectiveType,
    identityResolution,
    input.today,
    plan.snapshot,
    (options.personIdentities ?? []).map((identity) => identity.tag),
    suspiciousFirm,
    dateUncertain,
    refund,
    fallbackUncertain,
  );
  if (trace) {
    for (const reason of identityResolution.rejections) recordRejection(trace, reason);
    if (suspiciousFirm) recordRejection(trace, 'Firmenname als Platzhalter erkannt');
    if (tagProposal.reviewRequired)
      recordRejection(trace, `Prüfung erforderlich: ${tagProposal.warnings.join(' ')}`);
  }
  if (trace)
    trace.tagProposal = {
      tags: tagProposal.tags,
      personTags: tagProposal.personTags,
      aclTag: tagProposal.aclTag,
      aclRule: tagProposal.aclRule,
      warnings: tagProposal.warnings,
      reviewRequired: tagProposal.reviewRequired,
    };
  markRule(
    trace,
    'tag-proposal',
    'Tag- und ACL-Vorschlag',
    !tagProposal.reviewRequired,
    tagProposal.reviewRequired
      ? tagProposal.warnings.join(' ')
      : `Tags: ${tagProposal.tags.join(', ') || 'keine'}; ACL: ${tagProposal.aclTag}.`,
  );
  const resolution = resolvePersons(correspondence.affectedPersons, options);
  const configuredIdentities = options.personIdentities ?? [];
  const titleLabel =
    configuredIdentities.length > 0
      ? (identityResolution.label ?? (identityResolution.family ? resolution.label : null))
      : resolution.label;
  markRule(
    trace,
    'person-resolution',
    'Personenauflösung',
    true,
    titleLabel
      ? identityResolution.family || resolution.family
        ? 'Gemeinsamer Familienbezug aus geschützter Konfiguration.'
        : 'Person im OCR-Text und in der geschützten Konfiguration belegt.'
      : correspondence.affectedPersons.length === 0
        ? 'Dokument enthält keinen erkannten Personenbezug.'
        : 'Keine betroffene Person im OCR-Text belegt; kein Name im Titel.',
  );
  const configuredNames = [
    ...options.archiveMembers,
    ...Object.keys(options.aliases),
    ...Object.values(options.aliases),
  ];
  const cleanup = buildSubject(
    facts.subject,
    facts.documentType,
    facts.referencePeriod,
    resolution,
    configuredNames,
    refund.purchaseSubject,
  );
  if (trace)
    trace.titleWork = {
      ...cleanup.diagnostics,
      rule: `${cleanup.diagnostics.rule}; ${dateUncertain ? 'datumsfreie Titelvariante ohne erfundenes Datum' : 'Titelvariante mit gesichertem Datum'}`,
    };
  const title = titleFor(node.code, dateUncertain ? '' : documentDate, titleLabel, cleanup.subject);
  if (!title) {
    markRule(
      trace,
      'title-generation',
      'Titel gebildet',
      false,
      'Der Titel passt nicht in die zulässige Länge.',
    );
    return finishReview(
      trace,
      review('Der Titel passt nicht in die zulässige Länge.'),
      totalStarted,
      'Titel zu lang',
    );
  }
  markRule(trace, 'title-generation', 'Titel gebildet', true, `Titel mit ${title.length} Zeichen.`);
  const warnings = [
    ...tagProposal.warnings,
    ...dateResolution.conflicts,
    ...(dateUncertain ? [dateResolution.rejectionReason ?? 'Dokumentdatum unsicher.'] : []),
    ...(fallback.used
      ? [
          `Fachlicher Rückfall (${fallback.kind}): ${fallback.reason ?? 'ohne Grund'}; bitte Zuordnung prüfen.`,
        ]
      : []),
    ...(!fallback.used && uncertaintyReasons.length
      ? [`Fachliche Unsicherheit: ${uncertaintyReasons.join(', ')}.`]
      : []),
  ];
  const decision = {
    mode,
    fallbackUsed: fallback.used,
    fallbackKind: fallback.kind,
    fallbackReason: fallback.reason,
    uncertainty: fallbackUncertain || dateUncertain,
    alternatives: fallback.alternatives,
    modelCandidateId: trace?.selection?.modelCandidateId ?? null,
    modelCode: trace?.selection?.modelCode ?? null,
    acceptedCode: node.code,
    fallbackCodeConfigured: options.fallbackCode?.trim() || null,
    fallbackCodeValid: validateFallbackCode(plan, options.fallbackCode) !== null,
    missingFallback: false,
  } satisfies NonNullable<ClassificationTrace['decision']>;
  updateDecision(trace, decision);
  if (trace?.selection) {
    trace.selection.accepted = true;
    trace.selection.acceptedCode = node.code;
  }
  const outcome: ClassificationResult = {
    kind: 'classified',
    code: node.code,
    title,
    documentDate,
    correspondent,
    documentType: effectiveType.canonical,
    language: facts.language,
    tags: tagProposal.tags,
    personTags: tagProposal.personTags,
    aclTag: tagProposal.aclTag,
    aclRule: tagProposal.aclRule,
    canonicalDocumentType: effectiveType.canonical,
    warnings,
    customFields: [{ field_name: 'Aktenzeichen', value: node.code }],
    events: actionableEvents(facts, input.today),
    facts,
    issueDateSource: dateUncertain ? 'fehlt' : (facts.issueDateSource ?? dateResolution.source),
    dateUncertain,
    dateReviewReason: dateUncertain ? dateResolution.rejectionReason : null,
    correspondentRole,
    snapshotCommit: plan.snapshot.commit,
    candidates: [...candidates],
    decisionMode: mode,
    uncertain: fallbackUncertain || dateUncertain,
    fallback,
    ocrQuality,
  };
  markRule(
    trace,
    'title-code-consistency',
    'Titel und Aktenzeichen konsistent',
    title.startsWith(dateUncertain ? `${node.code} ` : `${node.code}_`) &&
      title.length <= 128 &&
      outcome.customFields.some((field) => field.value === node.code),
    `Titelpräfix (${dateUncertain ? 'datumsfreie Variante' : 'Datumsvariante'}), Längenlimit und Aktenzeichenfeld geprüft.`,
  );
  finishTrace(trace, outcome, totalStarted);
  return outcome;
}

export async function classifyDocument(
  input: PaperlessDocumentInput,
  plan: PlanService,
  model: ModelClient,
  options: ClassifierOptions,
  signal: AbortSignal,
  trace?: ClassificationTrace,
): Promise<ClassificationResult> {
  try {
    return await classifyDocumentPipeline(input, plan, model, options, signal, trace);
  } catch (error) {
    if (trace && !trace.error) {
      trace.error = {
        step: trace.search.queries.length > 0 ? 'candidates' : 'facts',
        category: signal.aborted ? 'aborted' : 'internal_error',
        message: signal.aborted ? 'Der Lauf wurde abgebrochen.' : 'Interner Verarbeitungsfehler.',
      };
    }
    if (trace) finishTraceFailure(trace, signal, Date.parse(trace.startedAt));
    throw error;
  }
}

function providerCategory(error: unknown, signal?: AbortSignal): string {
  const value = error instanceof Error ? error.message : '';
  if (signal?.aborted)
    return signal.reason instanceof Error && signal.reason.message === 'timeout'
      ? 'timeout'
      : 'aborted';
  if (/Schema/iu.test(value)) return 'invalid_model_response';
  if (/Modellantwort/iu.test(value)) return 'invalid_model_response';
  if (/Kontingent|Rate-Limit/iu.test(value)) return 'rate_limit';
  if (/Timeout|zu lange/iu.test(value)) return 'timeout';
  if (/Authentifiz|Zugang/iu.test(value)) return 'provider_authentication';
  if (/nicht erreich|fehlgeschlagen/iu.test(value)) return 'provider_unavailable';
  return 'internal_error';
}

function safeMessage(error: unknown, signal?: AbortSignal): string {
  const category = providerCategory(error, signal);
  return (
    {
      rate_limit: 'Kontingent oder Rate-Limit beim KI-Anbieter.',
      timeout: 'Zeitüberschreitung beim KI-Anbieter.',
      provider_authentication: 'Authentifizierung beim KI-Anbieter fehlgeschlagen.',
      provider_unavailable: 'KI-Anbieter nicht erreichbar.',
      invalid_model_response: 'Ungültige Modellantwort.',
      aborted: 'Der Lauf wurde abgebrochen.',
      internal_error: 'Interner Verarbeitungsfehler.',
    }[category] ?? 'Interner Verarbeitungsfehler.'
  );
}

function finishTrace(
  trace: ClassificationTrace | undefined,
  outcome: ClassificationResult,
  started: number,
): void {
  if (!trace) return;
  trace.outcome = outcome;
  trace.status = outcome.kind;
  trace.durationMs = Date.now() - started;
  recordSkippedRules(trace);
}

function finishTraceFailure(
  trace: ClassificationTrace,
  signal: AbortSignal,
  started: number,
): void {
  trace.status = signal.aborted ? 'aborted' : 'technical_error';
  trace.durationMs = Math.max(0, Date.now() - started);
  trace.outcome = {
    kind: 'technical_error',
    code: trace.error?.category ?? 'internal_error',
    message: trace.error?.message ?? 'Interner Verarbeitungsfehler.',
  };
  recordSkippedRules(trace);
}

function recordSkippedRules(trace: ClassificationTrace): void {
  const known = new Set(trace.validation.map((item) => item.id));
  for (const [id, label] of RULES)
    if (!known.has(id))
      trace.skippedRules.push(`${label}: wegen vorherigem Abbruch nicht ausgeführt`);
}

const RULES = [
  ['facts-unambiguous', 'Hauptanliegen eindeutig'],
  ['ocr-function-evidence', 'Dokumentfunktion im OCR belegt'],
  ['date-valid', 'Dokumentdatum gültig'],
  ['date-plausibility', 'Zeitliche Plausibilität'],
  ['person-facts-present', 'Personenangaben nicht leer'],
  ['suggested-groups', 'Sachgruppenvorauswahl'],
  ['candidates-available', 'Kandidaten vorhanden'],
  ['person-resolution', 'Personenauflösung'],
  ['snapshot-existence', 'Existenz im Snapshot'],
  ['offered-candidate', 'Kandidat wurde angeboten'],
  ['plausibility', 'Fachliche Plausibilität'],
  ['tag-proposal', 'Tag- und ACL-Vorschlag'],
  ['selection-justification', 'Abweichende Auswahl begründet'],
  ['title-generation', 'Titelbildung'],
  ['title-code-consistency', 'Titel/Aktenzeichen-Konsistenz'],
] as const;

function markRule(
  trace: ClassificationTrace | undefined,
  id: string,
  label: string,
  passed: boolean | null,
  detail: string,
): void {
  if (!trace) return;
  trace.validation.push({ id, label, passed, detail });
  const index = trace.skippedRules.findIndex((entry) => entry.startsWith(`${label}:`));
  if (index >= 0) trace.skippedRules.splice(index, 1);
}
