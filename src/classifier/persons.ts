import type { ClassifierOptions, CorrespondenceRole, DocumentFacts } from './types.js';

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

export function titleFor(
  code: string,
  date: string,
  person: string | null,
  subject: string,
): string {
  const base = `${code}_${date.replaceAll('-', '')}${person ? ` ${person}` : ''}`;
  const limit = 128 - base.length - (subject.trim() ? 1 : 0);
  if (limit < 1) return '';
  const shortened = subject.trim().replace(/\s+/gu, ' ').slice(0, limit).trimEnd();
  return `${base}${shortened ? ` ${shortened}` : ''}`.replace(/ {2,}/gu, ' ').slice(0, 128);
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
