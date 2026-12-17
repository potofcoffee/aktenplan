import QRCode from 'qrcode';

export interface QrMatrix {
  readonly size: number;
  /** 1 = dunkles Modul, 0 = helles Modul, Zeilen von oben nach unten. */
  readonly data: Uint8Array;
}

/** Erzeugt die QR-Matrix mit sinnvoller Fehlerkorrekturstufe M. */
export function qrMatrix(value: string, errorCorrectionLevel: 'M' = 'M'): QrMatrix {
  const qr = QRCode.create(value, { errorCorrectionLevel });
  return { size: qr.modules.size, data: Uint8Array.from(qr.modules.data) };
}

export function asnValue(nummer: number, praefix = 'ASN'): string {
  return `${praefix}${String(nummer).padStart(6, '0')}`;
}
