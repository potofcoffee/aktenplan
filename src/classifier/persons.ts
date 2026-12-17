import type { PlanSnapshot } from '../data/types.js';
import { findIdentityInOcr, jointSupportedByOcr, roleSupportedByOcr } from './ocr-evidence.js';
import type {
  ClassifierOptions,
  CorrespondenceRole,
  DocumentFacts,
  PersonIdentity,
} from './types.js';

const salutations = new Set([
  'frau',
  'herr',
  'fräulein',
  'herrn',
  'madame',
  'monsieur',
  'ms',
  'mr',
  'mrs',
]);
const academicTitles = new Set([
  'dr',
  'prof',
  'dipl',
  'ing',
  'mag',
  'med',
  'phd',
  'pd',
  'sr',
  'jun',
]);

const normalize = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLocaleLowerCase('de')
    .replace(/[.,;:!?()[\]{}"'`´]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

function nameKey(value: string): string {
  return normalize(value)
    .split(' ')
    .filter((part) => part.length > 0)
    .sort()
    .join(' ');
}

/** Entfernt Anreden, Titel und überflüssige Leerzeichen aus einer Personenangabe. */
export function normalizePersonName(value: string): string {
  const cleaned = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/[.,;:!?()[\]{}"'`´]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return cleaned
    .split(' ')
    .filter((part) => part.length > 0 && !salutations.has(part.toLocaleLowerCase('de')))
    .filter((part) => !academicTitles.has(part.toLocaleLowerCase('de').replace(/[.-]/gu, '')))
    .join(' ')
    .trim();
}

export function formatPerson(value: string): string {
  const normalized = normalizePersonName(value);
  if (normalized.includes(' ')) {
    const pieces = normalized.split(' ');
    const last = pieces.pop() ?? '';
    return `${last}, ${pieces.join(' ')}`;
  }
  return normalized;
}

function familyName(options: ClassifierOptions): string {
  const configured = (options.archiveFamily ?? '').trim().replace(/^familie\s+/iu, '');
  if (configured) return configured;
  for (const display of [...Object.values(options.aliases), ...options.archiveMembers]) {
    if (/^familie\s+/iu.test(display.trim())) return display.trim().replace(/^familie\s+/iu, '');
  }
  return '';
}

export interface PersonResolution {
  readonly label: string | null;
  readonly matchedSubjects: readonly string[];
  readonly family: boolean;
}

export function resolvePersons(
  subjects: readonly string[],
  options: ClassifierOptions,
): PersonResolution {
  const known = [
    ...options.archiveMembers,
    ...Object.keys(options.aliases),
    ...Object.values(options.aliases),
  ];
  const knownKeys = new Map<string, string>();
  for (const entry of known) {
    const key = nameKey(normalizePersonName(entry));
    if (key) knownKeys.set(key, entry);
  }
  const familyRaw = familyName(options);
  const surname = normalize(familyRaw);
  const matched: string[] = [];
  const displays: string[] = [];
  let family = false;
  for (const subject of subjects) {
    const cleaned = normalizePersonName(subject);
    if (!cleaned) continue;
    const normalized = normalize(cleaned);
    if (surname && normalized.includes('familie') && normalized.includes(surname)) {
      family = true;
      if (!matched.includes(subject)) matched.push(subject);
      continue;
    }
    const key = nameKey(cleaned);
    const source = knownKeys.get(key);
    if (!source) continue;
    if (!matched.includes(subject)) matched.push(subject);
    const display = (options.aliases[source] ?? source).trim().replace(/\s+/gu, ' ');
    const label = /^familie\s+/iu.test(display)
      ? display
      : display.includes(',')
        ? display.replace(/\s*,\s*/gu, ', ')
        : formatPerson(normalizePersonName(display));
    if (label && !displays.includes(label)) displays.push(label);
  }
  if (family) {
    return {
      label: `Familie ${familyRaw || surname}`,
      matchedSubjects: matched,
      family: true,
    };
  }
  if (!displays.length) return { label: null, matchedSubjects: matched, family: false };
  return { label: displays.join(' und '), matchedSubjects: matched, family: false };
}

/** Entfernt eindeutig redundante Namensangaben aus dem Betreff. */
export function cleanSubject(subject: string, resolution: PersonResolution): string {
  let result = subject.replace(/\s+/gu, ' ').trim();
  const values = [...resolution.matchedSubjects, ...(resolution.label ? [resolution.label] : [])];
  for (const value of values) {
    const cleaned = normalizePersonName(value);
    if (cleaned.length < 3) continue;
    const escaped = cleaned.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    result = result.replace(new RegExp(escaped, 'giu'), ' ');
    const byName = formatPerson(cleaned);
    const escapedByName = byName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    result = result.replace(new RegExp(escapedByName, 'giu'), ' ');
  }
  return result
    .replace(/\s+/gu, ' ')
    .replace(/^[,\s-]+/u, '')
    .trim();
}

/** Archivpersonen werden niemals als Korrespondent übernommen. */
export interface CorrespondenceResolution {
  readonly correspondent: string | null;
  readonly role: CorrespondenceRole;
  readonly excludedArchivePersons: readonly string[];
  readonly issuer: string | null;
  readonly recipient: string | null;
  readonly affectedPersons: readonly string[];
}

function isArchivePerson(value: string, options: ClassifierOptions): boolean {
  const key = nameKey(normalizePersonName(value));
  if (!key) return false;
  const known = [
    ...options.archiveMembers,
    ...Object.keys(options.aliases),
    ...Object.values(options.aliases),
    familyName(options),
  ];
  return known.some((entry) => {
    const entryKey = nameKey(normalizePersonName(entry));
    return entryKey === key || (entryKey.length >= 4 && key.includes(entryKey));
  });
}

/**
 * Bestimmt den Korrespondenten aus Aussteller, Empfänger und Richtung.
 * Bei ausgehenden eigenen Schreiben ist die Gegenpartei maßgeblich; bei Dokumenten
 * zwischen externen Stellen ist es der Aussteller.
 */
export function resolveCorrespondence(
  facts: DocumentFacts,
  options: ClassifierOptions,
): CorrespondenceResolution {
  const excluded: string[] = [];
  const clean = (value: string | null | undefined): string | null => {
    const candidate = cleanCounterparty(value ?? null, options.aliases);
    if (!candidate) return null;
    if (isArchivePerson(candidate, options)) {
      excluded.push(candidate.slice(0, 160));
      return null;
    }
    return candidate;
  };
  const issuer = clean(facts.issuer);
  const recipient = clean(facts.recipient);
  const legacy = clean(facts.counterparty);
  const affected = [
    ...new Set(facts.affectedPersons?.length ? facts.affectedPersons : facts.subjects),
  ];

  let correspondent: string | null = null;
  let role: CorrespondenceRole = 'none';
  if (facts.direction === 'outgoing') {
    correspondent = recipient;
    role = recipient ? 'recipient' : 'none';
  } else if (facts.direction === 'incoming') {
    correspondent =
      issuer ?? (recipient && !isArchivePerson(recipient, options) ? recipient : null) ?? legacy;
    role = correspondent
      ? correspondent === issuer || correspondent === legacy
        ? 'issuer'
        : 'recipient'
      : 'none';
  } else if (facts.correspondenceRole === 'issuer') {
    correspondent = issuer ?? legacy;
    role = correspondent ? 'issuer' : 'none';
  } else if (facts.correspondenceRole === 'recipient') {
    correspondent = recipient ?? legacy;
    role = correspondent ? 'recipient' : 'none';
  } else {
    correspondent = legacy;
    role = correspondent === recipient ? 'recipient' : correspondent ? 'issuer' : 'none';
  }
  return {
    correspondent,
    role,
    excludedArchivePersons: [...new Set(excluded)],
    issuer,
    recipient,
    affectedPersons: affected,
  };
}

/** Korrespondent ohne vollständige Postanschrift. */
export function cleanCounterparty(
  value: string | null,
  aliases: Readonly<Record<string, string>>,
): string | null {
  if (!value) return null;
  const candidate = value
    .split(/[\r\n]+/u)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (/\b(?:postfach|c\/o|z\.?\s?h\.?\s?d\.?)\b/iu.test(line)) return false;
      if (/\b\d{5}\s+[A-Za-zÄÖÜäöüß]/u.test(line)) return false;
      if (/\b(?:straße|str\.|weg|allee|platz|gasse|damm|ufer)\b.*\d+/iu.test(line)) return false;
      return true;
    })
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 160);
  if (!candidate) return null;
  const key = nameKey(normalizePersonName(candidate));
  for (const [alias, display] of Object.entries(aliases)) {
    if (nameKey(normalizePersonName(alias)) === key) return display.slice(0, 160);
  }
  return candidate;
}

