import { allowedOutputTags } from '../classifier/metadata.js';
import type { ClassificationResult, ClassificationTrace } from '../classifier/types.js';
import type {
  AclEntscheidung,
  AutoKlassifikation,
  AutoArchiveFehler,
  MetadataPatch,
  PaperlessDokument,
  PolicyKontext,
} from './types.js';

/** ACL-Freigabe bleibt in jeder Schreibweise ausgeschlossen. */
function isAclFreigabe(value: string): boolean {
  return (
    value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/gu, '')
      .toLocaleLowerCase('de')
      .replace(/[^\p{L}\p{N}]/gu, '') === 'aclfreigabe'
  );
}

function exists(code: string | null, kontext: PolicyKontext): boolean {
  return code !== null && kontext.snapshot.byCode.has(code);
}

/**
 * Wählt höchstens ein bereits im Snapshot vorhandenes Aktenzeichen. Es wird nie
 * ein Code erfunden; bei konkurrierenden Kandidaten gleicher Evidenz wird die
 * übergeordnete Position gewählt, sofern sie im Snapshot existiert.
 */
export function bestEffortCode(
  trace: ClassificationTrace | null,
  kontext: PolicyKontext,
): string | null {
  const offered = trace?.selection?.offered ?? [];
  const tiefe = (code: string): number => code.split('.').length;
  const gueltig = offered
    .filter((candidate) => exists(candidate.code, kontext))
    .sort((left, right) => right.evidence - left.evidence || tiefe(left.code) - tiefe(right.code));
  if (gueltig.length === 0) return null;
  const bester = gueltig[0]!;
  const gleich = gueltig.filter((candidate) => candidate.evidence === bester.evidence);
  // Bei Gleichstand gilt die nächsthöhere, im Snapshot vorhandene Oberposition.
  // Gibt es mehrere gleichrangige Positionen ohne gemeinsame Oberposition, wird
  // keine willkürliche lexikografische Auswahl getroffen.
  const kandidaten = gleich.map((candidate) => candidate.code);
  const istOberposition = (code: string, andere: readonly string[]): boolean =>
    andere.every(
      (other) => other === code || other.startsWith(`${code}.`) || other.startsWith(`${code}-`),
    );
  const ober = kandidaten.find(
    (code) =>
      istOberposition(code, kandidaten) &&
      (kontext.snapshot.byCode.get(code)?.kind ?? 'file') !== 'file',
  );
  if (ober) return ober;
  const tiefste = Math.min(...gleich.map((candidate) => tiefe(candidate.code)));
  const tiefsteKandidaten = gleich.filter((candidate) => tiefe(candidate.code) === tiefste);
  return tiefsteKandidaten.length === 1 ? tiefsteKandidaten[0]!.code : null;
}

/** Übernimmt eine gültige Klassifikation einschließlich Personen- und ACL-Tag. */
export function classificationFromResult(
  result: ClassificationResult,
  trace: ClassificationTrace | null,
  kontext: PolicyKontext,
): AutoKlassifikation {
  const commit = kontext.snapshot.commit;
  if (result.kind === 'classified') {
    const aclTag = result.aclTag && !isAclFreigabe(result.aclTag) ? result.aclTag : 'ACL-Prüfen';
    const customFields: Record<string, string> = {};
    for (const field of result.customFields) customFields[field.field_name] = field.value;
    return {
      code: exists(result.code, kontext) ? result.code : null,
      title: result.fallback?.kind === 'unreadable' ? null : result.title,
      documentDate: result.fallback?.kind === 'unreadable' ? null : result.documentDate,
      correspondent: result.fallback?.kind === 'unreadable' ? null : result.correspondent,
      documentType:
        result.fallback?.kind === 'unreadable'
          ? null
          : (result.documentType ?? kontext.snapshot.metadata.fallbackType),
      tags: [...result.tags],
      aclTag,
      customFields,
      dateUncertain: result.fallback?.kind === 'unreadable' ? true : result.dateUncertain,
      personConfident: aclTag !== 'ACL-Prüfen',
      fachlichUnsicher:
        result.fallback?.used === true ||
        result.uncertain === true ||
        aclTag === 'ACL-Prüfen' ||
        Boolean(result.warnings?.length) ||
        !exists(result.code, kontext),
      ...(result.fallback?.kind === 'unreadable' ? { preserveExisting: true } : {}),
      snapshotCommit: result.snapshotCommit || commit,
      quelle: 'aktenplan',
    };
  }
  // Fachliche Unsicherheit oder technischer Fehler: best-effort aus bereits
  // belegten Kandidaten, ohne eigene Klassifikation und ohne neue Modellaufrufe.
  const code = bestEffortCode(trace, kontext);
  return {
    code,
    title: null,
    documentDate: null,
    correspondent: null,
    documentType: null,
    tags: [],
    aclTag: 'ACL-Prüfen',
    customFields: {},
    dateUncertain: true,
    personConfident: false,
    fachlichUnsicher: true,
    snapshotCommit: commit,
    quelle: 'aktenplan',
  };
}

