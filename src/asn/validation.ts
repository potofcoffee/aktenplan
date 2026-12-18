import { z } from 'zod';
import { labelPositions, type LabelPosition } from './geometry.js';
import { asnValue, qrMatrix } from './qr.js';
import { etikettenProBogen, profileById, type LabelProfile } from './profiles.js';

export type AsnModus = 'druck' | 'vorschau' | 'kalibrierung';

export const asnInputSchema = z
  .object({
    profil: z.string().max(80),
    praefix: z
      .string()
      .trim()
      .min(1)
      .max(10)
      .regex(/^[A-Za-z0-9]+$/u)
      .transform((value) => value.toLocaleUpperCase('de'))
      .default('ASN'),
    startAsn: z.coerce.number().int().min(1).max(999_999),
    anzahl: z.coerce.number().int().min(1).max(10_000),
    startPosition: z.coerce.number().int().min(0).max(188),
    versatzX: z.coerce.number().finite().min(-10).max(10),
    versatzY: z.coerce.number().finite().min(-10).max(10),
    qrGroesse: z.coerce.number().finite().min(5).max(9),
    ruhigzone: z.coerce.number().int().min(4).max(8),
    modus: z.enum(['druck', 'vorschau', 'kalibrierung']).default('vorschau'),
    zweizeilig: z
      .enum(['an', 'aus'])
      .default('aus')
      .transform((wert) => wert === 'an'),
    csrf: z.string().max(200).optional(),
  })
  .strict();

export interface AsnSettings {
  readonly profile: LabelProfile;
  readonly praefix: string;
  readonly startAsn: number;
  readonly anzahl: number;
  readonly startPosition: number;
  readonly versatzXMm: number;
  readonly versatzYMm: number;
  readonly qrGroesseMm: number;
  readonly ruhigzoneModule: number;
  readonly modus: AsnModus;
  readonly zweizeilig: boolean;
}

export type AsnValidation =
  | {
      readonly ok: true;
      readonly settings: AsnSettings;
      readonly positionen: readonly LabelPosition[];
      readonly hinweise: readonly string[];
    }
  | { readonly ok: false; readonly fehler: readonly string[] };

/** Konservative Breite eines 9-stelligen ASN in Helvetica Bold, 6 pt, in mm. */
export function textBreiteMm(asn: string, fontPt = 6): number {
  const breiteEm = [...asn].reduce((sum, char) => sum + (/[0-9]/u.test(char) ? 0.556 : 0.722), 0);
  return (breiteEm * fontPt * 25.4) / 72;
}

export function modulGroesseMm(
  qrGroesseMm: number,
  moduleCount: number,
  ruhigzone: number,
): number {
  return qrGroesseMm / (moduleCount + 2 * ruhigzone);
}

/** Prüft Eingaben und Layout, ohne die Ruhezone stillschweigend zu verkleinern. */
export function validateAsnInput(raw: Record<string, unknown>): AsnValidation {
  const parsed = asnInputSchema.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      fehler: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    };
  const input = parsed.data;
  const profile = profileById(input.profil);
  if (!profile) return { ok: false, fehler: ['profil: unbekanntes Etikettenprofil'] };
  const proBogen = etikettenProBogen(profile);
  if (input.startPosition >= proBogen)
    return {
      ok: false,
      fehler: [`startPosition: höchstens ${proBogen - 1} zulässig`],
    };

  const asn = asnValue(input.startAsn, input.praefix);
  const matrix = qrMatrix(asn);
  const modul = modulGroesseMm(input.qrGroesse, matrix.size, input.ruhigzone);
  const fehler: string[] = [];
  if (modul < 0.2)
    fehler.push(
      'Die QR-Module werden kleiner als 0,2 mm; Ruhezone vergrößern oder Etikett verkleinern.',
    );
  const verfuegbar =
    profile.etikettBreiteMm - 2 * Math.max(1, profile.eckenradiusMm) - textBreiteMm(asn) - 0.8;
  if (input.qrGroesse > verfuegbar)
    fehler.push(
      `QR-Größe ${input.qrGroesse} mm überschreitet den nutzbaren Etikettenbereich von ${verfuegbar.toFixed(2)} mm.`,
    );
  if (input.qrGroesse > profile.etikettHoeheMm - 2)
    fehler.push('Die QR-Größe überschreitet die Etikettenhöhe abzüglich Sicherheitsabstand.');

  const settings: AsnSettings = {
    profile,
    praefix: input.praefix,
    startAsn: input.startAsn,
    anzahl: input.modus === 'kalibrierung' ? 1 : input.anzahl,
    startPosition: input.startPosition,
    versatzXMm: input.versatzX,
    versatzYMm: input.versatzY,
    qrGroesseMm: input.qrGroesse,
    ruhigzoneModule: input.ruhigzone,
    modus: input.modus,
    zweizeilig: input.zweizeilig,
  };
  const positionen = labelPositions({
    profile,
    anzahl: settings.anzahl,
    startPosition: settings.startPosition,
    versatzXMm: settings.versatzXMm,
    versatzYMm: settings.versatzYMm,
  });
  const hinweise: string[] = [];
  if (positionen.some((position) => position.xMm < 0 || position.yMm < 0))
    hinweise.push('Der Versatz verschiebt Etiketten über den linken oder oberen Seitenrand.');
  if (
    positionen.some(
      (position) =>
        position.xMm + profile.etikettBreiteMm > profile.seiteBreiteMm ||
        position.yMm + profile.etikettHoeheMm > profile.seiteHoeheMm,
    )
  )
    hinweise.push('Der Versatz verschiebt Etiketten über den rechten oder unteren Seitenrand.');
  if (input.anzahl > 10 * proBogen)
    hinweise.push('Große Mengen ergeben viele Seiten; Druckzeit und Passgenauigkeit prüfen.');
  if (fehler.length > 0) return { ok: false, fehler };
  return { ok: true, settings, positionen, hinweise };
}