/**
 * Titelregeln: bei gesichertem Datum `<AZ>_YYYYMMDD …`, ohne gesichertes Datum
 * `<AZ> <optionale Personen> <Betreff>`. Es gibt keinen Unterstrich ohne Datum,
 * keinen Platzhalter und kein erfundenes Datum.
 */
export function titleFor(
  code: string,
  date: string,
  person: string | null,
  subject: string,
): string {
  const limit = 128;
  const prefix = date ? `${code}_${date.replaceAll('-', '')}` : code;
  const cleanPerson = person?.trim().replace(/\s+/gu, ' ') ?? '';
  const cleanSubject = subject.trim().replace(/\s+/gu, ' ');
  if (!cleanSubject) return prefix;
  const reserved = Math.min(12, cleanSubject.length);
  let base = cleanPerson ? `${prefix} ${cleanPerson}` : prefix;
  let available = limit - base.length - 1;
  if (available < reserved) {
    base = prefix;
    available = limit - base.length - 1;
  }
  if (available < 1) return '';
  const words = cleanSubject.split(' ');
  let shortened = '';
  for (const word of words) {
    const candidate = shortened ? `${shortened} ${word}` : word;
    if (candidate.length > available) break;
    shortened = candidate;
  }
  if (!shortened && words[0]) shortened = words[0].slice(0, available);
  return `${base} ${shortened}`.replace(/ {2,}/gu, ' ').slice(0, limit);
}

