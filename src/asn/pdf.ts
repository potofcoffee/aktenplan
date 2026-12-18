import { PDFDocument, StandardFonts, rgb, type PDFPage } from 'pdf-lib';
import type { LabelPosition } from './geometry.js';
import { mmToPt } from './geometry.js';
import { asnValue, qrMatrix } from './qr.js';
import type { AsnSettings } from './validation.js';
import { modulGroesseMm, textBreiteMm } from './validation.js';

const FONT_PT = 6;
const SCAN_FONT_PT = 4;
const SAFE_MARGIN_MM = 1;
const QR_TEXT_GAP_MM = 0.8;
const ZEILEN_ABSTAND_MM = 0.5;

function drawCross(page: PDFPage, xMm: number, yMm: number): void {
  const arm = mmToPt(1.5);
  const x = mmToPt(xMm);
  const y = mmToPt(yMm);
  page.drawLine({
    start: { x: x - arm, y },
    end: { x: x + arm, y },
    thickness: 0.4,
    color: rgb(0.4, 0.4, 0.4),
  });
  page.drawLine({
    start: { x, y: y - arm },
    end: { x, y: y + arm },
    thickness: 0.4,
    color: rgb(0.4, 0.4, 0.4),
  });
}

function drawOutline(page: PDFPage, position: LabelPosition, settings: AsnSettings): void {
  const { profile } = settings;
  page.drawRectangle({
    x: mmToPt(position.xMm),
    y: mmToPt(profile.seiteHoeheMm - position.yMm - profile.etikettHoeheMm),
    width: mmToPt(profile.etikettBreiteMm),
    height: mmToPt(profile.etikettHoeheMm),
    borderWidth: 0.5,
    borderColor: rgb(0.5, 0.5, 0.5),
  });
}

interface TextZeile {
  readonly text: string;
  readonly fontPt: number;
  readonly xPt: number;
  readonly yPt: number;
}

/**
 * Berechnet die lesbaren Zeilen neben dem QR-Code. Ohne Option steht die Nummer
 * einzeilig; sonst steht „SCAN“ in kleiner Schrift darüber. Die Grundlinien
 * werden in PDF-Punkten von der Seitenunterkante aus angegeben.
 */
export function textZeilen(
  settings: AsnSettings,
  position: LabelPosition,
  asn: string,
): readonly TextZeile[] {
  const { profile } = settings;
  const textX = mmToPt(position.xMm + SAFE_MARGIN_MM + settings.qrGroesseMm + QR_TEXT_GAP_MM);
  const nummerHoehe = (FONT_PT * 25.4) / 72;
  const grundlinie = (topMm: number, hoeheMm: number): number =>
    mmToPt(profile.seiteHoeheMm - topMm - hoeheMm * 0.78);

  if (!settings.zweizeilig) {
    const top = position.yMm + (profile.etikettHoeheMm - nummerHoehe) / 2;
    return [{ text: asn, fontPt: FONT_PT, xPt: textX, yPt: grundlinie(top, nummerHoehe) }];
  }

  const scanHoehe = (SCAN_FONT_PT * 25.4) / 72;
  const blockTop =
    position.yMm + (profile.etikettHoeheMm - (scanHoehe + ZEILEN_ABSTAND_MM + nummerHoehe)) / 2;
  return [
    {
      text: 'SCAN',
      fontPt: SCAN_FONT_PT,
      xPt: textX,
      yPt: grundlinie(blockTop, scanHoehe),
    },
    {
      text: asn,
      fontPt: FONT_PT,
      xPt: textX,
      yPt: grundlinie(blockTop + scanHoehe + ZEILEN_ABSTAND_MM, nummerHoehe),
    },
  ];
}

