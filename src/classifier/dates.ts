import type { DateDiagnostics, DocumentDateSource, DocumentFacts } from './types.js';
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
  match = /\b(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})\b/u.exec(text);
  if (match) return { year: Number(match[3]), month: Number(match[2]) };
  return null;
}

function isoMonth(month: Month): string | null {
  if (month.month < 1 || month.month > 12 || month.year < 1900 || month.year > 2200) return null;
  return `${String(month.year).padStart(4, '0')}-${String(month.month).padStart(2, '0')}-01`;
}

export interface DateResolution {
  readonly date: string | null;
  readonly source: DocumentDateSource;
  readonly conflicts: readonly string[];
  readonly severe: boolean;
  readonly diagnostics: DateDiagnostics;
}

/**
 * Bestimmt das Dokumentdatum ausschließlich aus belegten Angaben. Ein fehlendes
 * Ausstellungsdatum wird bei monatlichen Abrechnungen nachvollziehbar abgeleitet.
 */
export function resolveDocumentDate(facts: DocumentFacts, today: string): DateResolution {
  const dates = facts.dates ?? null;
  const explicit = validDate(facts.issueDate ?? '') ? facts.issueDate : null;
  const structuredExplicit = dates?.explicitIssueDate ?? null;
  const billing = facts.referencePeriod ?? dates?.billingPeriod ?? null;
  const billingType =
    /abrechnung|gehalt|entgelt|bezüge|lohn|vergütung|besoldung|rechnung|mitteilung/iu.test(
      `${facts.documentType} ${facts.mainConcern}`,
    );
  const conflicts: string[] = [];

  if (explicit && structuredExplicit && explicit !== structuredExplicit)
    conflicts.push('Explizites Ausstellungsdatum und strukturiertes Datum weichen ab.');
  if (explicit && today && explicit > today)
    conflicts.push('Ausstellungsdatum liegt in der Zukunft.');
  const contractStart = dates?.contractStart ?? null;
  const contractEnd = dates?.contractEnd ?? null;
  if (contractStart && contractEnd && contractStart > contractEnd)
    conflicts.push('Vertragsbeginn liegt nach Vertragsende.');

  let date: string | null = null;
  let source: DocumentDateSource = 'fehlt';
  if (explicit) {
    date = explicit;
    source = 'explizit';
  } else if (billingType) {
    const month = monthOf(billing);
    const derived = month ? isoMonth(month) : null;
    if (derived) {
      date = derived;
      source = 'abgeleitet:abrechnungsmonat';
    }
  }

  const diagnostics: DateDiagnostics = {
    explicitIssueDate: explicit,
    billingPeriod: billing,
    contractStart,
    contractEnd,
    serviceDate: dates?.serviceDate ?? null,
    otherDates: dates?.other ?? [],
    selectedDate: date,
    source,
    conflicts,
  };
  return {
    date,
    source,
    conflicts,
    severe: conflicts.some(
      (entry) =>
        entry.includes('Zukunft') ||
        entry.includes('weichen ab') ||
        entry.includes('Vertragsbeginn'),
    ),
    diagnostics,
  };
}
