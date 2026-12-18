import { cleanSubject, normalizePersonName, type PersonResolution } from './persons.js';
import type { TitleDiagnostics } from './types.js';

const dangling =
  /\b(?:wegen|für|mit|von|vom|zu|zum|zur|auf|im|in|am|an|bei|aus|über|nach|als|und|oder|der|die|das|den|dem|des|ein|eine|einer|eines|des|dass|sowie)\s*$/iu;
const leading =
  /^\s*(?:wegen|für|mit|von|vom|zu|zum|zur|auf|im|in|am|an|bei|aus|über|nach|als|und|oder|der|die|das|den|dem|des|ein|eine|einer|eines)\b/iu;
const sentenceLike = /\b(?:hat|ist|wurde|wird|sind|war|haben|werden|hatte)\b/iu;

const collapsed = (value: string): string => value.replace(/\s+/gu, ' ').trim();

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** Entfernt einen vollständigen Namen in normaler und umgekehrter Reihenfolge. */
function removeName(text: string, value: string): string {
  const tokens = value.split(/\s+/u).filter((token) => token.length > 1);
  if (tokens.length < 2) return text;
  let cleaned = text;
  for (const ordered of [tokens, [...tokens].reverse()]) {
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}])${ordered.map(escapeRegExp).join('\\s*[,;.]?\\s+')}(?![\\p{L}\\p{N}])`,
      'giu',
    );
    cleaned = cleaned.replace(pattern, ' ');
  }
  return collapsed(cleaned);
}

/** Erkennt verwaiste Präpositionen, Fragmente und doppelte Namen. */
export function validSubject(subject: string, names: readonly string[]): boolean {
  const text = collapsed(subject);
  if (!text || dangling.test(text) || leading.test(text)) return false;
  const words = text.split(' ').filter(Boolean);
  if (words.length < 2 && text.length < 8) return false;
  if (sentenceLike.test(text)) return false;
  for (const name of names) {
    const key = collapsed(name);
    if (key.length < 3) continue;
    const pattern = new RegExp(escapeRegExp(key), 'giu');
    if ((text.match(pattern) ?? []).length > 1) return false;
  }
  return true;
}

export interface SubjectCleanup {
  readonly subject: string;
  readonly diagnostics: TitleDiagnostics;
}

/**
 * Bereinigt einen modellgelieferten Betreff kontrolliert: Namen werden nur an den
 * Rändern entfernt; bei Vollsätzen, verwaisten Präpositionen oder Fragmenten wird
 * deterministisch auf Dokumenttyp und Bezugszeitraum zurückgefallen.
 */
export function buildSubject(
  rawSubject: string,
  documentType: string,
  referencePeriod: string | null | undefined,
  resolution: PersonResolution,
  configuredNames: readonly string[] = [],
  addendum: string | null = null,
): SubjectCleanup {
  const original = collapsed(rawSubject);
  const validatedNames = [
    ...resolution.matchedSubjects,
    ...(resolution.label ? [resolution.label] : []),
  ]
    .map((name) => collapsed(normalizePersonName(name)))
    .filter((name) => name.length >= 3);
  const removed: string[] = [];
  let cleaned = cleanSubject(original, resolution);
  const stripped = validatedNames.filter((name) =>
    original.toLowerCase().includes(name.toLowerCase()),
  );
  removed.push(...stripped);

  // Namen aus der geschützten Konfiguration dürfen den Betreff nicht umgehen:
  // nur die validierte Personenauflösung darf einen Namen liefern.
  const validatedKeys = new Set(validatedNames.map((name) => name.split(' ').sort().join(' ')));
  for (const configured of configuredNames) {
    const name = collapsed(normalizePersonName(configured));
    if (name.length < 3 || validatedKeys.has(name.split(' ').sort().join(' '))) continue;
    const before = cleaned;
    cleaned = removeName(cleaned, name);
    if (cleaned !== before) removed.push(name);
  }

  // Nach dem Entfernen doppelter Namen bleiben keine verwaisten Präpositionen.
  cleaned = cleaned
    .replace(/^[\s,;:-]+/u, '')
    .replace(
      /\s+(?:für|von|vom|zu|zum|zur|mit|an|auf|über|wegen|durch|als|und|oder|der|die|das)\s*$/iu,
      '',
    )
    .replace(/^(?:für|von|vom|zu|zum|zur|mit|an|auf|über|wegen|durch|als|und|oder)\s+/iu, '');
  cleaned = collapsed(cleaned);
  if (addendum && addendum.trim() && cleaned) {
    // Auch der Betreffzusatz darf keine nicht validierten Personennamen enthalten.
    let safeAddendum = collapsed(addendum).slice(0, 60);
    for (const name of [
      ...validatedNames,
      ...configuredNames.map((value) => collapsed(normalizePersonName(value))),
    ]) {
      const before = safeAddendum;
      safeAddendum = removeName(safeAddendum, name);
      if (safeAddendum !== before && !removed.includes(name)) removed.push(name);
    }
    safeAddendum = safeAddendum
      .replace(/^(?:für|von|vom|zu|zum|zur|mit|an|auf|über|wegen|durch|als)\s+/iu, '')
      .replace(/\s+(?:für|von|vom|zu|zum|zur|mit|an|auf|über|wegen|durch|als)\s*$/iu, '')
      .trim();
    if (safeAddendum) cleaned = collapsed(`${cleaned} – Kaufgegenstand ${safeAddendum}`);
  }

  let fallbackUsed = false;
  let rule = 'Betreff übernommen';
  if (!cleaned || !validSubject(cleaned, validatedNames)) {
    fallbackUsed = true;
    rule = cleaned
      ? 'Ungültiger Betreff: Ersatz durch Dokumenttyp und Bezugszeitraum'
      : 'Fehlender Betreff: Ersatz durch Dokumenttyp und Bezugszeitraum';
    const period = collapsed(referencePeriod ?? '');
    cleaned = collapsed([documentType, period].filter(Boolean).join(' '));
  }

  return {
    subject: cleaned,
    diagnostics: {
      originalSubject: original,
      cleanedSubject: cleaned,
      fallbackUsed,
      rule,
      removedPersonNames: removed,
    },
  };
}
