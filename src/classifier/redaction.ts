/**
 * Zentrale, deterministische Bereinigung aller Suchbegriffquellen und Diagnosetexte.
 * Fachlich relevante Objektbegriffe bleiben erhalten; ausschließlich Identifikatoren,
 * Anschriften und Kontaktdaten werden maskiert.
 */

export const REDACTED = '[redigiert]';

interface SensitivePattern {
  readonly pattern: RegExp;
  /** Optional: trifft nur zu, wenn die kompakte Form eine plausible Länge hat. */
  readonly compactLength?: readonly [number, number];
}

const sensitivePatterns: readonly SensitivePattern[] = [
  {
    // IBAN mit und ohne Leerzeichen; OCR liefert gelegentlich 0/O und 1/I.
    pattern: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/gu,
    compactLength: [15, 34],
  },
  { pattern: /\b[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b/gu },
  {
    pattern:
      /\b(?:steuer[- ]?id|steueridentifikationsnummer|steuernummer|steuer[- ]?nr\.?|tin)\s*[:=]?\s*[\d\s/]{7,20}\b/giu,
  },
  { pattern: /\b\d{2}(?:[ ]?\d){9}\b/gu },
  { pattern: /\b\d{2,3}\s*[/ ]\s*\d{3}\s*[/ ]\s*\d{4,5}\b/gu },
  {
    pattern:
      /\b(?:kreditkarte|zahlungskarte|karten(?:nummer)?|cc|pan)\s*[:=]?\s*[\d -]{12,24}\b/giu,
  },
  { pattern: /\b(?:\d[ -]?){12,18}\d\b/gu },
  {
    pattern:
      /\b(?:sozialversicherungsnummer|sv[- ]?nummer|versicherungsnummer|krankenkassennummer|mitgliedsnummer)\s*[:=]?\s*[A-Z0-9 ]{6,20}\b/giu,
  },
  {
    pattern:
      /\b(?:personalausweis|passnummer|ausweisnummer|identifikationsnummer)\s*[:=]?\s*[A-Z0-9 ]{6,20}\b/giu,
  },
  {
    pattern: /\b[\p{L}.-]+\s+\d+[a-z]?\s*,?\s*\d{5}\s+[\p{L}ÄÖÜ][\p{L}äöüÄÖÜß-]+\b/gu,
  },
  { pattern: /\b\d{5}\s+[\p{L}ÄÖÜ][\p{L}äöüÄÖÜß-]+\b/gu },
  { pattern: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/gu },
  { pattern: /\b(?:\+49\s?\(?\d{2,5}\)?[\s/-]?|0\s?\d{3,5}[\s/-])\d{3,10}\b/gu },
  {
    pattern: /\b(?:geburtsdatum|geb\.?|geboren am)\s*[:=]?\s*\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\b/giu,
  },
];

/** Maskiert sensible Angaben; nicht sensible Fachbegriffe bleiben unverändert. */
export function maskIdentifiers(value: string): { readonly text: string; readonly count: number } {
  let text = value;
  let count = 0;
  for (const { pattern, compactLength } of sensitivePatterns) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, (match) => {
      const compact = match.replace(/\s+/gu, '');
      if (compactLength && (compact.length < compactLength[0] || compact.length > compactLength[1]))
        return match;
      count += 1;
      return REDACTED;
    });
  }
  return { text, count };
}

const placeholder = new RegExp(
  String.raw`^[\s,;:.\-–—()[\]{}"'’]*(\[?redigiert\]?|\[?identifikator entfernt\]?|entfernt|redigiert)[\s,;:.\-–—()[\]{}"'’]*$`,
  'iu',
);

export interface ScrubbedTerms {
  readonly terms: readonly string[];
  /** Anzahl Begriffe, in denen etwas maskiert wurde. */
  readonly masked: number;
  /** Anzahl Begriffe, die nach der Maskierung vollständig entfielen. */
  readonly removed: number;
}

/**
 * Bereinigt sämtliche Suchanfragen zentral, bevor sie in die Aktenplansuche gelangen.
 * Nur Maskierungsfragmente und unbrauchbare Reste werden vollständig verworfen.
 */
export function scrubSearchTerms(values: readonly string[]): ScrubbedTerms {
  const terms: string[] = [];
  let masked = 0;
  let removed = 0;
  for (const value of values) {
    const result = maskIdentifiers(value.replace(/\s+/gu, ' ').trim());
    const residue = result.text
      .split(REDACTED)
      .join('')
      .replace(/[\s,;:.ß\-–—()[\]"'’]/gu, '')
      .trim();
    if (
      !result.text.trim() ||
      placeholder.test(result.text) ||
      (result.text.includes(REDACTED) && residue.length <= 6)
    ) {
      removed += 1;
      continue;
    }
    if (result.count > 0) masked += 1;
    if (!terms.includes(result.text)) terms.push(result.text);
  }
  return { terms, masked, removed };
}

/** Gesamtzahl entfernter sensibler Suchbegriffe (maskiert oder verworfen). */
export function sensitiveTermCount(result: ScrubbedTerms): number {
  return result.masked + result.removed;
}
