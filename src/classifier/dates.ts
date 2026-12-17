import type { DateDiagnostics, DocumentDateSource, DocumentFacts } from './types.js';
import {
  dateOccurrencesInOcr,
  dateRoleInOcr,
  hasIssueDateRoleInOcr,
  ocrIllegible,
  type DateOccurrence,
} from './ocr-evidence.js';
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

export function monthOf(value: string | null | undefined): Month | null {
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

interface DateCandidate {
  readonly date: string;
  readonly source: DocumentDateSource;
  readonly label: string;
  readonly issueRole: boolean;
  readonly reason: string;
}

type OcrDateRole = 'belegt' | 'ausgeschlossen' | 'unbelegt';

export interface DateResolution {
  readonly date: string | null;
  readonly source: DocumentDateSource;
  readonly conflicts: readonly string[];
  /** Nur echte Konflikte; verworfene Rollen angaben blockieren keine Datumsregel. */
  readonly blockingConflicts: readonly string[];
  /** Nur Monat und Jahr bekannt; ein Tag würde erfunden. */
  readonly incomplete: boolean;
  /** Kein gesicherter Datumswert – die Klassifikation bleibt mit Prüfhinweis nutzbar. */
  readonly uncertain: boolean;
  /** Fachlicher Grund des Prüfbedarfs, ohne Datumswerte oder Namen. */
  readonly rejectionReason: string | null;
  readonly selectionReason: string;
  readonly discardedCandidates: readonly string[];
  readonly diagnostics: DateDiagnostics;
}

/**
 * Bestimmt das Dokumentdatum ausschließlich aus belegten Angaben. Bei nur bekanntem
 * Monat/Jahr wird kein Tag erfunden. Ein ungesichertes Datum wird nicht abgelehnt,
 * sondern als unsicher ausgewiesen, damit die fachliche Klassifikation erhalten bleibt.
 */
export function resolveDocumentDate(
  facts: DocumentFacts,
  today: string,
  ocr: string | null = null,
): DateResolution {
  const dates = facts.dates ?? null;
  const ocrChecked = ocr !== null;
  const illegible = ocrChecked && ocrIllegible(ocr ?? '');
  const conflicts: string[] = [];
  const roleConflicts: string[] = [];
  const discarded: string[] = [];
  const accepted: DateCandidate[] = [];
  const explicit = iso(facts.issueDate ?? '');
  const billing = facts.referencePeriod ?? dates?.billingPeriod ?? null;
  const billingType =
    /abrechnung|gehalt|entgelt|bezüge|lohn|vergütung|besoldung|rechnung|mitteilung/iu.test(
      `${facts.documentType} ${facts.mainConcern}`,
    );
  const contractStart = iso(dates?.contractStart ?? null);
  const contractEnd = iso(dates?.contractEnd ?? null);
  if (contractStart && contractEnd && contractStart > contractEnd)
    conflicts.push('Vertragsbeginn liegt nach Vertragsende.');

  const addExplicitCandidate = (raw: string | null | undefined, discardLabel: string): void => {
    if (raw === null || raw === undefined || raw === '') return;
    const value = iso(raw);
    if (!value) {
      discarded.push(`${discardLabel}: ungültiger Kalendertag`);
      return;
    }
    if (today && value > today) {
      conflicts.push('Ausstellungsdatum liegt in der Zukunft.');
      discarded.push(`${discardLabel}: Zukunftsdatum`);
      return;
    }
    if (ocrChecked) {
      if (illegible) {
        roleConflicts.push('Datumsangabe im OCR-Text unleserlich.');
        discarded.push(`${discardLabel}: OCR unleserlich`);
        return;
      }
      const role: OcrDateRole = dateRoleInOcr(ocr ?? '', value);
      if (role === 'unbelegt') {
        roleConflicts.push('Explizites Ausstellungsdatum im OCR-Text nicht belegt.');
        discarded.push(`${discardLabel}: kein OCR-Beleg`);
        return;
      }
      if (role === 'ausgeschlossen') {
        roleConflicts.push('Ausstellungsdatum hat im OCR-Text eine andere Rolle.');
        discarded.push(`${discardLabel}: andere Rolle`);
        return;
      }
    }
    accepted.push({
      date: value,
      source: 'explizit',
      label: discardLabel,
      issueRole: ocrChecked && hasIssueDateRoleInOcr(ocr ?? '', value),
      reason: ocrChecked
        ? 'Ausstellungsdatum mit OCR-Beleg und passender Rolle.'
        : 'Ausdrücklich als Ausstellungsdatum übermittelt (OCR nicht geprüft).',
    });
  };

  addExplicitCandidate(facts.issueDate, 'Explizites Ausstellungsdatum');
  addExplicitCandidate(dates?.explicitIssueDate, 'Strukturiertes Ausstellungsdatum');

  let unresolved = false;
  let chosen: DateCandidate | null = null;
  const distinct = (values: readonly DateCandidate[]): string[] => [
    ...new Set(values.map((candidate) => candidate.date)),
  ];
  const preferred = accepted.filter((candidate) => candidate.issueRole);
  if (preferred.length) {
    if (distinct(preferred).length === 1) chosen = preferred[0] ?? null;
    else {
      unresolved = true;
      conflicts.push('Mehrere belegte Ausstellungsdaten sind gleichrangig und ungeklärt.');
      discarded.push('Gleichrangige Ausstellungsdaten ohne Klärung');
    }
  } else if (accepted.length) {
    if (distinct(accepted).length === 1) chosen = accepted[0] ?? null;
    else {
      unresolved = true;
      conflicts.push('Mehrere Ausstellungsdaten ohne Rollenbeleg sind ungeklärt.');
      discarded.push('Ausstellungsdaten ohne Rollenbeleg');
    }
  }

  if (!chosen && !unresolved && !illegible && billingType) {
    const billingDate = fullDateOf(billing);
    if (!billingDate) {
      if (!monthOf(billing)) discarded.push('Abrechnungszeitraum ohne vollständiges Datum');
    } else {
      const role: OcrDateRole = ocrChecked ? dateRoleInOcr(ocr ?? '', billingDate) : 'belegt';
      if (role === 'belegt') {
        chosen = {
          date: billingDate,
          source: 'abgeleitet:abrechnungszeitraum',
          label: 'Abrechnungstag',
          issueRole: false,
          reason: 'Belegter Kalendertag des Abrechnungszeitraums abgeleitet.',
        };
      } else {
        roleConflicts.push('Abrechnungsdatum im OCR-Text nicht als Dokumentdatum belegt.');
        discarded.push('Abrechnungstag: andere Rolle oder kein Beleg');
      }
    }
  }

  const incomplete = !chosen && Boolean(monthOf(billing)) && billingType;
  const allConflicts = [...conflicts, ...roleConflicts];
  const date = chosen?.date ?? null;
  const source: DocumentDateSource = chosen?.source ?? 'fehlt';
  const uncertain = !chosen || unresolved;
  let rejectionReason: string | null = null;
  if (unresolved)
    rejectionReason =
      'Mehrere gleichrangige Ausstellungsdaten sind ungeklärt; fachliche Prüfung erforderlich.';
  else if (incomplete)
    rejectionReason =
      'Für den Bezugszeitraum ist nur Monat und Jahr bekannt; ein Dokumentdatum würde erfunden.';
  else if (discarded.some((entry) => entry.includes('ungültiger Kalendertag')))
    rejectionReason =
      'Die übermittelten Datumsangaben sind ungültig; fachliche Prüfung erforderlich.';
  else if (roleConflicts.length)
    rejectionReason =
      'Das übermittelte Ausstellungsdatum ist im Dokument nicht als solches belegt; fachliche Prüfung erforderlich.';
  else if (!chosen)
    rejectionReason = 'Ein belegtes Dokumentdatum fehlt; fachliche Prüfung erforderlich.';

  const occurrences: readonly DateOccurrence[] =
    chosen && ocrChecked ? dateOccurrencesInOcr(ocr ?? '', chosen.date) : [];
  const selectionReason =
    chosen?.reason ??
    (unresolved
      ? 'Kein eindeutiger Datumswert; kein Datum übernommen.'
      : incomplete
        ? 'Nur Monat und Jahr bekannt; kein Tag erfunden.'
        : 'Kein belegter Datumswert vorhanden.');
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
    validThrough: iso(dates?.validThrough ?? null),
    deliveryDate: iso(dates?.deliveryDate ?? null),
    otherDates: dates?.other ?? [],
    selectedDate: date,
    source,
    conflicts: allConflicts,
    ocrEvidence: chosen
      ? ocrChecked
        ? chosen.source === 'explizit'
          ? 'explizit'
          : 'abrechnungszeitraum'
        : 'nicht_geprueft'
      : 'fehlt',
    roleConflicts,
    selectedRole: chosen
      ? chosen.source === 'explizit'
        ? 'ausstellungsdatum'
        : 'abrechnungstag'
      : 'fehlt',
    ruleId: null,
    ruleApplied: false,
    ruleReason: null,
    billingMonth: null,
    dateOrigin: null,
    selectionReason:
      chosen && occurrences.some((entry) => entry.issueRole)
        ? `${selectionReason} Rollenbeleg im OCR-Text.`
        : selectionReason,
    discardedCandidates: discarded,
    reviewRequired: uncertain,
    reviewReason: rejectionReason,
  };
  return {
    date,
    source,
    conflicts: allConflicts,
    blockingConflicts: conflicts,
    incomplete,
    uncertain,
    rejectionReason,
    selectionReason: diagnostics.selectionReason,
    discardedCandidates: discarded,
    diagnostics,
  };
}
