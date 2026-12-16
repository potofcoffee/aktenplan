import type { PlanService } from '../data/index.js';
import type { PaperlessDocumentInput } from './prompt.js';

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
}

export interface DocumentEvent {
  readonly title: string;
  readonly date: string;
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
}

export type DiagnosticStatus = 'running' | 'classified' | 'review' | 'technical_error' | 'aborted';
export interface DiagnosticModelCall {
  readonly step: 'facts' | 'selection';
  readonly model: string;
  durationMs: number;
  promptTokens: number;
  completionTokens: number;
  validation: { valid: boolean; violations: readonly string[] } | null;
  error: string | null;
}
export interface DiagnosticCandidate extends ClassificationCandidate {
  readonly kind: 'group' | 'subject' | 'subsubject' | 'file';
  readonly searchScore: number;
  readonly specificityBonus: number;
  readonly rank: number;
  readonly matchedKeywords: readonly string[];
  readonly matchedAncestorTerms: readonly string[];
  readonly triggeredBy: readonly string[];
  readonly offered: boolean;
  readonly excludedReason: string | null;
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
  readonly modelCalls: DiagnosticModelCall[];
  facts: DocumentFacts | null;
  factsValidation: { valid: boolean; violations: readonly string[] } | null;
  readonly search: {
    queries: string[];
    candidates: DiagnosticCandidate[];
    filtered: { code: string; query: string; reason: string }[];
  };
  selection: {
    offered: readonly ClassificationCandidate[];
    candidateId: string | null;
    code: string | null;
    reason: string | null;
    validation: { valid: boolean; violations: readonly string[] } | null;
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
    modelCalls: [],
    facts: null,
    factsValidation: null,
    search: { queries: [], candidates: [], filtered: [] },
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
}

export interface ModelClient {
  complete(
    messages: readonly { role: 'system' | 'user'; content: string }[],
    schema: Record<string, unknown>,
    signal: AbortSignal,
    maxTokens: number,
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