/**
 * Liest die von Paperless-AI bereits geschriebenen Metadaten. Der Korrespondent
 * bleibt unverändert, weil der Vertrag keine belastbare Paperless-Berechtigung
 * und keine Korrespondentenauflösung bereitstellt.
 */
export function classificationFromPaperless(
  document: PaperlessDokument,
  kontext: PolicyKontext,
): AutoKlassifikation {
  const raw = document.customFields[kontext.config.aktenzeichenFeld];
  const code = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  const aclAllowed = new Set(kontext.snapshot.metadata.aclAllowed);
  const aclTag =
    document.tagNames.find(
      (tag) => aclAllowed.has(tag) && !isAclFreigabe(tag) && tag !== 'ACL-Prüfen',
    ) ?? 'ACL-Prüfen';
  const review = kontext.config.reviewTag;
  return {
    code: exists(code, kontext) ? code : null,
    title: document.title.trim() || null,
    documentDate: document.documentDate || null,
    correspondent: null,
    documentType: null,
    tags: document.tagNames.filter((tag) => tag !== review),
    aclTag,
    customFields: {},
    dateUncertain: !document.documentDate,
    personConfident: aclTag !== 'ACL-Prüfen',
    fachlichUnsicher:
      !exists(code, kontext) ||
      aclTag === 'ACL-Prüfen' ||
      document.tagNames.includes(review) ||
      document.tagNames.includes('Zuordnung prüfen'),
    snapshotCommit: kontext.snapshot.commit,
    quelle: 'paperless-ai',
  };
}

/**
 * Vereinigt Vorschläge mit dem Ist-Zustand. Nicht gesicherte Werte, vorhandene
 * Korrekturen und fremde Tags werden bewusst nicht überschrieben.
 */
