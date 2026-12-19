import type {
  ClassificationTrace,
  DiagnosticCandidate,
  EvidenceSource,
  ValidationDetail,
} from './types.js';
import { maskIdentifiers } from './redaction.js';

export interface DiagnosticExportOptions {
  readonly includeFacts: boolean;
}

const REDACTED = '[redigiert]';
const DATE_REDACTED = '[Datum]';

/** Sensitive Identifikatoren werden auch im erweiterten Export maskiert. */
function masked(value: string): string {
  return maskIdentifiers(value).text;
}

/** Datumswerte erscheinen auch im erweiterten Export nicht im Klartext. */
function maskedDate(value: string | null | undefined): string | null {
  return value ? DATE_REDACTED : null;
}

function maskedDates(values: readonly string[] | undefined): string[] {
  return (values ?? []).map((value) => (value ? DATE_REDACTED : value));
}

function safeText(value: string, includeFacts: boolean): string {
  return includeFacts ? masked(value) : REDACTED;
}

function sanitizeValidation(
  detail: ValidationDetail | null,
  includeFacts: boolean,
): ValidationDetail | null {
  if (!detail) return null;
  const placeholders = (values: readonly string[] | undefined): string[] =>
    Array.isArray(values) ? values.map(() => REDACTED) : [];
  const maskList = (values: readonly string[] | undefined): string[] =>
    Array.isArray(values) ? values.map(masked) : [];
  return {
    valid: detail.valid,
    violations: maskList(detail.violations),
    schemaDeviations: includeFacts
      ? maskList(detail.schemaDeviations)
      : placeholders(detail.schemaDeviations),
    normalizations: includeFacts
      ? maskList(detail.normalizations)
      : placeholders(detail.normalizations),
    discarded: includeFacts ? maskList(detail.discarded) : placeholders(detail.discarded),
  };
}

function strings(value: readonly unknown[] | undefined | null): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function evidenceSources(value: unknown): readonly EvidenceSource[] {
  return Array.isArray(value) ? (value as readonly EvidenceSource[]) : [];
}

function codePath(
  candidate: { readonly path?: readonly unknown[] } | null | undefined,
  includeFacts: boolean,
): string[] {
  const value: unknown = candidate?.path;
  if (!Array.isArray(value)) return [];
  const path = value as readonly unknown[];
  return path.map((part) =>
    typeof part === 'string'
      ? includeFacts
        ? masked(part)
        : (part.trim().split(/\s+/u)[0] ?? '')
      : '',
  );
}

function sanitizeCandidate(candidate: unknown, includeFacts: boolean): unknown {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const item = candidate as DiagnosticCandidate;
  if (includeFacts)
    return {
      ...item,
      label: masked(item.label),
      classificationHint: item.classificationHint ? masked(item.classificationHint) : null,
      matchedKeywords: strings(item.matchedKeywords).map(masked),
      matchedAncestorTerms: strings(item.matchedAncestorTerms).map(masked),
      matchedTerms: strings(item.matchedTerms).map(masked),
      evidenceSources: evidenceSources(item.evidenceSources).map((source) => ({
        ...source,
        term: masked(source.term),
      })),
      triggeredBy: strings(item.triggeredBy).map(masked),
    };
  return {
    id: item.id,
    code: item.code,
    label: REDACTED,
    classificationHint: null,
    path: codePath(item, false),
    evidence: item.evidence,
    evidenceParts: item.evidenceParts,
    evidenceSources: evidenceSources(item.evidenceSources).map((source, index) => ({
      ...source,
      term: `Begriff ${index + 1}`,
    })),
    origins: item.origins,
    searchScore: item.searchScore,
    specificityBonus: item.specificityBonus,
    rank: item.rank,
    ownEvidence: item.ownEvidence,
    kind: item.kind,
    matchedKeywords: [],
    matchedAncestorTerms: [],
    matchedTerms: [],
    triggeredBy: strings(item.triggeredBy).map((_, index) => `Suchanfrage ${index + 1}`),
    offered: item.offered,
    excludedReason: item.excludedReason,
  };
}

