import type { PlanService } from '../data/index.js';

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
