import type { PlanSnapshot } from '../data/types.js';

/** Zweck eines Archivierungsauftrags; bestimmt die Rechte- und Wiederholungslogik. */
export const AUTOARCHIVE_ZWECKE = ['eingang', 'test', 'reklassifizierung'] as const;
export type AutoArchiveZweck = (typeof AUTOARCHIVE_ZWECKE)[number];

/** Persistierter Zustand eines Auftrags. Checkpoints liegen in `phase`. */
export const AUTOARCHIVE_STATUS = [
  'offen',
  'in_arbeit',
  'klassifiziert',
  'metadaten',
  'acl',
  'pruefung',
  'abgeschlossen',
  'fehlgeschlagen',
  'abgebrochen',
] as const;
export type AutoArchiveStatus = (typeof AUTOARCHIVE_STATUS)[number];

/** Feste, datensparsame Fehlercodes – niemals OCR-Inhalte, Namen oder Geheimnisse. */
export type AutoArchiveFehler =
  | 'dokument_nicht_gefunden'
  | 'text_nicht_verfuegbar'
  | 'unleserlich'
  | 'klassifikation_technisch'
  | 'klassifikation_ungueltig'
  | 'profil_inkompatibel'
  | 'aktenzeichen_nicht_im_snapshot'
  | 'fachlich_unsicher'
  | 'metadaten_teilfehler'
  | 'readback_fehlgeschlagen'
  | 'acl_widerspruch'
  | 'paperless_fehler'
  | 'paperless_ai_ausstehend'
  | 'netzwerk'
  | 'zeitueberschreitung';

export type AutoArchiveAclEntscheidung = 'ausstehend' | 'freigabe' | 'pruefung' | 'unveraendert';

/** Opaque Paperless-Berechtigungswerte; der Betreiber prüft die Versionssemantik. */
export interface AclZiel {
  readonly owner?: number;
  readonly users: readonly { readonly userId: number; readonly permission: number }[];
  readonly groups: readonly { readonly groupId: number; readonly permission: number }[];
}

/** Geschützte Konfiguration des Abschluss- und Rechteverhaltens. */
export interface AutoArchiveConfig {
  readonly paperlessUrl: string;
  readonly paperlessToken: string;
  readonly triggerTag: string;
  readonly successTag: string;
  readonly testTag: string;
  readonly reviewTag: string;
  readonly aclPruefenTag: string;
  readonly aclFreigabeTag: string;
  readonly intervallSekunden: number;
  readonly maxParallel: number;
  readonly maxVersuche: number;
  readonly backoffSekunden: number;
  readonly batchGroesse: number;
  readonly trockenlauf: boolean;
  readonly selbstKlassifizieren: boolean;
  /** Nur explizit zugeordnete ACL-Tags dürfen Rechte setzen; leer = keine Freigabe. */
  readonly aclZuordnung: Readonly<Record<string, AclZiel>>;
  /** Temporäre Gruppe für AI-Test-Zugriff; 0 = keine temporäre Freigabe. */
  readonly testGruppe: number;
  readonly aktenzeichenFeld: string;
}

/** Fernlesen eines Paperless-Dokuments; ohne OCR-Text und ohne Geheimnisse. */
export interface PaperlessDokument {
  readonly id: number;
  readonly title: string;
  readonly documentDate: string | null;
  readonly correspondent: number | null;
  readonly documentType: number | null;
  readonly tags: readonly number[];
  readonly tagNames: readonly string[];
  readonly customFields: Readonly<Record<string, unknown>>;
  readonly owner: number | null;
  readonly permissions: readonly {
    readonly user?: number | null;
    readonly group?: number | null;
    readonly permission: number;
  }[];
  readonly originalFileName: string | null;
  readonly content: string | null;
}

/** Nur technische Kennungen und Zahlen – für Readback-Vergleiche. */
export interface ReadbackErgebnis {
  readonly ok: boolean;
  readonly fehler: readonly string[];
}

/** Genau die Felder, die der Abschlussmechanismus verändern darf. */
export interface DokumentPatch {
  readonly title?: string;
  readonly documentDate?: string | null;
  readonly correspondent?: number | null;
  readonly documentType?: number | null;
  /** Tag-Namen; der Client löst sie gegen das Paperless-Vokabular auf. */
  readonly tagsAdd?: readonly string[];
  readonly tagsRemove?: readonly string[];
  /** Feldname → Wert; der Client löst die Feldkennung auf. */
  readonly customFields?: Readonly<Record<string, string>>;
  readonly owner?: number | null;
  readonly permissions?: readonly {
    readonly user?: number;
    readonly group?: number;
    readonly permission: number;
  }[];
}

