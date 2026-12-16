import { createHmac } from 'node:crypto';

const collator = new Intl.Collator('de-DE', {
  sensitivity: 'base',
  numeric: true,
  usage: 'sort',
});

/** Deutschsprachige Wörterbuchsortierung: Umlaute wie Grundbuchstaben, ß wie ss, Zahlen numerisch. */
export function germanCompare(a: string, b: string): number {
  const primary = collator.compare(a, b);
  if (primary !== 0) return primary;
  // Exakte Schreibweise als deterministischer Tie-Breaker.
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortGerman<T>(values: readonly T[], key: (value: T) => string): T[] {
  return [...values].sort((a, b) => germanCompare(key(a), key(b)));
}

/** Normalisierter Begriffsschlüssel für Beobachtungen und Registervergleiche. */
export function normalizeTerm(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/ß/gu, 'ss')
    .toLocaleLowerCase('de')
    .replace(/\s+/gu, ' ')
    .replace(/^[\s.,;:!?"'`()\[\]{}<>/\\|–—-]+/u, '')
    .replace(/[\s.,;:!?"'`()\[\]{}<>/\\|–—-]+$/u, '')
    .trim();
}

/** Normalisierter Dokumenttext, ausschließlich für HMAC und Belegprüfung im Arbeitsspeicher. */
export function normalizeDocumentText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/ß/gu, 'ss')
    .replace(/\s+/gu, ' ')
    .toLocaleLowerCase('de')
    .trim();
}

/**
 * HMAC über den normalisierten Dokumenttext. Der Schlüssel ist persistent und
 * von anderen HMAC-Verwendungen getrennt (Domain-Separation über APP_SECRET).
 */
export function documentHmac(content: string, secret: string): string {
  return createHmac('sha256', secret).update(normalizeDocumentText(content)).digest('hex');
}

/** Dedup-HMAC der stabilen Quelle plus separater Inhalts-HMAC zur Kollisionsprüfung. */
export function documentFingerprints(
  content: string,
  sourceId: string | null,
  secret: string,
): { readonly documentKey: string; readonly contentHmac: string } {
  const contentHmac = documentHmac(content, secret);
  const validSourceId = sourceId && /^[A-Za-z0-9._:-]{1,120}$/u.test(sourceId) ? sourceId : null;
  const documentKey = validSourceId
    ? createHmac('sha256', secret)
        .update(`aktenplan-learning-source:v1:${validSourceId}`)
        .digest('hex')
    : contentHmac;
  return { documentKey, contentHmac };
}

export function learningSecret(configured: string): string {
  if (configured.length < 32) throw new Error('Der Lern-HMAC-Schlüssel ist nicht eingerichtet.');
  return createHmac('sha256', configured).update('aktenplan-learning-hmac-v1').digest('hex');
}

/** False bei zu allgemeinen, zu kurzen oder personen-/geheimnisartigen Begriffen. */
export function isSpecificTerm(normalized: string, personNames: readonly string[] = []): boolean {
  if (!normalized || normalized.length < 3 || normalized.length > 80) return false;
  if (!/[\p{L}]{3}/u.test(normalized)) return false;
  if (normalized.split(' ').length > 6) return false;
  if (GENERIC_TERMS.has(normalized)) return false;
  if (looksLikeIdentifier(normalized)) return false;
  if (looksSensitive(normalized)) return false;
  const names = personNames.map(normalizeTerm).filter((name) => name.length >= 3);
  if (
    names.some(
      (name) =>
        normalized === name ||
        normalized.includes(` ${name} `) ||
        normalized.startsWith(`${name} `) ||
        normalized.endsWith(` ${name}`),
    )
  )
    return false;
  return true;
}

/** Konservative Heuristik gegen typische zweiwortige Personenangaben. */
export function isLikelyPersonalName(label: string): boolean {
  const words = label.trim().split(/\s+/u);
  return words.length === 2 && words.every((word) => /^[A-ZÄÖÜ][a-zäöüß-]{1,39}$/u.test(word));
}

function looksLikeIdentifier(value: string): boolean {
  if (/@/u.test(value) || /https?:\/\//u.test(value) || /www\./u.test(value)) return true;
  if (/\b(?:iban|kontonummer|passwort|geheimnis|secret|password|token)\b/u.test(value)) return true;
  if (/\b\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\b/u.test(value)) return true;
  if (/^\d+$/u.test(value) || /\b\d{5,}\b/u.test(value)) return true;
  if (/\b[\p{L}.-]*(?:straße|strasse|weg|platz|allee|chaussee|ring)\s+\d{1,4}\b/u.test(value))
    return true;
  if (/\b\+?\d[\d ()/-]{6,}\b/u.test(value)) return true;
  return false;
}

function looksSensitive(value: string): boolean {
  return /\b(?:diagnos\p{L}*|krank\p{L}*|befund\p{L}*|tumor\p{L}*|krebs|diabet\p{L}*|parkinson|depress\p{L}*|psych\p{L}*|therap\p{L}*|medikament\p{L}*|patient\p{L}*|arzt\p{L}*|klinik\p{L}*)\b/u.test(
    value,
  );
}

const GENERIC_TERMS = new Set([
  'allgemein',
  'anhang',
  'anlage',
  'antwort',
  'aufsatz',
  'ausdruck',
  'beleg',
  'bericht',
  'bestaetigung',
  'brief',
  'dokument',
  'e_mail',
  'email',
  'ergaenzung',
  'erinnerung',
  'information',
  'info',
  'kopie',
  'mail',
  'mitteilung',
  'nachricht',
  'nachtrag',
  'note',
  'notiz',
  'ordner',
  'paperless',
  'rechnung',
  'schreiben',
  'schriftstueck',
  'sonstiges',
  'software',
  'standard',
  'text',
  'uebersicht',
  'vermerk',
  'weitere',
  'allgemeine information',
  'account',
  'attachment',
  'document',
  'letter',
  'message',
  'note to self',
  'report',
]);

/** Belegt ein Begriff im Dokumenttext? Nur als Boolean, niemals wird Text gespeichert. */
export function termOccursInDocument(term: string, normalizedDocument: string): boolean {
  if (!term || !normalizedDocument.includes(term)) return false;
  if (term.length >= 6) return true;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(
    normalizedDocument,
  );
}
