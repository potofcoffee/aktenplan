import type { ClassificationTrace, DiagnosticCandidate, ValidationDetail } from './types.js';

export interface DiagnosticExportOptions {
  readonly includeFacts: boolean;
}

const REDACTED = '[redigiert]';

function sanitizeValidation(
  detail: ValidationDetail | null,
  includeFacts: boolean,
): ValidationDetail | null {
  if (!detail) return null;
  if (includeFacts) return detail;
  const placeholders = (values: readonly string[] | undefined): string[] =>
    Array.isArray(values) ? values.map(() => REDACTED) : [];
  return {
    valid: detail.valid,
    violations: detail.violations,
    schemaDeviations: placeholders(detail.schemaDeviations),
    normalizations: placeholders(detail.normalizations),
    discarded: placeholders(detail.discarded),
  };
}

function codePath(
  candidate: { readonly path?: readonly unknown[] } | null | undefined,
  includeFacts: boolean,
): string[] {
  const value: unknown = candidate?.path;
  if (!Array.isArray(value)) return [];
  const path = value as readonly unknown[];
  return path.map((part) =>
    typeof part === 'string' ? (includeFacts ? part : (part.trim().split(/\s+/u)[0] ?? '')) : '',
  );
}

function sanitizeCandidate(candidate: unknown, includeFacts: boolean): unknown {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const item = candidate as DiagnosticCandidate;
  if (includeFacts) return item;
  return {
    id: item.id,
    code: item.code,
    label: REDACTED,
    path: codePath(item, false),
    evidence: item.evidence,
    evidenceParts: item.evidenceParts,
    origins: item.origins,
    searchScore: item.searchScore,
    specificityBonus: item.specificityBonus,
    rank: item.rank,
    kind: item.kind,
    matchedKeywords: [],
    matchedAncestorTerms: [],
    triggeredBy: Array.isArray(item.triggeredBy)
      ? item.triggeredBy.map((_, index) => `Suchanfrage ${index + 1}`)
      : [],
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
    schemaVersion: 2,
    status: trace.status,
    snapshotCommit: trace.snapshotCommit,
    model: trace.model,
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
      ? trace.normalizationWarnings
      : trace.normalizationWarnings.map(() => REDACTED),
    suggestedGroups: trace.suggestedGroups
      ? {
          proposed: trace.suggestedGroups.proposed,
          valid: trace.suggestedGroups.valid,
          invalid: trace.suggestedGroups.invalid,
          rationale: includeFacts ? trace.suggestedGroups.rationale : REDACTED,
        }
      : null,
    search: {
      queries: includeFacts
        ? trace.search.queries
        : trace.search.queries.map((_, index) => `Suchanfrage ${index + 1}`),
      originCounts: trace.search.originCounts,
      candidates: trace.search.candidates.map((candidate) =>
        sanitizeCandidate(candidate, includeFacts),
      ),
      filtered: includeFacts
        ? trace.search.filtered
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
          reason: includeFacts ? trace.selection.reason : REDACTED,
          alternativeId: trace.selection.alternativeId,
          ambiguous: trace.selection.ambiguous,
          accepted: trace.selection.accepted,
          acceptedCode: trace.selection.acceptedCode,
          rejectionReasons: trace.selection.rejectionReasons,
          validation: sanitizeValidation(trace.selection.validation, includeFacts),
        }
      : null,
    validation: trace.validation.map((rule) => ({
      id: rule.id,
      label: rule.label,
      passed: rule.passed,
      detail: includeFacts ? rule.detail : REDACTED,
    })),
    skippedRules: trace.skippedRules,
    expected: trace.expected,
    error: trace.error,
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
                title: includeFacts ? outcome.title : REDACTED,
                documentDate: includeFacts ? outcome.documentDate : undefined,
                correspondent: includeFacts ? outcome.correspondent : undefined,
                documentType: includeFacts ? outcome.documentType : undefined,
                tags: outcome.tags,
                customFields: outcome.customFields,
                snapshotCommit: outcome.snapshotCommit,
              }
            : { message: outcome.message, code: outcome.code }),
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