/** Normalisiertes Klassifikationsergebnis beider Bezugsquellen. */
export interface AutoKlassifikation {
  readonly code: string | null;
  readonly title: string | null;
  readonly documentDate: string | null;
  readonly correspondent: string | null;
  readonly documentType: string | null;
  readonly tags: readonly string[];
  readonly aclTag: string | null;
  readonly customFields: Readonly<Record<string, string>>;
  readonly dateUncertain: boolean;
  readonly personConfident: boolean;
  readonly fachlichUnsicher: boolean;
  /** Bei unleserlichem OCR bleiben vorhandene manuelle Werte unangetastet. */
  readonly preserveExisting?: boolean;
  readonly snapshotCommit: string;
  readonly quelle: 'aktenplan' | 'paperless-ai';
}

/** Ergebnis der best-effort Metadatenvereinigung; vorhandene Werte bleiben erhalten. */
export interface MetadataPatch {
  readonly title?: string;
  readonly documentDate?: string | null;
  readonly correspondent?: number | null;
  readonly documentType?: number | null;
  /** Tag-Namen; der Client löst sie gegen das Paperless-Vokabular auf. */
  readonly tagsAdd: readonly string[];
  readonly tagsRemove: readonly string[];
  /** Feldname → Wert; der Client löst die Feldkennung auf. */
  readonly customFields: Readonly<Record<string, string>>;
  readonly applied: readonly string[];
  readonly preserved: readonly string[];
  readonly reviewTags: readonly string[];
  readonly complete: boolean;
}

export interface AclEntscheidung {
  readonly entscheidung: AutoArchiveAclEntscheidung;
  readonly owner?: number;
  readonly users: readonly { readonly userId: number; readonly permission: number }[];
  readonly groups: readonly { readonly groupId: number; readonly permission: number }[];
  /** Temporärer AI-Test-Zugriff, der nach Abschluss zuverlässig entzogen wird. */
  readonly temporaer: readonly { readonly groupId: number; readonly permission: number }[];
  readonly addTags: readonly string[];
  readonly removeTags: readonly string[];
  /** Bei Reklassifizierung werden bestehende Rechte zusammengeführt statt ersetzt. */
  readonly ersetzen: boolean;
  readonly reason: string;
}

export interface AutoArchiveJob {
  readonly id: string;
  readonly documentId: number;
  readonly zweck: AutoArchiveZweck;
  readonly status: AutoArchiveStatus;
  readonly phase: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly nextAttemptAt: string | null;
  readonly lastError: string | null;
  readonly reviewReason: string | null;
  readonly snapshotCommit: string | null;
  readonly code: string | null;
  readonly codeHash: string | null;
  readonly aclTag: string | null;
  readonly aclDecision: AutoArchiveAclEntscheidung;
  readonly readbackOk: boolean;
  readonly dryRun: boolean;
  readonly tempAccess: boolean;
  readonly ownedTags: readonly string[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
}

export interface NeuerJob {
  readonly documentId: number;
  readonly zweck: AutoArchiveZweck;
  readonly dryRun: boolean;
  readonly snapshotCommit?: string | null;
}

export interface AutoArchiveAudit {
  readonly id: string;
  readonly at: string;
  readonly actor: string;
  readonly documentId: number;
  readonly aktion: string;
  readonly detail: string;
}

export interface ReviewEintrag {
  readonly id: string;
  readonly documentId: number;
  readonly jobId: string;
  readonly grund: AutoArchiveFehler;
  readonly createdAt: string;
  readonly erledigtAt: string | null;
}

export interface VerarbeitungsErgebnis {
  readonly jobId: string;
  readonly status: AutoArchiveStatus;
  readonly code: string | null;
  readonly grund: AutoArchiveFehler | null;
  readonly wiederholen: boolean;
}

/** Kontext für die deterministische Best-Effort-Entscheidung. */
export interface PolicyKontext {
  readonly snapshot: PlanSnapshot;
  readonly config: AutoArchiveConfig;
  readonly zweck: AutoArchiveZweck;
  readonly trockenlauf: boolean;
}