/** Entfernt OCR, Prompts, vollständige Modellantworten und standardmäßig alle Freitexte. */
export function sanitizeDiagnosticTrace(
  trace: ClassificationTrace,
  options: DiagnosticExportOptions = { includeFacts: false },
): Record<string, unknown> {
  const includeFacts = options.includeFacts;
  const outcome = trace.outcome;
  return {
    schemaVersion: 3,
    status: trace.status,
    snapshotCommit: trace.snapshotCommit,
    model: trace.model,
    mode: trace.mode,
    ocr: trace.ocr,
    secondaryEvidence: trace.secondaryEvidence
      ? {
          fileNamePresent: trace.secondaryEvidence.fileNamePresent,
          fileNameHints: includeFacts
            ? trace.secondaryEvidence.fileNameHints.map(masked)
            : trace.secondaryEvidence.fileNameHints.map(() => REDACTED),
          existingTitleHints: includeFacts
            ? trace.secondaryEvidence.existingTitleHints.map(masked)
            : trace.secondaryEvidence.existingTitleHints.map(() => REDACTED),
          used: trace.secondaryEvidence.used,
        }
      : null,
    decision: trace.decision,
    durationMs: trace.durationMs,
    tokenUsage: trace.modelCalls.reduce(
      (total, call) => ({
        prompt: total.prompt + call.promptTokens,
        completion: total.completion + call.completionTokens,
      }),
      { prompt: 0, completion: 0 },
    ),
    input: {
      ocrCharacters: trace.input.ocrCharacters,
      instructionCharacters: trace.input.instructionCharacters,
      estimatedInputTokens: trace.input.estimatedInputTokens,
      truncations: trace.input.truncations,
      referenceDate: trace.input.referenceDate,
    },
    extraction: trace.extraction,
    modelCalls: trace.modelCalls.map(
      ({
        step,
        model,
        durationMs,
        promptTokens,
        completionTokens,
        validation,
        error,
        temperature,
      }) => ({
        step,
        model,
        durationMs,
        promptTokens,
        completionTokens,
        validation: sanitizeValidation(validation, includeFacts),
        error,
        temperature,
      }),
    ),
    facts: includeFacts ? trace.facts : undefined,
    factsValidation: sanitizeValidation(trace.factsValidation, includeFacts),
    normalizationWarnings: includeFacts
      ? trace.normalizationWarnings.map(masked)
      : trace.normalizationWarnings.map(() => REDACTED),
    suggestedGroups: trace.suggestedGroups
      ? {
          proposed: includeFacts
            ? trace.suggestedGroups.proposed.map(masked)
            : trace.suggestedGroups.proposed.map(() => REDACTED),
          valid: trace.suggestedGroups.valid,
          invalid: includeFacts
            ? trace.suggestedGroups.invalid.map(masked)
            : trace.suggestedGroups.invalid.map(() => REDACTED),
          rationale: safeText(trace.suggestedGroups.rationale, includeFacts),
        }
      : null,
    suggestedPositions: trace.suggestedPositions
      ? {
          proposed: trace.suggestedPositions.proposed.map(masked),
          valid: trace.suggestedPositions.valid,
          invalid: trace.suggestedPositions.invalid.map(masked),
        }
      : null,
    classificationHints: trace.classificationHints.map((entry) => ({
      code: entry.code,
      hint: safeText(entry.hint, includeFacts),
      usedInSelection: entry.usedInSelection,
    })),
    dates: trace.dates
      ? {
          ...trace.dates,
          explicitIssueDate: maskedDate(trace.dates.explicitIssueDate),
          billingPeriod: maskedDate(trace.dates.billingPeriod),
          contractStart: maskedDate(trace.dates.contractStart),
          contractEnd: maskedDate(trace.dates.contractEnd),
          serviceDate: maskedDate(trace.dates.serviceDate),
          deadline: maskedDate(trace.dates.deadline),
          printDate: maskedDate(trace.dates.printDate),
          importDate: maskedDate(trace.dates.importDate),
          masterDataDate: maskedDate(trace.dates.masterDataDate),
          birthDate: maskedDate(trace.dates.birthDate),
          validThrough: maskedDate(trace.dates.validThrough),
          deliveryDate: maskedDate(trace.dates.deliveryDate),
          selectedDate: maskedDate(trace.dates.selectedDate),
          billingMonth: maskedDate(trace.dates.billingMonth),
          otherDates: maskedDates(trace.dates.otherDates),
          conflicts: trace.dates.conflicts.map(masked),
          roleConflicts: trace.dates.roleConflicts.map(masked),
        }
      : null,
    persons: trace.persons
      ? includeFacts
        ? {
            ...trace.persons,
            issuer: trace.persons.issuer ? masked(trace.persons.issuer) : null,
            recipient: trace.persons.recipient ? masked(trace.persons.recipient) : null,
            affectedPersons: trace.persons.affectedPersons.map(masked),
            excludedArchivePersons: trace.persons.excludedArchivePersons.map(masked),
            correspondent: trace.persons.correspondent ? masked(trace.persons.correspondent) : null,
          }
        : {
            issuer: trace.persons.issuer ? REDACTED : null,
            recipient: trace.persons.recipient ? REDACTED : null,
            affectedPersons: trace.persons.affectedPersons.map(() => REDACTED),
            excludedArchivePersons: trace.persons.excludedArchivePersons.map(() => REDACTED),
            direction: trace.persons.direction,
            correspondent: trace.persons.correspondent ? REDACTED : null,
            correspondentRole: trace.persons.correspondentRole,
          }
      : null,
    documentTypeResolution: trace.documentTypeResolution,
    refund: trace.refund
      ? {
          detected: trace.refund.detected,
          settled: trace.refund.settled,
          application: trace.refund.application,
          hintCodes: trace.refund.hintCodes,
          receiptDate: maskedDate(trace.refund.receiptDate),
          reason: safeText(trace.refund.reason, includeFacts),
        }
      : null,
    tagProposal: trace.tagProposal
      ? {
          tags: trace.tagProposal.tags,
          personTags: includeFacts
            ? trace.tagProposal.personTags.map(masked)
            : trace.tagProposal.personTags.map(() => REDACTED),
          aclTag: trace.tagProposal.aclTag,
          aclRule: trace.tagProposal.aclRule ? masked(trace.tagProposal.aclRule) : null,
          warnings: trace.tagProposal.warnings.map(masked),
          reviewRequired: trace.tagProposal.reviewRequired,
        }
      : null,
    titleWork: trace.titleWork
      ? {
          originalSubject: safeText(trace.titleWork.originalSubject, includeFacts),
          cleanedSubject: safeText(trace.titleWork.cleanedSubject, includeFacts),
          fallbackUsed: trace.titleWork.fallbackUsed,
          rule: trace.titleWork.rule,
          removedPersonNames: trace.titleWork.removedPersonNames.map((name) =>
            safeText(name, includeFacts),
          ),
        }
      : null,
    search: {
      queries: includeFacts
        ? trace.search.queries.map(masked)
        : trace.search.queries.map((_, index) => `Suchanfrage ${index + 1}`),
      queryCount: trace.search.queryCount,
      sensitiveTermsRemoved: trace.search.sensitiveTermsRemoved,
      originCounts: trace.search.originCounts,
      candidates: trace.search.candidates.map((candidate) =>
        sanitizeCandidate(candidate, includeFacts),
      ),
      filtered: includeFacts
        ? trace.search.filtered.map((item) => ({ ...item, query: masked(item.query) }))
        : trace.search.filtered.map((item) => ({
            code: item.code,
            query: '[redigiert]',
            reason: item.reason,
          })),
    },
    selection: trace.selection
      ? {
          offered: trace.selection.offered.map((candidate) =>
            sanitizeCandidate(candidate, includeFacts),
          ),
          candidateId: trace.selection.candidateId,
          code: trace.selection.code,
          reason: trace.selection.reason ? safeText(trace.selection.reason, includeFacts) : '',
          alternativeId: trace.selection.alternativeId,
          ambiguous: trace.selection.ambiguous,
          accepted: trace.selection.accepted,
          acceptedCode: trace.selection.acceptedCode,
          rejectionReasons: trace.selection.rejectionReasons.map(masked),
          conflict: trace.selection.conflict ? masked(trace.selection.conflict) : null,
          deviationJustification: trace.selection.deviationJustification
            ? safeText(trace.selection.deviationJustification, includeFacts)
            : null,
          validation: sanitizeValidation(trace.selection.validation, includeFacts),
          decisionMode: trace.selection.decisionMode,
          fallbackUsed: trace.selection.fallbackUsed,
          fallbackKind: trace.selection.fallbackKind,
          fallbackReason: trace.selection.fallbackReason,
          alternatives: trace.selection.alternatives,
          modelCandidateId: trace.selection.modelCandidateId,
          modelCode: trace.selection.modelCode,
        }
      : null,
    validation: trace.validation.map((rule) => ({
      id: rule.id,
      label: rule.label,
      passed: rule.passed,
      detail: safeText(rule.detail, includeFacts),
    })),
    skippedRules: trace.skippedRules.map(masked),
    expected: {
      code: masked(trace.expected.code ?? ''),
      matches: trace.expected.matches,
      ...(trace.expected.documentDate !== undefined
        ? {
            documentDate: trace.expected.documentDate,
            documentDateMatches: trace.expected.documentDateMatches,
          }
        : {}),
      ...(trace.expected.correspondent !== undefined
        ? {
            correspondent: masked(trace.expected.correspondent ?? ''),
            correspondentMatches: trace.expected.correspondentMatches,
          }
        : {}),
      ...(trace.expected.title !== undefined
        ? {
            title: trace.expected.title ? safeText(trace.expected.title, includeFacts) : '',
            titleMatches: trace.expected.titleMatches,
          }
        : {}),
    },
    error: trace.error ? { ...trace.error, message: masked(trace.error.message) } : null,
    outcome: outcome
      ? {
          kind: outcome.kind,
          ...(outcome.kind === 'classified'
            ? {
                code: outcome.code,
                path: codePath(
                  trace.search.candidates.find((candidate) => candidate.code === outcome.code) ?? {
                    path: [],
                  },
                  includeFacts,
                ),
                title: safeText(outcome.title, includeFacts),
                documentDate: includeFacts ? outcome.documentDate : undefined,
                dateUncertain: outcome.dateUncertain,
                dateReviewReason: outcome.dateReviewReason,
                correspondent:
                  includeFacts && outcome.correspondent ? masked(outcome.correspondent) : undefined,
                documentType: includeFacts ? outcome.documentType : undefined,
                tags: outcome.tags,
                customFields: outcome.customFields,
                snapshotCommit: outcome.snapshotCommit,
                decisionMode: outcome.decisionMode,
                uncertain: outcome.uncertain,
                fallback: outcome.fallback,
                ocrQuality: outcome.ocrQuality,
              }
            : {
                message: masked(outcome.message),
                code: outcome.code,
                decisionMode: outcome.kind === 'review' ? outcome.decisionMode : undefined,
                reasonCode: outcome.kind === 'review' ? outcome.reasonCode : undefined,
                uncertain: outcome.kind === 'review' ? outcome.uncertain : undefined,
                ocrQuality: outcome.kind === 'review' ? outcome.ocrQuality : undefined,
                fallbackMissing: outcome.kind === 'review' ? outcome.fallbackMissing : undefined,
                alternatives: outcome.kind === 'review' ? outcome.alternatives : undefined,
              }),
        }
      : null,
  };
}

export function diagnosticMarkdown(data: Record<string, unknown>): string {
  const field = (value: unknown, fallback: string): string =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;
  const lines = [
    '# Klassifikationsdiagnose',
    '',
    `- Status: ${field(data['status'], 'unbekannt')}`,
    `- Snapshot-Commit: ${field(data['snapshotCommit'], 'unbekannt')}`,
    `- Modell: ${field(data['model'], 'unbekannt')}`,
    `- Laufzeit: ${field(data['durationMs'], '0')} ms`,
    '',
    '```json',
    JSON.stringify(data, null, 2),
    '```',
  ];
  return lines.join('\n');
}
