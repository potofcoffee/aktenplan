import type { DateDiagnostics, DocumentDateSource, DocumentFacts } from './types.js';
import { dateOccursInOcr, excludedDateRole, ocrIllegible } from './ocr-evidence.js';
import { validDate } from './prompt.js';

interface Month {
  readonly year: number;
  readonly month: number;
}

const monthNames: Readonly<Record<string, number>> = {
  januar: 1,
  februar: 2,
  märz: 3,
  maerz: 3,
  april: 4,
  mai: 5,
  juni: 6,
  juli: 7,
  august: 8,
  september: 9,
  oktober: 10,
  november: 11,
  dezember: 12,
};

function iso(value: string | null | undefined): string | null {
  return value && validDate(value.trim()) ? value.trim() : null;
}

function monthOf(value: string | null | undefined): Month | null {
  if (!value) return null;
  const text = value.toLocaleLowerCase('de');
  let match = /^(\d{4})-(\d{2})$/u.exec(text);
  if (match) return { year: Number(match[1]), month: Number(match[2]) };
  match = /^(\d{1,2})\/(\d{4})$/u.exec(text);
  if (match) return { year: Number(match[2]), month: Number(match[1]) };
  match = new RegExp(`\\b(${Object.keys(monthNames).join('|')})\\s+(\\d{4})\\b`, 'iu').exec(text);
  if (match)
    return {
      year: Number(match[2]),
      month: monthNames[match[1]?.toLocaleLowerCase('de') ?? ''] ?? 0,
    };
  return null;
}

/** Nur ein tatsächlich belegter Kalendertag darf als Ersatzdatum dienen. */
function fullDateOf(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = value.trim();
  const direct = iso(text);
  if (direct) return direct;
  const german = /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})\b/u.exec(text);
  if (!german) return null;
  const day = Number(german[1]);
  const month = Number(german[2]);
  const year = Number(german[3]);
  const candidate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return validDate(candidate) ? candidate : null;
}

export interface DateResolution {
  readonly date: string | null;
  readonly source: DocumentDateSource;
  readonly conflicts: readonly string[];
  readonly severe: boolean;
  readonly incomplete: boolean;
  /** Fachlicher Grund für eine Zurückweisung, ohne Datumswerte oder Namen. */
  readonly rejectionReason: string | null;
  readonly diagnostics: DateDiagnostics;
}

/**
 * Bestimmt das Dokumentdatum ausschließlich aus belegten Angaben. Bei nur bekanntem
 * Monat/Jahr wird kein Tag erfunden; der Lauf wird zur fachlichen Prüfung zurückgegeben.
 * Wird OCR-Text übergeben, muss das Datum dort mit der passenden Rolle belegt sein.
 */