/** Liest die geschützte Personenkonfiguration aus dem JSON-Environment-Wert. */
export function parsePersonIdentities(raw: string | undefined): readonly PersonIdentity[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: PersonIdentity[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const value = entry as Record<string, unknown>;
      if (
        typeof value['id'] !== 'string' ||
        !value['id'] ||
        typeof value['tag'] !== 'string' ||
        !value['tag'] ||
        typeof value['display'] !== 'string' ||
        !value['display'] ||
        !Array.isArray(value['names']) ||
        value['names'].some((name: unknown) => typeof name !== 'string' || !name)
      )
        continue;
      result.push({
        id: value['id'],
        tag: value['tag'],
        display: value['display'],
        names: value['names'] as string[],
        ...(typeof value['aclTag'] === 'string' ? { aclTag: value['aclTag'] } : {}),
      });
    }
    return result;
  } catch {
    return [];
  }
}

export interface IdentityResolution {
  readonly tags: readonly string[];
  readonly identities: readonly PersonIdentity[];
  readonly family: boolean;
  readonly ambiguous: boolean;
  readonly unresolved: readonly string[];
  /** Einmalig geprüfter, bereinigter Anzeigename für Titel, Tags und ACL. */
  readonly label: string | null;
  /** Datensparsame Ablehnungsgründe der OCR-Belegprüfung. */
  readonly rejections: readonly string[];
}

/** Nennt jede betroffene Person genau einmal, unabhängig von Akzent und Reihenfolge. */
function identityLabel(identities: readonly PersonIdentity[]): string | null {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const identity of identities) {
    const key = nameKey(identity.display);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const display = identity.display.replace(/\s+/gu, ' ').trim();
    labels.push(display.includes(',') ? display : formatPerson(normalizePersonName(display)));
  }
  return labels.length ? labels.join(' und ') : null;
}

function identityTokens(value: string): string[] {
  return normalizePersonName(value)
    .split(' ')
    .map((part) => part.toLocaleLowerCase('de').replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);
}

function editDistanceAtMostOne(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1 || left.length < 4) return false;
  let differences = 0;
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      i += 1;
      j += 1;
      continue;
    }
    differences += 1;
    if (differences > 1) return false;
    if (left.length > right.length) i += 1;
    else if (right.length > left.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return differences + (left.length - i) + (right.length - j) <= 1;
}

function matchesIdentity(value: string, identity: PersonIdentity): boolean {
  const tokens = identityTokens(value);
  // Ein bloßer Nachname (etwa "Fischer") genügt nicht.
  if (tokens.length < 2 && identity.names.every((name) => identityTokens(name).length >= 2))
    return false;
  const reversed = [...tokens].reverse();
  return identity.names.some((name) => {
    const alias = identityTokens(name);
    return (
      alias.length === tokens.length &&
      [tokens, reversed].some((ordered) =>
        ordered.every(
          (token, index) =>
            token === alias[index] || editDistanceAtMostOne(token, alias[index] ?? ''),
        ),
      )
    );
  });
}

