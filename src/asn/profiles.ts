/**
 * Etikettenprofile für den serverseitigen ASN-PDF-Druck.
 * Geometrie des Avery L4731REV-25 nach Herstellerangaben:
 * 25,4 x 10 mm, 7 Spalten x 27 Zeilen = 189 Etiketten auf A4,
 * 2,5 mm Horizontalabstand, 0 mm Vertikalabstand, 8,5 mm linker
 * und 13,5 mm oberer Rand. Die Ecken sind abgerundet (ca. 1 mm).
 *
 * Quellen (geprüft 2026-12-17):
 * - https://www.avery.co.uk/product/removable-mini-multipurpose-labels-temporary-labelling-254-x-10mm-white-4725-labels
 * - https://www.avery.ae/product/multipurpose-removable-labels-l4731rev-25
 * - https://media.distrelec.com/Web/Downloads/_b/ro/L4731REV-25_eng_bro.pdf
 * - Verbreitete Avery-Vorlagendefinition 4731: (7, 27, (25.4, 10.0), (2.5, 0.0), (8.5, 13.5))
 */
export interface LabelProfile {
  readonly id: string;
  readonly bezeichnung: string;
  readonly seiteBreiteMm: number;
  readonly seiteHoeheMm: number;
  readonly etikettBreiteMm: number;
  readonly etikettHoeheMm: number;
  readonly spalten: number;
  readonly zeilen: number;
  readonly abstandXMm: number;
  readonly abstandYMm: number;
  readonly randLinksMm: number;
  readonly randObenMm: number;
  readonly eckenradiusMm: number;
  readonly quellen: readonly string[];
}

export const AVERY_L4731REV_25: LabelProfile = Object.freeze({
  id: 'avery-l4731rev-25',
  bezeichnung: 'Avery L4731REV-25 (25,4 x 10 mm)',
  seiteBreiteMm: 210,
  seiteHoeheMm: 297,
  etikettBreiteMm: 25.4,
  etikettHoeheMm: 10,
  spalten: 7,
  zeilen: 27,
  abstandXMm: 2.5,
  abstandYMm: 0,
  randLinksMm: 8.5,
  randObenMm: 13.5,
  eckenradiusMm: 1,
  quellen: Object.freeze([
    'https://www.avery.co.uk/product/removable-mini-multipurpose-labels-temporary-labelling-254-x-10mm-white-4725-labels',
    'https://www.avery.ae/product/multipurpose-removable-labels-l4731rev-25',
    'https://media.distrelec.com/Web/Downloads/_b/ro/L4731REV-25_eng_bro.pdf',
  ]),
});

/** Weitere Profile können ergänzt werden, ohne die PDF-Erzeugung zu ändern. */
export const LABEL_PROFILES: Readonly<Record<string, LabelProfile>> = Object.freeze({
  [AVERY_L4731REV_25.id]: AVERY_L4731REV_25,
});

export function profileById(id: string): LabelProfile | null {
  return LABEL_PROFILES[id] ?? null;
}

export function etikettenProBogen(profile: LabelProfile): number {
  return profile.spalten * profile.zeilen;
}
