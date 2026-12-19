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

export interface OcrQualityAssessment {
  readonly quality: 'readable' | 'unreadable' | 'empty';
  readonly characters: number;
  readonly letters: number;
  readonly digits: number;
  readonly meaningfulWords: number;
  readonly reason: string;
}

const ocrNoiseWords = new Set([
  'unleserlich',
  'unleserlich?',
  'unreadable',
  'scan',
  'scanned',
  'seite',
  'page',
  'kopie',
  'copy',
  'dokument',
  'document',
  'datei',
  'file',
  'bild',
  'image',
  'foto',
  'photo',
  'xxx',
  'xxxx',
]);

/**
 * Bewertet OCR-Text ausschließlich anhand nachvollziehbarer Textmerkmale. Kurze,
 * aber lesbare Texte und zahlreiche Belege mit Nummern/Daten werden nicht wegen
 * einer zu strengen Zeichenanteilsheuristik verworfen; reine Platzhalter- oder
 * Rauschreste bleiben unleserlich. Es werden keine Inhalte gespeichert.
 */
export function assessOcrQuality(ocr: string): OcrQualityAssessment {
  const trimmed = ocr.trim();
  if (!trimmed) {
    return {
      quality: 'empty',
      characters: 0,
      letters: 0,
      digits: 0,
      meaningfulWords: 0,
      reason: 'Kein OCR-Text vorhanden.',
    };
  }
  const normalized = normalizeOcr(ocr);
  const letters = normalized.replace(/[^\p{L}]/gu, '').length;
  const digits = normalized.replace(/[^\p{N}]/gu, '').length;
  const tokens = normalized
    .split(/[^\p{L}\p{N}]+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const meaningfulWords = tokens.filter(
    (token) =>
      /^\p{L}{3,}$/u.test(token) && !ocrNoiseWords.has(token) && !/^(?:x+|y+|z+)$/u.test(token),
  ).length;
  const alphanumeric = letters + digits;
  const letterRatio = alphanumeric > 0 ? letters / alphanumeric : 0;
  const placeholderOnly =
    /(?:^|[^\p{L}\p{N}])(?:x{2,}|\?{2,}|#{2,}|%{2,})(?=$|[^\p{L}\p{N}])/iu.test(normalized) &&
    meaningfulWords === 0;
  const tooLittle = letters < 3 || meaningfulWords === 0;
  const noiseDominated = alphanumeric >= 12 && letterRatio < 0.2;
  if (tooLittle || placeholderOnly || noiseDominated) {
    return {
      quality: 'unreadable',
      characters: ocr.length,
      letters,
      digits,
      meaningfulWords,
      reason: placeholderOnly
        ? 'OCR-Text enthält überwiegend Platzhalter oder Rauschen.'
        : tooLittle
          ? 'OCR-Text enthält keine auswertbaren Wörter.'
          : 'OCR-Text besteht überwiegend aus Zahlen oder Rauschen.',
    };
  }
  return {
    quality: 'readable',
    characters: ocr.length,
    letters,
    digits,
    meaningfulWords,
    reason: 'OCR-Text enthält auswertbare Wörter.',
  };
}

/** Erkennt unleserliche Texte; ein lesbarer Kurzbeleg gilt ausdrücklich als lesbar. */
export function ocrIllegible(ocr: string): boolean {
  const assessment = assessOcrQuality(ocr);
  return assessment.quality !== 'readable';
}

/**
 * Prüft, ob die vom Modell behauptete Dokumentfunktion wenigstens mit einem
 * substantiellen Begriff im OCR-Text belegt ist. Bei unleserlichem Text ohne
 * solchen Beleg darf keine Funktion erfunden werden.
 */
export function documentFunctionEvidenced(ocr: string, facts: DocumentFacts): boolean {
  const normalized = normalizeOcr(ocr);
  if (!normalized) return false;
  const values = [
    facts.documentType,
    facts.preciseDocumentType ?? '',
    ...(facts.documentTypeSynonyms ?? []),
    facts.mainConcern,
  ];
  const illegible = ocrIllegible(ocr);
  for (const value of values) {
    const tokens = ocrTokens(value).filter((token) => token.length >= 4);
    if (tokens.length >= 2 && tokens.every((token) => normalized.includes(token))) {
      // Bei praktisch unleserlichem Text genügen verstreute Einzelwörter nicht;
      // die Funktion muss als zusammenhängende Formulierung erkennbar sein.
      if (!illegible || normalized.includes(tokens.join(' '))) return true;
      continue;
    }
    // Lesbare Kurztexte wie „Ticket“ oder „AGB“ sind ebenfalls belegt, wenn
    // mindestens ein aussagekräftiger Begriff als Wort vorkommt.
    if (
      !illegible &&
      tokens.some(
        (token) =>
          (token.length >= 4 && normalized.includes(token)) ||
          new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(token)}(?![\\p{L}\\p{N}])`, 'u').test(
            normalized,
          ),
      )
    )
      return true;
  }
  return false;
}

const englishMonths: Readonly<Record<string, number>> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

/** Normalisierte Fundstellenvarianten eines vollständigen Datumswerts. */
function dateNeedles(isoDate: string): string[] {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(isoDate)) return [];
  const [year, month, day] = isoDate.split('-') as [string, string, string];
  const monthNumber = Number(month);
  const englishName = Object.entries(englishMonths).find(([, value]) => value === monthNumber)?.[0];
  const variants = [
    isoDate,
    `${day}.${month}.${year}`,
    `${Number(day)}.${Number(month)}.${year}`,
    `${day} ${month} ${year}`,
    ...(englishName
      ? [`${Number(day)} ${englishName} ${year}`, `${englishName} ${Number(day)} ${year}`]
      : []),
  ];
  return [...new Set(variants.map((variant) => normalizeOcr(variant)).filter(Boolean))].sort(
    (left, right) => right.length - left.length,
  );
}

/** Das Datum muss als vollständiges Datum im OCR belegt sein. */
export function dateOccursInOcr(ocr: string, isoDate: string): boolean {
  const normalized = normalizeOcr(ocr);
  return dateNeedles(isoDate).some((needle) => normalized.includes(needle));
}

export interface DateOccurrence {
  readonly index: number;
  /** Unmittelbar vorangestellte Rolle spricht für ein Ausstellungsdatum. */
  readonly issueRole: boolean;
  /** Unmittelbar vorangestellte Rolle schließt ein Ausstellungsdatum aus. */
  readonly excludedRole: boolean;
}

const issueRolePattern =
  /\b(?:ausgestellt|ausstellungsdatum|dokumentdatum|datum vom|rechnungsdatum|rechnung vom|bescheiddatum|bescheid vom|briefdatum|schreiben vom|date of issue|issue date|issued on|issued)\b/iu;
const excludedRolePattern =
  /\b(?:geboren|geburtsdatum|geboren am|formularstand|stand vom|druckdatum|gedruckt am|importdatum|importiert am|stammdatum|stammdaten|gescannt|scandatum|scannt am|frist|gültig bis|gueltig bis|gültig ab|gueltig ab|gilt ab|gilt-ab|valid through|valid until|lieferdatum|geliefert am|elstam|übermittelt am|einführung|einführungstermin|eintritt|eintrittsdatum|leistungsende|vertragsbeginn|vertragsende|versicherungsbeginn|kaufdatum|gekauft am|kassendatum|bon vom|gultig ab|gultig bis)\b/iu;

/** Alle OCR-Fundstellen eines Datumswerts samt kategorialer Rolle. */
export function dateOccurrencesInOcr(ocr: string, isoDate: string): readonly DateOccurrence[] {
  const normalized = normalizeOcr(ocr);
  const occurrences: DateOccurrence[] = [];
  for (const needle of dateNeedles(isoDate)) {
    let from = 0;
    for (;;) {
      const index = normalized.indexOf(needle, from);
      if (index < 0) break;
      const prefix = normalized.slice(Math.max(0, index - 30), index);
      occurrences.push({
        index,
        issueRole: issueRolePattern.test(prefix),
        excludedRole: excludedRolePattern.test(prefix),
      });
      from = index + needle.length;
    }
  }
  return occurrences.sort((left, right) => left.index - right.index);
}

/**
 * Bewertet die Rollen aller Fundstellen. Ein belegtes Ausstellungsdatum hat Vorrang;
 * unterschiedliche Rollen anderer Daten begründen allein noch keinen Konflikt.
 */
export function dateRoleInOcr(
  ocr: string,
  isoDate: string,
): 'belegt' | 'ausgeschlossen' | 'unbelegt' {
  const occurrences = dateOccurrencesInOcr(ocr, isoDate);
  if (!occurrences.length) return 'unbelegt';
  if (occurrences.some((entry) => entry.issueRole)) return 'belegt';
  return occurrences.some((entry) => !entry.excludedRole) ? 'belegt' : 'ausgeschlossen';
}

/** Ein Datum mit ausdrücklicher Ausstellungsrolle genießt Vorrang vor Neutralfunden. */
export function hasIssueDateRoleInOcr(ocr: string, isoDate: string): boolean {
  return dateOccurrencesInOcr(ocr, isoDate).some((entry) => entry.issueRole);
}

/** Rollen, die kein Ausstellungsdatum sind, selbst wenn das Datum im Text steht. */
/** Erkennt redigierte Firmennamen, generische Rollen und synthetische Platzhalter. */
export function redactedFirmPlaceholder(value: string | null | undefined): boolean {
  if (!value) return false;
  // Maskierte Adressbestandteile entfernen, bevor auf Platzhalter geprüft wird.
  // Ein daneben stehender vollständiger Name bleibt ein zulässiger Aussteller.
  const normalized = normalizeOcr(value.replace(/\[[^\]]{1,60}\]/gu, ' '));
  if (normalized.length < 4) return true;
  return (
    /^(?:arbeitgeber|auftraggeber|firma|unternehmen|kunde|empfänger|adressat|behörde|amt|person|name|firmenname|organisation)$/iu.test(
      normalized,
    ) ||
    /\b(?:xxx+|redigiert|gelöscht|geschwärzt|beispielfirma|musterfirma|placeholder)\b/iu.test(
      normalized,
    ) ||
    /\b[\p{L}]+(?:-[\p{L}]+)+\.(?:de|com|net|org|io)\b/iu.test(normalized)
  );
}

/**
 * Ein Korrespondent darf nicht allein aus einer Orts- oder Schadensstellenrolle
 * abgeleitet werden. Findet sich der Name nur in solchen Rollen, ist er nicht
 * als Gegenpartei belegt. Wird er gar nicht genannt, bleibt die bestehende
 * Entscheidung unangetastet.
 */
export function correspondentOnlyInLocationRole(ocr: string, value: string | null): boolean {
  if (!value) return false;
  const tokens = ocrTokens(value).filter((token) => token.length > 1 && !/^\d+$/u.test(token));
  if (tokens.length === 0 || tokens.join('').length < 4) return false;
  const normalized = normalizeOcr(ocr);
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])${tokens.map(escapeRegExp).join('\\s+')}(?![\\p{L}\\p{N}])`,
    'giu',
  );
  let found = 0;
  let located = 0;
  for (const match of normalized.matchAll(pattern)) {
    found += 1;
    const prefix = normalized.slice(Math.max(0, (match.index ?? 0) - 40), match.index);
    if (
      /\b(?:schadensort|schadenort|unfallort|ort des schadens|lieferort|zustellort|standort|lagerort|einsatzort)\b/iu.test(
        prefix,
      )
    )
      located += 1;
  }
  return found > 0 && located === found;
}

export function excludedDateRole(ocr: string, isoDate: string): boolean {
  return dateRoleInOcr(ocr, isoDate) === 'ausgeschlossen';
}
