import { etikettenProBogen, type LabelProfile } from './profiles.js';

export interface LabelPosition {
  readonly index: number;
  readonly seite: number;
  readonly spalte: number;
  readonly zeile: number;
  /** Obere linke Ecke in mm, bezogen auf die linke obere Seitenecke. */
  readonly xMm: number;
  readonly yMm: number;
}

interface PositionOptions {
  readonly profile: LabelProfile;
  readonly anzahl: number;
  readonly startPosition: number;
  readonly versatzXMm: number;
  readonly versatzYMm: number;
}

/**
 * Berechnet die Positionen fortlaufender Etiketten. Positive Korrekturwerte
 * verschieben nach rechts/unten. Ein Seitenwechsel wird explizit mitgezählt.
 */
export function labelPositions(options: PositionOptions): readonly LabelPosition[] {
  const { profile, anzahl, startPosition, versatzXMm, versatzYMm } = options;
  const proBogen = etikettenProBogen(profile);
  const positionen: LabelPosition[] = [];
  for (let index = 0; index < anzahl; index += 1) {
    const absolut = startPosition + index;
    const seite = Math.floor(absolut / proBogen) + 1;
    const innerhalb = absolut % proBogen;
    const zeile = Math.floor(innerhalb / profile.spalten);
    const spalte = innerhalb % profile.spalten;
    positionen.push({
      index,
      seite,
      spalte,
      zeile,
      xMm:
        profile.randLinksMm + spalte * (profile.etikettBreiteMm + profile.abstandXMm) + versatzXMm,
      yMm: profile.randObenMm + zeile * (profile.etikettHoeheMm + profile.abstandYMm) + versatzYMm,
    });
  }
  return positionen;
}

/** Prüft, ob ein Etikett inklusive Korrektur innerhalb des A4-Bogens bleibt. */
export function withinSheet(position: LabelPosition, profile: LabelProfile): boolean {
  return (
    position.xMm >= 0 &&
    position.yMm >= 0 &&
    position.xMm + profile.etikettBreiteMm <= profile.seiteBreiteMm &&
    position.yMm + profile.etikettHoeheMm <= profile.seiteHoeheMm
  );
}

export function mmToPt(value: number): number {
  return (value * 72) / 25.4;
}
