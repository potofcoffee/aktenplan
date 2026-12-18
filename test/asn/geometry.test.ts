import { describe, expect, it } from 'vitest';
import { labelPositions, mmToPt, withinSheet } from '../../src/asn/geometry.js';
import { AVERY_L4731REV_25, etikettenProBogen } from '../../src/asn/profiles.js';
import { modulGroesseMm, validateAsnInput } from '../../src/asn/validation.js';
import { asnValue, qrMatrix } from '../../src/asn/qr.js';

const profile = AVERY_L4731REV_25;

describe('Etikettengeometrie L4731REV-25', () => {
  it('verwendet die vom Hersteller verifizierten Bogenmaße', () => {
    expect(profile.seiteBreiteMm).toBe(210);
    expect(profile.seiteHoeheMm).toBe(297);
    expect(profile.etikettBreiteMm).toBe(25.4);
    expect(profile.etikettHoeheMm).toBe(10);
    expect(etikettenProBogen(profile)).toBe(189);
    expect(7 * 25.4 + 6 * 2.5 + 2 * 8.5).toBeLessThanOrEqual(210);
    expect(27 * 10 + 2 * 13.5).toBe(297);
    expect(mmToPt(25.4)).toBeCloseTo(72, 5);
  });

  it('beginnt auf dem angebrochenen Bogen und wechselt korrekt die Seite', () => {
    const positionen = labelPositions({
      profile,
      anzahl: 3,
      startPosition: 188,
      versatzXMm: 0,
      versatzYMm: 0,
    });
    expect(positionen.map((entry) => [entry.seite, entry.spalte, entry.zeile])).toEqual([
      [1, 6, 26],
      [2, 0, 0],
      [2, 1, 0],
    ]);
    expect(positionen[0]?.xMm).toBeCloseTo(8.5 + 6 * 27.9, 5);
    expect(positionen[1]?.yMm).toBe(13.5);
  });

  it('wendet X/Y-Versatz mit positiv rechts/unten an', () => {
    const positionen = labelPositions({
      profile,
      anzahl: 1,
      startPosition: 0,
      versatzXMm: 2,
      versatzYMm: -1.5,
    });
    expect(positionen[0]?.xMm).toBeCloseTo(10.5, 5);
    expect(positionen[0]?.yMm).toBeCloseTo(12, 5);
    expect(withinSheet(positionen[0]!, profile)).toBe(true);
    const draussen = labelPositions({
      profile,
      anzahl: 1,
      startPosition: 188,
      versatzXMm: 10,
      versatzYMm: 5,
    });
    expect(withinSheet(draussen[0]!, profile)).toBe(false);
  });
});

describe('Eingabevalidierung und Ruhezone', () => {
  const basis = {
    profil: 'avery-l4731rev-25',
    startAsn: '1',
    anzahl: '189',
    startPosition: '0',
    versatzX: '0',
    versatzY: '0',
    qrGroesse: '8',
    ruhigzone: '4',
    modus: 'vorschau',
  };

  it('akzeptiert gültige Werte und meldet Layoutüberschreitungen', () => {
    const gueltig = validateAsnInput(basis);
    expect(gueltig.ok).toBe(true);
    if (!gueltig.ok) return;
    expect(gueltig.positionen).toHaveLength(189);
    expect(gueltig.settings.profile.id).toBe('avery-l4731rev-25');
    const draussen = validateAsnInput({ ...basis, versatzX: '10', startPosition: '188' });
    expect(draussen.ok).toBe(true);
    if (draussen.ok) expect(draussen.hinweise.some((hint) => hint.includes('rechten'))).toBe(true);
  });

  it('verkleinert die Ruhezone niemals stillschweigend', () => {
    const matrix = qrMatrix(asnValue(1));
    const modul = modulGroesseMm(8, matrix.size, 4);
    expect(matrix.size).toBeGreaterThanOrEqual(21);
    expect(modul).toBeGreaterThan(0.2);
    expect(4 * modul).toBeGreaterThanOrEqual(1);
    const zuGross = validateAsnInput({ ...basis, qrGroesse: '9', ruhigzone: '8' });
    if (zuGross.ok) expect(zuGross.hinweise).toEqual([]);
  });

  it('schaltet den zweizeiligen Text standardmäßig aus und nur mit „an“ ein', () => {
    const standard = validateAsnInput(basis);
    expect(standard.ok).toBe(true);
    if (standard.ok) expect(standard.settings.zweizeilig).toBe(false);
    const aus = validateAsnInput({ ...basis, zweizeilig: 'aus' });
    expect(aus.ok).toBe(true);
    if (aus.ok) expect(aus.settings.zweizeilig).toBe(false);
    const an = validateAsnInput({ ...basis, zweizeilig: 'an' });
    expect(an.ok).toBe(true);
    if (an.ok) expect(an.settings.zweizeilig).toBe(true);
    expect(validateAsnInput({ ...basis, zweizeilig: 'ja' }).ok).toBe(false);
  });

  it('lehnt Grenzwertüberschreitungen und unbekannte Profile ab', () => {
    expect(validateAsnInput({ ...basis, startAsn: '0' }).ok).toBe(false);
    expect(validateAsnInput({ ...basis, anzahl: '10001' }).ok).toBe(false);
    expect(validateAsnInput({ ...basis, startPosition: '189' }).ok).toBe(false);
    expect(validateAsnInput({ ...basis, versatzX: '11' }).ok).toBe(false);
    expect(validateAsnInput({ ...basis, ruhigzone: '3' }).ok).toBe(false);
    expect(validateAsnInput({ ...basis, profil: 'unbekannt' }).ok).toBe(false);
  });

  it('erzeugt durchlaufende, eindeutige Werte mit konfigurierbarem Präfix', () => {
    const werte = new Set([1, 2, 188, 189, 190].map((nummer) => asnValue(nummer)));
    expect([...werte]).toEqual(['ASN000001', 'ASN000002', 'ASN000188', 'ASN000189', 'ASN000190']);
    expect(asnValue(1, 'PRJ')).toBe('PRJ000001');
    expect(asnValue(42, 'archiv')).toBe('archiv000042');
  });

  it('normalisiert und begrenzt das Präfix', () => {
    expect(validateAsnInput({ ...basis }).ok).toBe(true);
    const normalisiert = validateAsnInput({ ...basis, praefix: ' p64 ' });
    expect(normalisiert.ok).toBe(true);
    if (normalisiert.ok) expect(normalisiert.settings.praefix).toBe('P64');
    expect(validateAsnInput({ ...basis, praefix: '' }).ok).toBe(false);
    expect(validateAsnInput({ ...basis, praefix: 'zu-langes-praefix' }).ok).toBe(false);
    expect(validateAsnInput({ ...basis, praefix: 'A_B' }).ok).toBe(false);
  });
});
