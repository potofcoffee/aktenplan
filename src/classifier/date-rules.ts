import type { DateRule } from '../data/types.js';
import type { DocumentFacts } from './types.js';
import { monthOf } from './dates.js';

export interface DateRuleApplication {
  readonly ruleId: string;
  readonly date: string;
  readonly billingMonth: string;
  readonly origin: 'Archivdatum aus Abrechnungsmonat';
}

interface RuleContext {
  readonly rules: readonly DateRule[];
  readonly facts: DocumentFacts;
  readonly code: string;
  readonly canonicalDocumentType: string;
  readonly issuer: string | null;
  readonly aliases: Readonly<Record<string, string>>;
  readonly ocr: string | null;
  /** Konflikte der regulären Datumsauflösung; bei Konflikt keine Ableitung. */
  readonly conflicts: readonly string[];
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

const excludedRole =
  /elstam|lieferdatum|geliefert am|übermittelt am|gültig bis|valid through|geboren|geburtsdatum|geburts|formularstand|druckdatum|importdatum|stammdaten|vertragsbeginn|versicherungsbeginn/iu;

const billingContext =
  /abrechnungszeitraum|abrechnungsmonat|abrechnungszeit|bezugszeitraum|gehaltsmitteilung|gehaltsabrechnung|lohnabrechnung|entgeltabrechnung|besoldungsmitteilung|abrechnung/iu;

/**
 * Normalisiert vollständige Namen und konfigurierte Aliase für den Ausstellerabgleich.
 * Eine bloße Erwähnung im OCR-Text wird bewusst nicht als Aussteller gewertet.
 */
function normalizeName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLocaleLowerCase('de')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function isoMonth(year: number, month: number): string | null {
  if (!Number.isInteger(year) || year < 1900 || year > 2200) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/** Findet Abrechnungsmonate ausschließlich mit OCR-Beleg und Abrechnungskontext. */
function monthsInOcr(ocr: string): readonly string[] {
  const months = new Set<string>();
  const names = Object.keys(monthNames).join('|');
  const pattern = new RegExp(
    `(abrechnungszeitraum|abrechnungsmonat|abrechnungszeit|bezugszeitraum|gehaltsmitteilung|gehaltsabrechnung|lohnabrechnung|entgeltabrechnung|besoldungsmitteilung|abrechnung)[^\\n.]{0,80}?((?:${names})\\s+(\\d{4})|(\\d{1,2})\\/(\\d{4})|(\\d{4})-(\\d{2}))`,
    'giu',
  );
  for (const match of ocr.matchAll(pattern)) {
    const prefix = match[1] ?? '';
    if (excludedRole.test(prefix)) continue;
    const value = (match[2] ?? '').trim();
    const named = /^([A-Za-zÄÖÜäöüß]+)\s+(\d{4})$/u.exec(value);
    let month: string | null = null;
    if (named) {
      const key = named[1]!.toLocaleLowerCase('de');
      month = isoMonth(Number(named[2]), monthNames[key] ?? 0);
    } else {
      const numeric = /^(\d{1,2})\/(\d{4})$/u.exec(value);
      const iso = /^(\d{4})-(\d{2})$/u.exec(value);
      if (numeric) month = isoMonth(Number(numeric[2]), Number(numeric[1]));
      else if (iso) month = isoMonth(Number(iso[1]), Number(iso[2]));
    }
    if (month) months.add(month);
  }
  return [...months];
}

function issuerMatches(
  rule: DateRule,
  issuer: string,
  aliases: Readonly<Record<string, string>>,
): boolean {
  const actual = normalizeName(issuer);
  if (!actual) return false;
  const accepted = new Set<string>();
  for (const name of rule.korrespondenten) {
    accepted.add(normalizeName(name));
    const aliasTarget = aliases[name];
    if (aliasTarget) accepted.add(normalizeName(aliasTarget));
  }
  for (const [alias, target] of Object.entries(aliases))
    if ([...accepted].some((entry) => entry === normalizeName(target)))
      accepted.add(normalizeName(alias));
  return accepted.has(actual);
}

/**
 * Wendet eine konfigurierte Datumsregel an. Alle Kriterien müssen zutreffen; bei
 * Mehrdeutigkeit, Datumskonflikt oder mehreren passenden Regeln wird bewusst
 * keine Ableitung vorgenommen und das Verhalten aus Issue #18 bleibt erhalten.
 */
export function applyDateRules(context: RuleContext): DateRuleApplication | null {
  const { rules, facts, code, canonicalDocumentType, aliases, ocr, conflicts } = context;
  if (rules.length === 0 || ocr === null || conflicts.length > 0) return null;
  const explicit = facts.issueDate ?? facts.dates?.explicitIssueDate ?? null;
  if (explicit !== null && explicit.trim() !== '') return null;
  const issuer = context.issuer ?? facts.issuer ?? null;
  if (!issuer) return null;
  const canonical = normalizeName(canonicalDocumentType);
  const matching = rules.filter(
    (rule) =>
      normalizeName(rule.dokumenttyp) === canonical &&
      rule.aktenzeichen === code &&
      issuerMatches(rule, issuer, aliases),
  );
  if (matching.length !== 1) return null;

  const sources = [facts.referencePeriod ?? null, facts.dates?.billingPeriod ?? null].filter(
    (value): value is string => typeof value === 'string' && value.trim() !== '',
  );
  const months = new Set<string>();
  for (const source of sources) {
    const month = monthOf(source);
    const iso = month ? isoMonth(month.year, month.month) : null;
    if (iso) months.add(iso);
  }
  if (months.size !== 1) return null;
  const billingMonth = [...months][0]!;
  const evidenced = monthsInOcr(ocr);
  if (evidenced.length !== 1 || evidenced[0] !== billingMonth) return null;
  if (billingContext.test(ocr) === false) return null;

  const [year, month] = billingMonth.split('-').map(Number) as [number, number];
  const date = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
  return {
    ruleId: matching[0]!.id,
    date,
    billingMonth,
    origin: 'Archivdatum aus Abrechnungsmonat',
  };
}
