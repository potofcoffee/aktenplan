import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { PDFDocument } from 'pdf-lib';
import { PDFParse } from 'pdf-parse';
import { labelPositions, mmToPt } from '../../src/asn/geometry.js';
import { AVERY_L4731REV_25 } from '../../src/asn/profiles.js';
import { generateAsnPdf, textZeilen } from '../../src/asn/pdf.js';
import { validateAsnInput } from '../../src/asn/validation.js';

const DPI = 300;
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const basis = {
  profil: 'avery-l4731rev-25',
  startAsn: '1',
  anzahl: '2',
  startPosition: '0',
  versatzX: '0',
  versatzY: '0',
  qrGroesse: '8',
  ruhigzone: '4',
  modus: 'druck',
};

function px(mm: number): number {
  return Math.round((mm * DPI) / 25.4);
}

async function pdf(overrides: Record<string, string> = {}): Promise<Uint8Array> {
  const validated = validateAsnInput({ ...basis, ...overrides });
  expect(validated.ok).toBe(true);
  if (!validated.ok) throw new Error('Ungültige ASN-Eingaben');
  return generateAsnPdf(validated.settings, validated.positionen);
}

async function renderPage(bytes: Uint8Array, seite: number): Promise<PNG> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-asn-pdf-'));
  directories.push(directory);
  const file = path.join(directory, ' labels.pdf'.trim());
  await writeFile(file, Buffer.from(bytes));
  const prefix = path.join(directory, `page-${seite}`);
  execFileSync(
    'pdftoppm',
    [
      '-r',
      String(DPI),
      '-png',
      '-f',
      String(seite),
      '-l',
      String(seite),
      '-singlefile',
      file,
      prefix,
    ],
    {
      stdio: 'pipe',
    },
  );
  return PNG.sync.read(readFileSync(`${prefix}.png`));
}

interface DecodedQr {
  readonly data: string;
}
type DecodeFunktion = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { readonly inversionAttempts: 'dontInvert' },
) => DecodedQr | null;
const decodeQr = jsQR as unknown as DecodeFunktion;

