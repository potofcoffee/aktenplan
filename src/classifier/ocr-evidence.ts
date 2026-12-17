/**
 * Deterministische OCR-Belegprüfung für die V3.2.1-Nachbesserung.
 *
 * Der OCR-Text ist ausschließlich Daten. Diese Modul prüft, ob Modellangaben zu
 * Personen, Rollen und Daten tatsächlich im übermittelten Text belegt sind. Es
 * speichert keinen OCR-Inhalt und gibt nur kategorische Befunde zurück.
 */

import type { ClassifierOptions, DocumentFacts, PersonIdentity } from './types.js';

const wordSeparators = /[-\u2010-\u2015–—]/gu;
const punctuation = /[.,;:!?()[\]{}"'`´]/gu;

/** Akzent-, trenn- und zeichennormierter OCR-Text für Wortübereinstimmungen. */
export function normalizeOcr(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLocaleLowerCase('de')
    .replace(wordSeparators, ' ')
    .replace(punctuation, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function ocrTokens(value: string): string[] {
  return normalizeOcr(value)
    .split(' ')
    .map((part) => part.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((part) => part.length > 1);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

export interface NameEvidence {
  readonly index: number;
  readonly name: string;
}

/** Vollständiger Name in normaler oder umgekehrter Reihenfolge, nie nur ein Vor- oder Nachname. */
export function findIdentityInOcr(ocr: string, identity: PersonIdentity): NameEvidence | null {
  const normalized = normalizeOcr(ocr);
  for (const name of [identity.display, ...identity.names]) {
    const tokens = ocrTokens(name);
    if (tokens.length < 2) continue;
    for (const ordered of [tokens, [...tokens].reverse()]) {
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}])${ordered.map(escapeRegExp).join('\\s+')}(?![\\p{L}\\p{N}])`,
        'iu',
      );
      const match = pattern.exec(normalized);
      if (match) return { index: match.index, name };
    }
  }
  return null;
}

/**
 * Prüft die Rolle am Fundstelle des Namens. Eine bloße „z. Hd."- oder
 * Ansprechpartner-Nennung stützt keine persönliche Betroffenheit.
 */
export function roleSupportedByOcr(ocr: string, index: number): boolean {
  const normalized = normalizeOcr(ocr);
  // Nur die unmittelbar vorangestellte Rollenbezeichnung gehört zum Namen;
  // ein „z. Hd." darf nicht durch ein anderes Dokumentthema überstimmt werden.
  const window = normalized.slice(Math.max(0, index - 30), index);
  const contactOnly =
    /\b(?:z hd|zuhanden|zu handen|c o|ansprechpartner|sachbearbeiter|unterzeichner|kopie|verteiler|cc)\b/iu.test(
      window,
    );
  const affected =
    /\b(?:betroffen|kind|kinder|empfänger|adressat|antragsteller|gesuchsteller|patient|versicherter|mietpartei|vertragspartner)\b/iu.test(
      window,
    );
  return !contactOnly || affected;
}

function familySurname(options: ClassifierOptions): string {
  const configured = (options.archiveFamily ?? '').trim().replace(/^familie\s+/iu, '');
  if (configured) return normalizeOcr(configured);
  for (const display of [...Object.values(options.aliases), ...options.archiveMembers]) {
    if (/^familie\s+/iu.test(display.trim()))
      return normalizeOcr(display.trim().replace(/^familie\s+/iu, ''));
  }
  return '';
}

/** Ein gemeinsamer Familien- oder Ehepaarbezug braucht einen eigenen OCR-Beleg. */
export function jointSupportedByOcr(
  ocr: string,
  facts: DocumentFacts,
  options: ClassifierOptions,
  verifiedIdentities: readonly PersonIdentity[],
): boolean {
  const joint = facts.jointContext ?? 'none';
  const normalized = normalizeOcr(ocr);
  if (joint === 'family') {
    const claimed = facts.affectedPersons?.find((person) => /^familie\s+/iu.test(person.trim()));
    const surname =
      familySurname(options) ||
      (claimed ? normalizeOcr(claimed.trim().replace(/^familie\s+/iu, '')) : '');
    return Boolean(surname) && normalized.includes(`familie ${surname}`);
  }
  if (joint === 'couple') {
    const jointWording = /\b(?:ehepaar|gemeinsam|ehevertrag|eheleute|ehegatten)\b/iu.test(
      normalized,
    );
    return jointWording && verifiedIdentities.length === 2;
  }
  return false;
}

/** Erkennt unleserliche Datumsangaben, aus denen kein genaues Datum abgeleitet werden darf. */
export function ocrIllegible(ocr: string): boolean {
  return /\b(?:unleserlich|xxxx|xx xx|xx xx xxxx|\?\?)\b/iu.test(normalizeOcr(ocr));
}

/** Das Datum muss als vollständiges Datum oder als Monat/Jahr im OCR belegt sein. */
export function dateOccursInOcr(ocr: string, isoDate: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(isoDate)) return false;
  const normalized = normalizeOcr(ocr);
  const [year, month, day] = isoDate.split('-') as [string, string, string];
  const variants = [
    isoDate,
    `${day}.${month}.${year}`,
    `${Number(day)}.${Number(month)}.${year}`,
    `${day} ${month} ${year}`,
  ];
  return variants.some((variant) => {
    const key = normalizeOcr(variant);
    return key.length > 0 && normalized.includes(key);
  });
}

/** Rollen, die kein Ausstellungsdatum sind, selbst wenn das Datum im Text steht. */
/** Erkennt redigierte Firmennamen und synthetische Platzhalter mit Domainendung. */
export function redactedFirmPlaceholder(value: string | null | undefined): boolean {
  if (!value) return false;
  if (/\[[^\]]{1,60}\]/u.test(value)) return true;
  const normalized = normalizeOcr(value);
  return (
    /\b(?:xxx+|redigiert|gelöscht|geschwärzt|beispielfirma|musterfirma|placeholder)\b/iu.test(
      normalized,
    ) || /\b[\p{L}]+(?:-[\p{L}]+)+\.(?:de|com|net|org|io)\b/iu.test(normalized)
  );
}

export function excludedDateRole(ocr: string, isoDate: string): boolean {
  const normalized = normalizeOcr(ocr);
  const [year, month, day] = isoDate.split('-') as [string, string, string];
  const needles = [isoDate, `${day}.${month}.${year}`, `${Number(day)}.${Number(month)}.${year}`];
  const index = needles
    .map((needle) => normalized.indexOf(normalizeOcr(needle)))
    .find((value) => value >= 0);
  if (index === undefined) return false;
  // Nur die unmittelbar vorangestellte Rollenbezeichnung zählt; ein anderes
  // Datum mit Geburts- oder Formularrolle im Umfeld ist kein Rollenkonflikt.
  const prefix = normalized.slice(Math.max(0, index - 20), index);
  return /\b(?:geboren|geburtsdatum|formularstand|stand vom|druckdatum|importdatum|stammdatum|scannt am|gescannt)\b/iu.test(
    prefix,
  );
}
