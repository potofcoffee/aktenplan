/** Quellenübergreifende, quellenneutrale Datenmodelle für die Ablage-Orchestrierung. */

export const SOURCE_KINDS = ['paperless', 'gmail', 'imap', 'datei', 'manuell'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const INFORMATION_PROFILES = ['dokument', 'email', 'datei', 'anhang'] as const;
export type InformationProfile = (typeof INFORMATION_PROFILES)[number];

export const JOB_PURPOSES = ['eingang', 'aufraumen'] as const;
export type JobPurpose = (typeof JOB_PURPOSES)[number];

export const FILING_STRATEGIES = [
  'nur-klassifizieren',
  'nur-dateiablage',
  'nur-paperless',
  'beides',
  'manuelle-pruefung',
] as const;
export type FilingStrategy = (typeof FILING_STRATEGIES)[number];

export const JOB_STATUSES = [
  'offen',
  'laufend',
  'pausiert',
  'pruefung',
  'erledigt',
  'fehlgeschlagen',
  'abgebrochen',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Stabile Referenz auf ein Objekt in einem konfigurierten Quellsystem. */
export interface SourceReference {
  readonly kind: SourceKind;
  readonly sourceId: string;
  readonly objectId: string;
}

/**
 * Normalisiertes Informationsobjekt. Der Inhalt ist ausnahmslos unvertrauenswürdiger
 * Fachdatenstrom und wird niemals als Anweisung ausgewertet. Es wird nicht dauerhaft
 * in der Datenbank gespeichert, sondern zur Verarbeitung aus der Quelle nachgeladen.
 */
export interface InformationObject {
  readonly reference: SourceReference;
  readonly profile: InformationProfile;
  readonly title: string;
  readonly content: string;
  readonly metadata: Readonly<Record<string, string>>;
  readonly receivedAt: string;
  readonly alreadyClassified: boolean;
  readonly restricted: boolean;
  readonly sizeBytes?: number | undefined;
}

/** Aufgelöstes, gegen den aktiven Snapshot geprüftes Aktenzeichen. */
export interface ResolvedAktenzeichen {
  readonly code: string;
  readonly title: string;
  readonly kind: 'group' | 'subject' | 'subsubject' | 'file';
  readonly path: readonly { readonly code: string; readonly title: string }[];
  /** Aus Code und bereinigter Bezeichnung abgeleiteter, sicherer Ordnername. */
  readonly folderPath: string;
}

export type ClassificationStatus = 'classified' | 'review' | 'skip' | 'error';

export interface ClassificationProposal {
  readonly status: ClassificationStatus;
  readonly code: string | null;
  readonly title: string | null;
  readonly documentDate: string | null;
  readonly tags: readonly string[];
  readonly customFields: readonly { readonly field_name: string; readonly value: string }[];
  readonly documentType: string | null;
  readonly language: string | null;
  readonly correspondent: string | null;
  readonly aktenzeichen: ResolvedAktenzeichen | null;
  readonly snapshotCommit: string | null;
  readonly reason: string | null;
  readonly errorCode: string | null;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

export type FilingAction =
  | {
      readonly type: 'paperless.assign';
      readonly code: string;
      readonly path: readonly string[];
      readonly documentDate: string | null;
    }
  | {
      readonly type: 'file.file';
      readonly path: readonly string[];
      readonly objectId: string;
    }
  | {
      readonly type: 'gmail.label';
      readonly messageId: string;
      readonly labelNames: readonly string[];
    }
  | {
      readonly type: 'imap.move';
      readonly objectId: string;
      readonly path: readonly string[];
      readonly uidvalidity: string | null;
    }
  | {
      readonly type: 'paperless.import';
      readonly objectId: string;
      readonly attachmentId: string;
      readonly hash: string;
      readonly code: string;
      readonly path: readonly string[];
    };

export interface Attachment {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

export interface AttachmentProvider {
  fetch(reference: SourceReference, attachmentId: string): Promise<Attachment | null>;
}

export interface ActionPlan {
  readonly actions: readonly FilingAction[];
  readonly dryRun: boolean;
  readonly approvedBy: string | null;
  readonly reviewRequired: boolean;
  readonly executionBlocked: string | null;
  readonly warnings: readonly string[];
  readonly code: string | null;
  readonly folderPath: string | null;
}

export interface Job {
  readonly id: string;
  readonly reference: SourceReference;
  readonly purpose: JobPurpose;
  readonly profile: InformationProfile;
  readonly strategy: FilingStrategy;
  readonly priority: number;
  readonly dryRun: boolean;
  readonly approvedBy: string | null;
  readonly requestedBy: string;
  readonly snapshotCommit: string | null;
  readonly status: JobStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly checkpoint: string | null;
  readonly cancelRequested: boolean;
  readonly nextAttemptAt: string | null;
  readonly lastError: string | null;
  readonly classificationCode: string | null;
  readonly reviewReason: string | null;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly costEuro: number;
  readonly progress: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
}

export interface CreateJobInput {
  readonly reference: SourceReference;
  readonly purpose: JobPurpose;
  readonly profile: InformationProfile;
  readonly strategy: FilingStrategy;
  readonly dryRun: boolean;
  readonly approvedBy: string | null;
  readonly requestedBy: string;
  readonly snapshotCommit: string | null;
  readonly maxAttempts?: number | undefined;
}

export interface AuditEntry {
  readonly id: string;
  readonly at: string;
  readonly actor: string;
  readonly jobId: string | null;
  readonly event: string;
  readonly detail: string;
}
