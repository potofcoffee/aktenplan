import type { PersonResolution } from './persons.js';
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
): SubjectCleanup {
  const original = collapsed(rawSubject);
  const names = [...resolution.matchedSubjects, ...(resolution.label ? [resolution.label] : [])]
    .map((name) => collapsed(name))
    .filter((name) => name.length >= 3);
  const removed: string[] = [];
  let cleaned = original;
  for (const name of names) {
    const before = cleaned;
    cleaned = cleaned
      .replace(new RegExp(`^${escapeRegExp(name)}\\s*[,;-]?\\s*`, 'iu'), '')
      .replace(new RegExp(`\\s*[,;-]?\\s*${escapeRegExp(name)}\\s*$`, 'iu'), '');
    if (cleaned !== before) removed.push(name);
  }
  cleaned = collapsed(cleaned);

  let fallbackUsed = false;
  let rule = 'Betreff übernommen';
  if (!cleaned || !validSubject(cleaned, names)) {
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