export function mergeMetadata(
  klassifikation: AutoKlassifikation,
  document: PaperlessDokument,
  kontext: PolicyKontext,
  ownedTags: readonly string[],
): MetadataPatch {
  const { config, snapshot } = kontext;
  const allowed = allowedOutputTags(snapshot);
  const aclErlaubt = new Set(snapshot.metadata.aclAllowed);
  const processed = document.tagNames.includes(config.successTag);
  const neu = kontext.zweck === 'reklassifizierung' || kontext.zweck === 'test';
  const ueberschreiben = neu || !processed;

  const applied: string[] = [];
  const preserved: string[] = [];
  const tagsAdd = new Set<string>();
  const tagsRemove = new Set<string>();
  const customFields: Record<string, string> = {};
  const existing = new Set(document.tagNames);

  for (const tag of klassifikation.tags) {
    if (isAclFreigabe(tag)) continue;
    if (!allowed.has(tag) && tag !== config.reviewTag && !aclErlaubt.has(tag)) continue;
    if (!existing.has(tag)) tagsAdd.add(tag);
  }
  if (klassifikation.fachlichUnsicher || klassifikation.code === null)
    tagsAdd.add(config.reviewTag);
  if (klassifikation.aclTag === 'ACL-Prüfen') tagsAdd.add(config.aclPruefenTag);
  if (
    klassifikation.quelle === 'aktenplan' &&
    !klassifikation.documentType &&
    allowed.has('Sonstiges')
  )
    tagsAdd.add('Sonstiges');

  // Nur selbst zuvor vergebene kontrollierte Tags werden bei einer
  // Reklassifizierung entfernt; manuelle Tags bleiben unangetastet.
  const vorgeschlagen = new Set([...tagsAdd, ...klassifikation.tags]);
  for (const tag of ownedTags) {
    if (!vorgeschlagen.has(tag) && existing.has(tag) && (allowed.has(tag) || aclErlaubt.has(tag)))
      tagsRemove.add(tag);
  }
  for (const tag of tagsRemove) tagsAdd.delete(tag);

  const preserveExisting = klassifikation.preserveExisting === true;
  let title: string | undefined;
  if (
    klassifikation.title &&
    ueberschreiben &&
    klassifikation.title !== document.title &&
    (!preserveExisting || !document.title.trim())
  ) {
    title = klassifikation.title.slice(0, 128);
    applied.push('titel');
  } else if (klassifikation.title && document.title && (!ueberschreiben || preserveExisting)) {
    preserved.push('titel');
  } else if (preserveExisting && document.title.trim()) {
    preserved.push('titel');
  }

  let documentDate: string | null | undefined;
  if (
    klassifikation.documentDate &&
    !klassifikation.dateUncertain &&
    ueberschreiben &&
    klassifikation.documentDate !== document.documentDate &&
    (!preserveExisting || !document.documentDate)
  ) {
    documentDate = klassifikation.documentDate;
    applied.push('datum');
  } else if (!document.documentDate) {
    preserved.push('datum_leer');
  } else {
    preserved.push('datum');
  }

  const existingCode = document.customFields[config.aktenzeichenFeld];
  if (klassifikation.code && ueberschreiben && (!preserveExisting || !existingCode)) {
    customFields[config.aktenzeichenFeld] = klassifikation.code;
    applied.push('aktenzeichen');
  } else {
    preserved.push('aktenzeichen');
  }

  // Ein unbekannter Korrespondent wird unverändert gelassen (Issue #31).
  preserved.push('korrespondent');
  // Ein unbekannter Dokumenttyp wird über den kontrollierten Tag 'Sonstiges'
  // ausgewiesen, nicht über eine spekulative Paperless-Zuordnung.
  preserved.push('dokumenttyp');

  return {
    ...(title !== undefined ? { title } : {}),
    ...(documentDate !== undefined ? { documentDate } : {}),
    tagsAdd: [...tagsAdd],
    tagsRemove: [...tagsRemove],
    customFields,
    applied,
    preserved,
    reviewTags: [...tagsAdd].filter(
      (tag) => tag === config.reviewTag || tag === config.aclPruefenTag,
    ),
    complete:
      klassifikation.code !== null &&
      (Object.keys(customFields).length > 0 ||
        (typeof existingCode === 'string' && existingCode.trim() !== '')),
  };
}

/**
 * Rechte werden nur bei eindeutig belegter Person und erfolgreich verifizierter
 * Metadatenpersistenz gesetzt. Fehlende Zuordnung, Widersprüche und eine
 * Reklassifizierung mit fremdem Eigentümer führen zum restriktiven Auffangpfad.
 */