export function resolveDocumentDate(
  facts: DocumentFacts,
  today: string,
  ocr: string | null = null,
): DateResolution {
  const dates = facts.dates ?? null;
  const ocrChecked = ocr !== null;
  const illegible = ocrChecked && ocrIllegible(ocr ?? '');
  const explicit = iso(facts.issueDate ?? '');
  let acceptedExplicit = explicit;
  const structuredExplicit = iso(dates?.explicitIssueDate ?? null);
  const billing = facts.referencePeriod ?? dates?.billingPeriod ?? null;
  const billingType =
    /abrechnung|gehalt|entgelt|bezüge|lohn|vergütung|besoldung|rechnung|mitteilung/iu.test(
      `${facts.documentType} ${facts.mainConcern}`,
    );
  const conflicts: string[] = [];
  const roleConflicts: string[] = [];

  if (explicit && structuredExplicit && explicit !== structuredExplicit)
    conflicts.push('Explizites Ausstellungsdatum und strukturiertes Datum weichen ab.');
  if (explicit && today && explicit > today)
    conflicts.push('Ausstellungsdatum liegt in der Zukunft.');
  const contractStart = iso(dates?.contractStart ?? null);
  const contractEnd = iso(dates?.contractEnd ?? null);
  if (contractStart && contractEnd && contractStart > contractEnd)
    conflicts.push('Vertragsbeginn liegt nach Vertragsende.');
  for (const [label, date] of [
    ['Geburtsdatum', iso(dates?.birthDate ?? null)],
    ['Druckdatum', iso(dates?.printDate ?? null)],
    ['Importdatum', iso(dates?.importDate ?? null)],
    ['Stammdatendatum', iso(dates?.masterDataDate ?? null)],
  ] as const)
    if (explicit && date && explicit === date)
      conflicts.push(`Ausstellungsdatum entspricht dem ${label}.`);

  if (illegible) roleConflicts.push('Datumsangabe im OCR-Text unleserlich.');
  if (explicit && ocrChecked && !illegible) {
    if (!dateOccursInOcr(ocr ?? '', explicit)) {
      roleConflicts.push('Explizites Ausstellungsdatum im OCR-Text nicht belegt.');
      acceptedExplicit = null;
    } else if (excludedDateRole(ocr ?? '', explicit)) {
      roleConflicts.push('Ausstellungsdatum hat im OCR-Text eine andere Rolle.');
      acceptedExplicit = null;
    }
  }

  let date: string | null = null;
  let source: DocumentDateSource = 'fehlt';
  let ocrEvidence: DateDiagnostics['ocrEvidence'] = 'fehlt';
  if (acceptedExplicit && !illegible) {
    date = acceptedExplicit;
    source = 'explizit';
    ocrEvidence = ocrChecked ? 'explizit' : 'nicht_geprueft';
  } else if (billingType && !illegible) {
    const billingDate = fullDateOf(billing);
    if (
      billingDate &&
      (!ocrChecked ||
        (dateOccursInOcr(ocr ?? '', billingDate) && !excludedDateRole(ocr ?? '', billingDate)))
    ) {
      date = billingDate;
      source = 'abgeleitet:abrechnungszeitraum';
      ocrEvidence = ocrChecked ? 'abrechnungszeitraum' : 'nicht_geprueft';
    } else if (ocrChecked && billingDate) {
      roleConflicts.push('Abrechnungsdatum im OCR-Text nicht als Dokumentdatum belegt.');
    }
  }
  const incomplete = !date && Boolean(monthOf(billing)) && billingType;
  const allConflicts = [...conflicts, ...roleConflicts];

  const diagnostics: DateDiagnostics = {
    explicitIssueDate: explicit,
    billingPeriod: billing,
    contractStart,
    contractEnd,
    serviceDate: iso(dates?.serviceDate ?? null),
    deadline: iso(dates?.deadline ?? null),
    printDate: iso(dates?.printDate ?? null),
    importDate: iso(dates?.importDate ?? null),
    masterDataDate: iso(dates?.masterDataDate ?? null),
    birthDate: iso(dates?.birthDate ?? null),
    otherDates: dates?.other ?? [],
    selectedDate: date,
    source,
    conflicts: allConflicts,
    ocrEvidence,
    roleConflicts,
  };
  const rejectionReason = roleConflicts.length
    ? roleConflicts.join(' ')
    : incomplete
      ? 'Für den Bezugszeitraum ist nur Monat und Jahr bekannt; ein Dokumentdatum würde erfunden.'
      : conflicts.some(
            (entry) =>
              entry.includes('Zukunft') ||
              entry.includes('weichen ab') ||
              entry.includes('Vertragsbeginn'),
          )
        ? 'Die Datumsangaben widersprechen sich erheblich und sind nicht geklärt.'
        : null;
  return {
    date,
    source,
    conflicts: allConflicts,
    incomplete,
    severe:
      roleConflicts.length > 0 ||
      conflicts.some(
        (entry) =>
          entry.includes('Zukunft') ||
          entry.includes('weichen ab') ||
          entry.includes('Vertragsbeginn'),
      ) ||
      incomplete,
    rejectionReason,
    diagnostics,
  };
}
