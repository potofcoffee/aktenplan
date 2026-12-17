import type { PlanSnapshot } from '../data/types.js';
import type { PersonIdentity } from './types.js';

const normalize = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLocaleLowerCase('de')
    .replace(/[\s\-–—]+/gu, ' ')
    .trim();

export interface DocumentTypeResolution {
  /** Kanonischer, in Paperless vorhandener Typ aus dem Metadatenverzeichnis. */
  readonly canonical: string;
  /** Intern erkannter, differenzierter Typ für die Aktenplansuche. */
  readonly precise: string;
  readonly matchedSynonym: string | null;
  readonly ambiguous: boolean;
  readonly unknown: boolean;
}

/** Bildet einen erkannten Typ kontextabhängig auf genau einen kanonischen Typ ab. */
export function resolveDocumentType(
  raw: string,
  synonyms: readonly string[],
  snapshot: PlanSnapshot,
  precise: string | null | undefined = null,
): DocumentTypeResolution {
  const metadata = snapshot.metadata;
  const canonicalByKey = new Map<string, string>();
  for (const entry of metadata.documentTypes) canonicalByKey.set(normalize(entry.name), entry.name);

  // Ein allgemeines Rundschreiben ist keine individuelle Gehaltsabrechnung.
  if (precise && /rundschreiben|roundsheet/iu.test(precise)) {
    const circular = canonicalByKey.get(normalize('Schreiben'));
    if (circular)
      return {
        canonical: circular,
        precise,
        matchedSynonym: 'Gehaltsrundschreiben',
        ambiguous: false,
        unknown: false,
      };
  }

  const candidates = [raw, ...(precise ? [precise] : []), ...synonyms].filter((value) =>
    value.trim(),
  );
  for (const candidate of candidates) {
    const key = normalize(candidate);
    const canonical = canonicalByKey.get(key);
    if (canonical)
      return { canonical, precise: raw, matchedSynonym: null, ambiguous: false, unknown: false };
  }
  for (const candidate of candidates) {
    const key = normalize(candidate);
    const targets = metadata.ambiguousSynonyms.get(key);
    if (targets && targets.length > 1)
      return {
        canonical: metadata.fallbackType,
        precise: raw,
        matchedSynonym: candidate,
        ambiguous: true,
        unknown: false,
      };
    const entry = metadata.documentTypes.find((item) =>
      item.synonyms.some((synonym) => normalize(synonym) === key),
    );
    if (entry)
      return {
        canonical: entry.name,
        precise: raw,
        matchedSynonym: candidate,
        ambiguous: false,
        unknown: false,
      };
  }
  return {
    canonical: metadata.fallbackType,
    precise: raw,
    matchedSynonym: null,
    ambiguous: false,
    unknown: true,
  };
}

/** Erlaubt ausschließlich kanonische Namen und konfigurierte Personen-/ACL-Tags. */
export function allowedOutputTags(snapshot: PlanSnapshot): ReadonlySet<string> {
  const tags = new Set<string>();
  for (const entry of snapshot.metadata.tags) tags.add(entry.name);
  for (const entry of snapshot.metadata.aclAllowed) tags.add(entry);
  tags.add(snapshot.metadata.familyPersonTag);
  return tags;
}

export function aclTagFor(identity: PersonIdentity, snapshot: PlanSnapshot): string {
  const candidate = identity.aclTag ?? `ACL-${identity.id}`;
  return snapshot.metadata.aclAllowed.includes(candidate) ? candidate : 'ACL-Prüfen';
}