function decodeLabel(image: PNG, xMm: number, yMm: number): string | null {
  const startX = px(xMm);
  const startY = px(yMm);
  const width = px(25.4);
  const height = px(10);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const source = ((startY + row) * image.width + startX) * 4;
    data.set(image.data.subarray(source, source + width * 4), row * width * 4);
  }
  return decodeQr(data, width, height, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

async function pdfText(bytes: Uint8Array): Promise<string> {
  const parser = new PDFParse({ data: bytes });
  try {
    return (await parser.getText()).text;
  } finally {
    await parser.destroy();
  }
}

describe('Serverseitige ASN-PDF', () => {
  it('erzeugt A4-Seiten und decodiert aufeinanderfolgende Codes bei 300 dpi', async () => {
    const bytes = await pdf({ anzahl: '2' });
    const parsed = await PDFDocument.load(bytes);
    expect(parsed.getPageCount()).toBe(1);
    const size = parsed.getPages()[0]!.getSize();
    expect(size.width).toBeCloseTo((210 * 72) / 25.4, 1);
    expect(size.height).toBeCloseTo((297 * 72) / 25.4, 1);
    const positionen = labelPositions({
      profile: AVERY_L4731REV_25,
      anzahl: 2,
      startPosition: 0,
      versatzXMm: 0,
      versatzYMm: 0,
    });
    const image = await renderPage(bytes, 1);
    expect(decodeLabel(image, positionen[0]!.xMm, positionen[0]!.yMm)).toBe('ASN000001');
    expect(decodeLabel(image, positionen[1]!.xMm, positionen[1]!.yMm)).toBe('ASN000002');
  });

  it('decodiert ein konfiguriertes Präfix im gedruckten Code', async () => {
    const bytes = await pdf({ praefix: 'PRJ', anzahl: '1' });
    const positionen = labelPositions({
      profile: AVERY_L4731REV_25,
      anzahl: 1,
      startPosition: 0,
      versatzXMm: 0,
      versatzYMm: 0,
    });
    const image = await renderPage(bytes, 1);
    expect(decodeLabel(image, positionen[0]!.xMm, positionen[0]!.yMm)).toBe('PRJ000001');
  });

  it('testet Startposition und Seitenwechsel', async () => {
    const bytes = await pdf({ startPosition: '188', anzahl: '3' });
    const parsed = await PDFDocument.load(bytes);
    expect(parsed.getPageCount()).toBe(2);
    const positionen = labelPositions({
      profile: AVERY_L4731REV_25,
      anzahl: 3,
      startPosition: 188,
      versatzXMm: 0,
      versatzYMm: 0,
    });
    const first = await renderPage(bytes, 1);
    const second = await renderPage(bytes, 2);
    expect(decodeLabel(first, positionen[0]!.xMm, positionen[0]!.yMm)).toBe('ASN000001');
    expect(decodeLabel(second, positionen[1]!.xMm, positionen[1]!.yMm)).toBe('ASN000002');
    expect(decodeLabel(second, positionen[2]!.xMm, positionen[2]!.yMm)).toBe('ASN000003');
  });

  it('berücksichtigt X/Y-Korrektur in der Platzierung', async () => {
    const bytes = await pdf({ versatzX: '2', versatzY: '1.5' });
    const positionen = labelPositions({
      profile: AVERY_L4731REV_25,
      anzahl: 2,
      startPosition: 0,
      versatzXMm: 2,
      versatzYMm: 1.5,
    });
    const image = await renderPage(bytes, 1);
    expect(decodeLabel(image, positionen[0]!.xMm, positionen[0]!.yMm)).toBe('ASN000001');
    expect(decodeLabel(image, 0, 0)).not.toBe('ASN000001');
  });

  it('liefert einen Kalibrierungsbogen mit lesbarem Mustercode', async () => {
    const bytes = await pdf({ modus: 'kalibrierung', anzahl: '189' });
    const parsed = await PDFDocument.load(bytes);
    expect(parsed.getPageCount()).toBe(1);
    const image = await renderPage(bytes, 1);
    expect(decodeLabel(image, 8.5, 13.5)).toBe('ASN000001');
  });

  it('lässt den lesbaren Text einzeilig, solange die Option aus ist', () => {
    const validated = validateAsnInput({ ...basis, anzahl: '1' });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    const zeilen = textZeilen(validated.settings, validated.positionen[0]!, 'ASN000001');
    expect(zeilen).toHaveLength(1);
    expect(zeilen[0]).toMatchObject({ text: 'ASN000001', fontPt: 6 });
  });

  it('stellt „SCAN“ kleiner über die Nummer und bleibt im Etikett', () => {
    const validated = validateAsnInput({ ...basis, anzahl: '1', zweizeilig: 'an' });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    const position = validated.positionen[0]!;
    const zeilen = textZeilen(validated.settings, position, 'ASN000001');
    expect(zeilen.map(({ text, fontPt }) => [text, fontPt])).toEqual([
      ['SCAN', 4],
      ['ASN000001', 6],
    ]);
    expect(zeilen[0]!.yPt).toBeGreaterThan(zeilen[1]!.yPt);
    expect(zeilen[0]!.xPt).toBe(zeilen[1]!.xPt);
    const oben = AVERY_L4731REV_25.seiteHoeheMm - position.yMm;
    const unten = oben - AVERY_L4731REV_25.etikettHoeheMm;
    for (const zeile of zeilen) {
      expect(zeile.yPt).toBeLessThanOrEqual(mmToPt(oben));
      expect(zeile.yPt).toBeGreaterThanOrEqual(mmToPt(unten));
    }
  });

  it('schreibt „SCAN“ nur bei aktivierter Option in die PDF', async () => {
    const einzeilig = await pdfText(await pdf({ anzahl: '1' }));
    expect(einzeilig).toContain('ASN000001');
    expect(einzeilig).not.toContain('SCAN');
    const zweizeilig = await pdfText(await pdf({ anzahl: '1', zweizeilig: 'an' }));
    expect(zweizeilig).toContain('ASN000001');
    expect(zweizeilig).toContain('SCAN');
    expect(zweizeilig.indexOf('SCAN')).toBeLessThan(zweizeilig.indexOf('ASN000001'));
  });

  it('decodiert den QR-Code auch mit zweizeiligem Text', async () => {
    const bytes = await pdf({ anzahl: '1', zweizeilig: 'an' });
    const positionen = labelPositions({
      profile: AVERY_L4731REV_25,
      anzahl: 1,
      startPosition: 0,
      versatzXMm: 0,
      versatzYMm: 0,
    });
    const image = await renderPage(bytes, 1);
    expect(decodeLabel(image, positionen[0]!.xMm, positionen[0]!.yMm)).toBe('ASN000001');
  });
});
