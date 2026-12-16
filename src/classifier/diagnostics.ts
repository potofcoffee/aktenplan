import type { ClassificationTrace } from './types.js';

export interface DiagnosticExportOptions {
  readonly includeFacts: boolean;
}

function sanitizeCandidate(candidate: unknown, includeFacts: boolean): unknown {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const item = candidate as Record<string, unknown>;
  if (includeFacts) return item;
  const path = Array.isArray(item['path'])
    ? item['path'].map((part) => (typeof part === 'string' ? part.trim().split(/\s+/u)[0] : ''))
    : [];
  return {
    id: item['id'],
    code: item['code'],
    label: '[redigiert]',
    path,
    evidence: item['evidence'],
    searchScore: item['searchScore'],
    specificityBonus: item['specificityBonus'],
    rank: item['rank'],
    matchedKeywords: [],
    matchedAncestorTerms: [],
    triggeredBy: Array.isArray(item['triggeredBy'])
      ? item['triggeredBy'].map((_, index) => `Suchanfrage ${index + 1}`)
      : [],
    offered: item['offered'],
    excludedReason: item['excludedReason'],
  };
}

/** Entfernt OCR, Prompts, vollständige Modellantworten und standardmäßig erkannte Dokumentfakten. */
export function sanitizeDiagnosticTrace(
  trace: ClassificationTrace,
  options: DiagnosticExportOptions = { includeFacts: false },
): Record<string, unknown> {
  const outcome = trace.outcome;
  return {
    schemaVersion: 1,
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
    modelCalls: trace.modelCalls.map(
      ({ step, model, durationMs, promptTokens, completionTokens, validation, error }) => ({
        step,
        model,
        durationMs,
        promptTokens,
        completionTokens,
        validation,
        error,
      }),
    ),
    facts: options.includeFacts ? trace.facts : undefined,
    factsValidation: trace.factsValidation,
    search: {
      queries: options.includeFacts
        ? trace.search.queries
        : trace.search.queries.map((_, index) => `Suchanfrage ${index + 1}`),
      candidates: trace.search.candidates.map((candidate) =>
        sanitizeCandidate(candidate, options.includeFacts),
      ),
      filtered: options.includeFacts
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
            sanitizeCandidate(candidate, options.includeFacts),
          ),
          candidateId: trace.selection.candidateId,
          code: trace.selection.code,
          reason: options.includeFacts ? trace.selection.reason : undefined,
          validation: trace.selection.validation,
        }
      : null,
    validation: trace.validation,
    skippedRules: trace.skippedRules,
    expected: trace.expected,
    error: trace.error,
    outcome: outcome
      ? {
          kind: outcome.kind,
          ...(outcome.kind === 'classified'
            ? {
                code: outcome.code,
                path: options.includeFacts
                  ? (trace.search.candidates.find((candidate) => candidate.code === outcome.code)
                      ?.path ?? [])
                  : (trace.search.candidates
                      .find((candidate) => candidate.code === outcome.code)
                      ?.path.map((part) => part.trim().split(/\s+/u)[0]) ?? []),
                title: options.includeFacts ? outcome.title : '[redigiert]',
                documentDate: options.includeFacts ? outcome.documentDate : undefined,
                correspondent: options.includeFacts ? outcome.correspondent : undefined,
                documentType: options.includeFacts ? outcome.documentType : undefined,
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