export function decideAcl(
  klassifikation: AutoKlassifikation,
  document: PaperlessDokument,
  kontext: PolicyKontext,
  readbackOk: boolean,
  tempAccess: boolean,
): AclEntscheidung {
  const { config } = kontext;
  const leer: AclEntscheidung = {
    entscheidung: 'ausstehend',
    users: [],
    groups: [],
    temporaer: [],
    addTags: [],
    removeTags: [],
    ersetzen: true,
    reason: 'metadaten_nicht_verifiziert',
  };
  if (!readbackOk) return leer;

  const aclTag = klassifikation.aclTag;
  const tag = aclTag && !isAclFreigabe(aclTag) ? aclTag : 'ACL-Prüfen';
  const temporaer =
    tempAccess && config.testGruppe > 0 ? [{ groupId: config.testGruppe, permission: 1 }] : [];
  const pruefung = (reason: string): AclEntscheidung => ({
    entscheidung: 'pruefung',
    users: [],
    groups: [],
    temporaer,
    addTags: [config.aclPruefenTag, config.reviewTag],
    removeTags: [],
    ersetzen: false,
    reason,
  });

  // Die Paperless-AI-Route liefert nur einen Modellvorschlag; ohne eigene
  // OCR-Belegprüfung darf daraus keine Rechtefreigabe erfolgen.
  if (klassifikation.quelle === 'paperless-ai') return pruefung('modellvorschlag_nicht_belegt');
  if (!tag || tag === 'ACL-Prüfen' || !klassifikation.personConfident)
    return pruefung('person_nicht_eindeutig');
  const ziel = config.aclZuordnung[tag];
  if (!ziel || (ziel.owner === undefined && ziel.users.length === 0 && ziel.groups.length === 0))
    return pruefung('keine_berechtigungsinformation');

  if (kontext.zweck === 'reklassifizierung') {
    if (document.owner !== null && ziel.owner !== undefined && document.owner !== ziel.owner)
      return pruefung('bestehender_eigentuemer');
    if (
      document.permissions.some(
        (permission) =>
          (permission.user !== null &&
            permission.user !== undefined &&
            !ziel.users.some((entry) => entry.userId === permission.user)) ||
          (permission.group !== null &&
            permission.group !== undefined &&
            !ziel.groups.some((entry) => entry.groupId === permission.group)),
      )
    )
      return pruefung('bestehende_rechte');
  }

  return {
    entscheidung: 'freigabe',
    ...(ziel.owner !== undefined ? { owner: ziel.owner } : {}),
    users: ziel.users,
    groups: ziel.groups,
    temporaer,
    addTags: [],
    removeTags: document.tagNames.includes(config.aclPruefenTag) ? [config.aclPruefenTag] : [],
    ersetzen: kontext.zweck !== 'reklassifizierung',
    reason: 'eindeutig_belegt',
  };
}

export interface AbschlussPruefung {
  readonly metadataComplete: boolean;
  readonly readbackOk: boolean;
  readonly acl: AclEntscheidung;
  readonly fehler: AutoArchiveFehler | null;
  readonly trockenlauf: boolean;
}

/**
 * Inbox darf ausschließlich nach erfolgreichem Readback und abgeschlossener
 * ACL-Behandlung entfernt werden. Ein Trockenlauf verändert nie den Ist-Zustand.
 */
export function abschlussBereit(input: AbschlussPruefung): boolean {
  return (
    !input.trockenlauf &&
    input.metadataComplete &&
    input.readbackOk &&
    input.fehler === null &&
    input.acl.entscheidung !== 'ausstehend'
  );
}

const DAUERHAFT: ReadonlySet<AutoArchiveFehler> = new Set<AutoArchiveFehler>([
  'dokument_nicht_gefunden',
  'text_nicht_verfuegbar',
  'unleserlich',
  'profil_inkompatibel',
  'aktenzeichen_nicht_im_snapshot',
  'acl_widerspruch',
]);

export interface Wiederholung {
  readonly retry: boolean;
  readonly delayMs: number;
  readonly dauerhaft: boolean;
}

/** Begrenzte Wiederholungen mit exponentiellem Backoff; keine Endlosschleife. */
export function wiederholung(
  fehler: AutoArchiveFehler,
  attempts: number,
  maxAttempts: number,
  baseSeconds: number,
): Wiederholung {
  const dauerhaft = DAUERHAFT.has(fehler);
  if (dauerhaft || attempts >= maxAttempts) return { retry: false, delayMs: 0, dauerhaft: true };
  const exponent = Math.min(Math.max(attempts - 1, 0), 12);
  const delayMs = Math.min(Math.max(baseSeconds, 1) * 2 ** exponent, 3600) * 1000;
  return { retry: true, delayMs, dauerhaft: false };
}
