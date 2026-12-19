/**
 * Sekundäre Evidenz aus tatsächlich übermittelten Metadaten (Dateiname, vorhandener
 * Titel). Generische Scan-Namen, Nummern und Datumspräfixe sind ausdrücklich kein
 * Sachbeleg. Es werden keine Inhalte gespeichert.
 */

const genericTokens = new Set([
  'scan',
  'scans',
  'scanned',
  'scanning',
  'img',
  'image',
  'images',
  'foto',
  'photo',
  'picture',
  'pic',
  'document',
  'documents',
  'dokument',
  'dokumente',
  'doc',
  'docs',
  'datei',
  'file',
  'files',
  'paperless',
  'pdf',
  'jpg',
  'jpeg',
  'png',
  'tif',
  'tiff',
  'bmp',
  'webp',
  'txt',
  'text',
  'rechnung',
  'rechnungen',
  'beleg',
  'belege',
  'quittung',
  'quittungen',
  'brief',
  'briefe',
  'schreiben',
  'antrag',
  'antraege',
  'vertrag',
  'vertraege',
  'bescheid',
  'bescheide',
  'mitteilung',
  'mitteilungen',
  'unterlage',
  'unterlagen',
  'formular',
  'formulare',
  'ausdruck',
  'ausdrucke',
  'copy',
  'kopie',
  'export',
  'download',
  'upload',
  'attachment',
  'anhang',
  'anlage',
  'page',
  'seite',
  'seiten',
  'nummer',
  'number',
  'nr',
  'no',
  'new',
  'neu',
  'unbenannt',
  'untitled',
  'unknown',
  'unbekannt',
  'mail',
  'email',
  'e',
  'und',
  'oder',
  'der',
  'die',
  'das',
  'den',
  'dem',
  'des',
  'ein',
  'eine',
  'einer',
  'eines',
  'mit',
  'für',
  'fur',
  'von',
  'vom',
  'zu',
  'zum',
  'zur',
  'auf',
  'im',
  'in',
  'am',
  'an',
  'bei',
  'aus',
  'über',
  'uber',
  'nach',
  'als',
  'ist',
  'sind',
]);

const stopwords = new Set([
  'und',
  'oder',
  'der',
  'die',
  'das',
  'den',
  'dem',
  'des',
  'ein',
  'eine',
  'einer',
  'eines',
  'mit',
  'für',
  'fur',
  'von',
  'vom',
  'zu',
  'zum',
  'zur',
  'auf',
  'im',
  'in',
  'am',
  'an',
  'bei',
  'aus',
  'über',
  'uber',
  'nach',
  'als',
  'ist',
  'sind',
  'wie',
  'vom',
]);

function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLocaleLowerCase('de');
}

function tokensOf(value: string): string[] {
  return normalize(value)
    .split(/[^\p{L}\p{N}]+/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

function meaningfulFilenameTokens(fileName: string | null | undefined): string[] {
  if (!fileName?.trim()) return [];
  let base = fileName.trim();
  try {
    base = decodeURIComponent(base);
  } catch {
    // Unveränderter Dateiname genügt.
  }
  const withoutPath = base.split(/[\\/]/u).pop() ?? base;
  const withoutExtension = withoutPath.replace(/\.[A-Za-z0-9]{1,8}$/u, '');
  const tokens = tokensOf(withoutExtension).filter((token) => {
    if (genericTokens.has(token)) return false;
    if (/^\d+$/u.test(token)) return false;
    if (/^(?:img|scan|doc|file|bild|foto)-?\d+$/u.test(token)) return false;
    if (/^\d{6,}$/u.test(token)) return false;
    if (!/\p{L}/u.test(token)) return false;
    const letters = token.replace(/[^\p{L}]/gu, '');
    if (letters.length < 3) return false;
    return true;
  });
  return [...new Set(tokens)].slice(0, 6);
}

/** Liefert ausschließlich nicht-generische, sachbezogene Dateinamen-Bestandteile. */
export function extractFileNameHints(fileName: string | null | undefined): string[] {
  return meaningfulFilenameTokens(fileName);
}

/**
 * Bestehender Titel: nur als schwacher Suchhinweis, nach Entfernung von Datums- und
 * Nummernbestandteilen sowie typischer Verwaltungsfloskeln („Dokument“, „Scan“).
 */
export function extractTitleHints(title: string | null | undefined): string[] {
  if (!title?.trim()) return [];
  const tokens = tokensOf(title).filter(
    (token) =>
      !genericTokens.has(token) &&
      !stopwords.has(token) &&
      /\p{L}/u.test(token) &&
      token.length >= 4 &&
      !/^\d+$/u.test(token),
  );
  return [...new Set(tokens)].slice(0, 8);
}