function drawLabel(
  page: PDFPage,
  position: LabelPosition,
  settings: AsnSettings,
  font: Awaited<ReturnType<PDFDocument['embedFont']>>,
): void {
  const { profile } = settings;
  const asn = asnValue(settings.startAsn + position.index, settings.praefix);
  const matrix = qrMatrix(asn);
  const modul = modulGroesseMm(settings.qrGroesseMm, matrix.size, settings.ruhigzoneModule);
  const qrX = position.xMm + SAFE_MARGIN_MM;
  const qrYTop = position.yMm + (profile.etikettHoeheMm - settings.qrGroesseMm) / 2;
  const seitenHoehe = profile.seiteHoeheMm;
  for (let row = 0; row < matrix.size; row += 1) {
    for (let column = 0; column < matrix.size; column += 1) {
      if (matrix.data[row * matrix.size + column] !== 1) continue;
      const top = qrYTop + (row + settings.ruhigzoneModule) * modul;
      page.drawRectangle({
        x: mmToPt(qrX + (column + settings.ruhigzoneModule) * modul),
        y: mmToPt(seitenHoehe - top - modul),
        width: mmToPt(modul),
        height: mmToPt(modul),
        color: rgb(0, 0, 0),
      });
    }
  }
  for (const zeile of textZeilen(settings, position, asn)) {
    page.drawText(zeile.text, {
      x: zeile.xPt,
      y: zeile.yPt,
      size: zeile.fontPt,
      font,
      color: rgb(0, 0, 0),
    });
  }
}

function drawCalibrationMarks(
  page: PDFPage,
  settings: AsnSettings,
  positionen: readonly LabelPosition[],
): void {
  const { profile } = settings;
  for (const [x, y] of [
    [5, 5],
    [profile.seiteBreiteMm - 5, 5],
    [5, profile.seiteHoeheMm - 5],
    [profile.seiteBreiteMm - 5, profile.seiteHoeheMm - 5],
  ] as const)
    drawCross(page, x, y);
  const first = positionen[0];
  if (first) {
    drawCross(page, first.xMm - 1, first.yMm - 1);
    drawCross(
      page,
      first.xMm + profile.etikettBreiteMm + 1,
      first.yMm + profile.etikettHoeheMm + 1,
    );
  }
  // Maßstab: 100 mm mit 10-mm-Teilung unter dem Etikettenfeld.
  const massstabY = profile.seiteHoeheMm - 8;
  const startX = profile.randLinksMm;
  page.drawLine({
    start: { x: mmToPt(startX), y: mmToPt(profile.seiteHoeheMm - massstabY) },
    end: { x: mmToPt(startX + 100), y: mmToPt(profile.seiteHoeheMm - massstabY) },
    thickness: 0.6,
    color: rgb(0, 0, 0),
  });
  for (let mm = 0; mm <= 100; mm += 10) {
    page.drawLine({
      start: { x: mmToPt(startX + mm), y: mmToPt(profile.seiteHoeheMm - massstabY - 1.5) },
      end: { x: mmToPt(startX + mm), y: mmToPt(profile.seiteHoeheMm - massstabY + 1.5) },
      thickness: 0.5,
      color: rgb(0, 0, 0),
    });
  }
}

/** Erzeugt die druckfertige A4-PDF vollständig serverseitig. */
export async function generateAsnPdf(
  settings: AsnSettings,
  positionen: readonly LabelPosition[],
): Promise<Uint8Array> {
  const { profile, modus } = settings;
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.HelveticaBold);
  const withMarks = modus !== 'druck';
  const pages = new Map<number, PDFPage>();
  for (const position of positionen) {
    let page = pages.get(position.seite);
    if (!page) {
      page = document.addPage([mmToPt(profile.seiteBreiteMm), mmToPt(profile.seiteHoeheMm)]);
      pages.set(position.seite, page);
      if (withMarks)
        page.drawText(`${profile.bezeichnung} - Druck 100 % / tatsaechliche Groesse`, {
          x: mmToPt(profile.randLinksMm),
          y: mmToPt(profile.seiteHoeheMm - 6),
          size: 6,
          font,
          color: rgb(0, 0, 0),
        });
    }
    if (withMarks) drawOutline(page, position, settings);
    const showCode = modus !== 'kalibrierung' || position.index === 0;
    if (showCode) drawLabel(page, position, settings, font);
  }
  if (withMarks) {
    for (const page of pages.values()) drawCalibrationMarks(page, settings, positionen);
  }
  return document.save({ useObjectStreams: false });
}

/** Vorhersage des Platzbedarfs für Warnungen in der Oberfläche. */
export function layoutHinweis(settings: AsnSettings): string {
  return `${textBreiteMm(asnValue(settings.startAsn, settings.praefix))} mm Textbreite, ${settings.qrGroesseMm} mm QR inklusive ${settings.ruhigzoneModule} Modulen Ruhezone.`;
}
