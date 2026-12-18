import type { PlanService } from '../data/index.js';
import {
  buildCompactPlanOverview,
  buildFactsJsonSchema,
  buildSelectionPayload,
  EXTRACTION_SYSTEM_PROMPT,
  prepareExtractionUserContent,
  SELECTION_JSON_SCHEMA,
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
  correspondentOnlyInLocationRole,
  documentFunctionEvidenced,
  hasIssueDateRoleInOcr,
  ocrIllegible,
  redactedFirmPlaceholder,
} from './ocr-evidence.js';
import { detectRefundEvidence, isGenericCorrespondentRole } from './refunds.js';
import { resolveDocumentDate } from './dates.js';
import { evaluateDateRules } from './date-rules.js';
import { buildSubject } from './title.js';
import { resolveDocumentType } from './metadata.js';
import { deriveTags } from './tags.js';
import type {
  ClassificationResult,
  ClassificationTrace,
  ClassifierOptions,
  ModelClient,
  SearchOrigin,
} from './types.js';

interface Selection {
  candidateId: string | null;
  reason: string;
  alternativeId: string | null;
  ambiguous: boolean;
}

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

function review(message: string): ClassificationResult {
  return { kind: 'review', code: 'classification_review_required', message };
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

async function classifyDocumentPipeline(
  input: PaperlessDocumentInput,
  plan: PlanService,
  model: ModelClient,
  options: ClassifierOptions,
  signal: AbortSignal,
  trace?: ClassificationTrace,
): Promise<ClassificationResult> {
  const totalStarted = Date.now();
  const temperature = options.temperature ?? 0;
  const overview = buildCompactPlanOverview(plan.snapshot);
  const prepared = prepareExtractionUserContent(
    input,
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
  if (
    input.content.trim() !== '' &&
    ocrIllegible(input.content) &&
    !documentFunctionEvidenced(input.content, facts)
  ) {
    markRule(
      trace,
      'ocr-function-evidence',
      'Dokumentfunktion im OCR belegt',
      false,
      'Der OCR-Text ist praktisch unleserlich; keine Dokumentfunktion belegt.',
    );
    return finishReview(
      trace,
      review('Der Dokumenttext ist praktisch unleserlich; die Dokumentfunktion ist nicht belegt.'),
      totalStarted,
      'Dokumentfunktion im OCR-Text nicht belegt',
    );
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
  if (facts.ambiguous) {
    markRule(
      trace,
      'facts-unambiguous',
      'Hauptanliegen eindeutig',
      false,
      'Extraktion markiert den Inhalt als mehrdeutig.',
    );
    return finishReview(
      trace,
      review('Das Hauptanliegen des Dokuments ist nicht eindeutig.'),
      totalStarted,
    );
  }
  markRule(
    trace,
    'facts-unambiguous',
    'Hauptanliegen eindeutig',
    true,
    'Extraktion markiert den Inhalt als eindeutig.',
  );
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
    return finishReview(
      trace,
      review('Der Personen- oder Familienbezug ist nicht eindeutig.'),
      totalStarted,
    );
  }
  markRule(
    trace,
    'person-facts-present',
    'Personenangaben nicht leer',
    true,
    'Extrahierte Personenangaben sind nicht leer.',
  );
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
  );
  if (candidates.length === 0) {
    markRule(
      trace,
      'candidates-available',
      'Kandidaten vorhanden',
      false,
      'Es wurden keine Kandidaten erzeugt.',
    );
    return finishReview(
      trace,
      review('Im aktiven Aktenplan wurde kein passender Treffer gefunden.'),
      totalStarted,
    );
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
      SELECTION_JSON_SCHEMA,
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
  if (!parsed) {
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
  if (trace) {
    trace.selection!.candidateId = parsed.candidateId;
    trace.selection!.reason = parsed.reason;
    trace.selection!.alternativeId = parsed.alternativeId;
    trace.selection!.ambiguous = parsed.ambiguous;
    trace.selection!.deviationJustification = parsed.reason;
    trace.selection!.validation = { valid: true, violations: [] };
    trace.modelCalls.at(-1)!.validation = { valid: true, violations: [] };
  }
  if (parsed.candidateId === null) {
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
  const offered = candidates.find((candidate) => candidate.id === parsed.candidateId);
  if (!offered) {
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
  markRule(trace, 'offered-candidate', 'Auswahl gehört zum Kandidatenangebot', true, offered.id);
  if (trace) trace.selection!.code = offered.code;
  const selectedSupport = diagnostics.find((candidate) => candidate.code === offered.code);
  const stronger = diagnostics
    .filter(
      (candidate) => candidate.code !== offered.code && candidate.evidenceParts.exactKeyword > 0,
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
    const reasonKey = parsed.reason.toLocaleLowerCase('de').replace(/[^\p{L}\p{N}]/gu, '');
    const justified = justificationTerms.some(
      (term) => term.length >= 4 && reasonKey.includes(term),
    );
    if (!justified) {
      markRule(trace, 'selection-justification', 'Abweichende Auswahl begründet', false, conflict);
      return finishReview(
        trace,
        review(
          'Die abweichende Auswahl gegen einen exakten Stichworttreffer ist fachlich nicht begründet.',
        ),
        totalStarted,
        'Unbegründete Abweichung von starkem Stichworttreffer',
      );
    }
    markRule(
      trace,
      'selection-justification',
      'Abweichende Auswahl begründet',
      true,
      parsed.reason,
    );
  }
  const node = plan.snapshot.byCode.get(offered.code);
  if (!node || node.code !== offered.code) {
    markRule(
      trace,
      'snapshot-existence',
      'Aktenzeichen im Snapshot vorhanden',
      false,
      offered.code,
    );
    return finishReview(
      trace,
      review('Der Aktenplanstand hat sich geändert; bitte erneut prüfen.'),
      totalStarted,
      'Aktenzeichen nicht im Snapshot',
    );
  }
  markRule(trace, 'snapshot-existence', 'Aktenzeichen im Snapshot vorhanden', true, node.code);
  if (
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
    return finishReview(
      trace,
      review('Für die gewählte Einzelakte fehlt ein konkreter Objektbezug.'),
      totalStarted,
      'Einzelakte ohne Objektbezug',
    );
  }
  if (parsed.ambiguous) {
    markRule(
      trace,
      'plausibility',
      'Fachliche Plausibilität',
      false,
      'KI hat eine fachliche Mehrdeutigkeit festgestellt.',
    );
    return finishReview(
      trace,
      review('Es verbleibt eine tatsächliche fachliche Mehrdeutigkeit.'),
      totalStarted,
      'Fachliche Mehrdeutigkeit',
    );
  }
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
    return finishReview(
      trace,
      review('Für die gewählte Position fehlt die fachliche Grundlage.'),
      totalStarted,
      'Keine fachliche Grundlage',
    );
  }
  markRule(
    trace,
    'plausibility',
    'Fachliche Plausibilität',
    true,
    `Suchwege: ${origins.join(', ')}; gewichtete Übereinstimmung ${support?.evidenceParts.total ?? 0}. Lexikalischer Gleichstand allein ist kein Ablehnungsgrund.`,
  );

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
  // Konfigurierte Datumsregeln erst nach Aktenzeichen, kanonischem Typ und
  // Aussteller auflösen und vor Titelbildung und Tag-Ableitung anwenden (Issue #20).
  // Datumswerte mit anderer Rolle sind bereits verworfen und blockieren die
  // Regel nicht (Issue #24); nur echte Konflikte bleiben Sperrgründe.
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
    warnings: [
      ...tagProposal.warnings,
      ...dateResolution.conflicts,
      ...(dateUncertain ? [dateResolution.rejectionReason ?? 'Dokumentdatum unsicher.'] : []),
    ],
    customFields: [{ field_name: 'Aktenzeichen', value: node.code }],
    events: actionableEvents(facts, input.today),
    facts,
    issueDateSource: dateUncertain ? 'fehlt' : (facts.issueDateSource ?? dateResolution.source),
    dateUncertain,
    dateReviewReason: dateUncertain ? dateResolution.rejectionReason : null,
    correspondentRole,
    snapshotCommit: plan.snapshot.commit,
    candidates,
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
  if (trace?.selection) {
    trace.selection.accepted = true;
    trace.selection.acceptedCode = node.code;
  }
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