/**
 * Leitet Personen-Tags ausschließlich aus betroffenen Personen und der geschützten
 * Identitätenkonfiguration ab. Aussteller, Empfänger und bloß erwähnte Personen zählen nicht.
 */
export function resolveIdentityTags(
  facts: DocumentFacts,
  options: ClassifierOptions,
  snapshot: PlanSnapshot,
  ocr: string | null = null,
): IdentityResolution {
  const identities = options.personIdentities ?? [];
  if (!identities.length)
    return {
      tags: [],
      identities: [],
      family: false,
      ambiguous: false,
      unresolved: [],
      label: null,
      rejections: [],
    };
  const affected = [
    ...new Set(facts.affectedPersons?.length ? facts.affectedPersons : facts.subjects),
  ];
  const rejections: string[] = [];
  const matched = new Map<string, PersonIdentity>();
  const unresolved: string[] = [];
  const ambiguousNames: string[] = [];
  for (const person of affected) {
    const found = identities.filter((identity) => matchesIdentity(person, identity));
    if (found.length > 1) {
      ambiguousNames.push(person);
      rejections.push('Personenzuordnung mehrdeutig.');
      continue;
    }
    if (found.length === 0) {
      unresolved.push(person);
      continue;
    }
    const identity = found[0]!;
    if (ocr !== null) {
      const evidence = findIdentityInOcr(ocr, identity);
      if (!evidence) {
        rejections.push('Vollständiger Personenname im OCR-Text nicht belegt.');
        continue;
      }
      if (!roleSupportedByOcr(ocr, evidence.index)) {
        rejections.push('Person nur als Kontakt oder „z. Hd." erwähnt.');
        continue;
      }
    }
    matched.set(identity.id, identity);
  }
  const resolvedIdentities = [...matched.values()];
  const joint = facts.jointContext ?? 'none';
  const jointEvidence =
    ocr === null ||
    joint === 'none' ||
    jointSupportedByOcr(ocr, facts, options, resolvedIdentities);
  if (!jointEvidence) rejections.push('Gemeinsamer Bezug im OCR-Text nicht belegt.');

  if (joint === 'family' && jointEvidence) {
    const familyTag = options.familyPersonTag ?? snapshot.metadata.familyPersonTag;
    const claimedFamily = normalizePersonName(facts.affectedPersons?.[0] ?? '').replace(
      /^familie\s+/iu,
      '',
    );
    return {
      tags: [familyTag],
      identities: [],
      family: true,
      ambiguous: false,
      unresolved: [],
      label: `Familie ${familyName(options) || claimedFamily}`.trim(),
      rejections: [],
    };
  }
  if (joint === 'couple') {
    if (
      jointEvidence &&
      resolvedIdentities.length === 2 &&
      !unresolved.length &&
      !ambiguousNames.length
    )
      return {
        tags: resolvedIdentities.map((identity) => identity.tag),
        identities: resolvedIdentities,
        family: false,
        ambiguous: false,
        unresolved: [],
        label: identityLabel(resolvedIdentities),
        rejections: [],
      };
    return {
      tags: [],
      identities: [],
      family: false,
      ambiguous: true,
      unresolved,
      label: null,
      rejections: [...rejections, 'Gemeinsamer Ehepaarbezug nicht belegt.'],
    };
  }
  if (ambiguousNames.length || resolvedIdentities.length > 1)
    return {
      tags: [],
      identities: [],
      family: false,
      ambiguous: true,
      unresolved,
      label: null,
      rejections,
    };
  if (resolvedIdentities.length === 1 && unresolved.length === 0)
    return {
      tags: [resolvedIdentities[0]!.tag],
      identities: resolvedIdentities,
      family: false,
      ambiguous: false,
      unresolved: [],
      label: identityLabel(resolvedIdentities),
      rejections: [],
    };
  return {
    tags: [],
    identities: [],
    family: false,
    ambiguous: affected.length > 0,
    unresolved,
    label: null,
    rejections,
  };
}

/** Filtert nur zukünftige, handlungsrelevante Termine aus bereits normalisierten Fakten. */
export function actionableEvents(facts: DocumentFacts, today: string): DocumentFacts['events'] {
  return facts.events.filter((event) => validIsoDate(event.date) && event.date >= today);
}

function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}
