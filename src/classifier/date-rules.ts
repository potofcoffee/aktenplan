import type { DateRule } from '../data/types.js';
import type { DocumentFacts } from './types.js';
import { monthOf } from './dates.js';
import { redactedFirmPlaceholder } from './ocr-evidence.js';

export interface DateRuleApplication {
  readonly ruleId: string;
  readonly date: string;
  readonly billingMonth: string;
  readonly origin: 'Archivdatum aus Abrechnungsmonat';
}

/** Datensparsame Begründung für Anwendung oder Ablehnung der Regel. */
export interface DateRuleEvaluation {
  readonly application: DateRuleApplication | null;
  readonly ruleId: string | null;
  readonly applied: boolean;
  readonly reason: string;
}

interface RuleContext {
  readonly rules: readonly DateRule[];
  readonly facts: DocumentFacts;
  readonly code: string;
  readonly canonicalDocumentType: string;
  readonly issuer: string | null;
  readonly aliases: Readonly<Record<string, string>>;
  readonly ocr: string | null;
  /** Nur echte Konflikte; verworfene Datumswerte mit anderer Rolle zählen nicht. */
  readonly conflicts: readonly string[];
  /** Ein Datumswert ist im OCR ausdrücklich als Ausstellungsdatum belegt. */
  readonly explicitIssueRole: boolean;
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

/** Rollen, die kein Abrechnungsmonat des Hauptdokuments sind. */
const excludedRole =
  /elstam|lieferdatum|geliefert am|übermittelt am|gültig bis|valid through|gültig ab|gueltig ab|gilt ab|gilt-ab|geboren|geburtsdatum|geburts|formularstand|druckdatum|importdatum|stammdaten|vertragsbeginn|versicherungsbeginn|eintritt|eintrittsdatum|rückrechnung|nachzahlung|kaufdatum|gekauft am|kassendatum|bon vom/iu;

const billingContext =
  /abrechnungszeitraum|abrechnungsmonat|abrechnungszeit|bezugszeitraum|gehaltsmitteilung|gehaltsabrechnung|lohnabrechnung|entgeltabrechnung|besoldungsmitteilung|abrechnung/iu;

const monthExpression = `(?:${Object.keys(monthNames).join('|')})\\s+\\d{4}|\\d{1,2}\\/\\d{4}|\\d{4}-\\d{2}`;
const headingLength = 400;
const contextWindow = 160;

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

/** Trennt den Ausstellernamen von Adresszusätzen, ohne freie Teilstringsuche. */
function issuerCandidates(value: string): readonly string[] {
  const lines = value
    .split(/[\r\n]+/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const addressLike =
    /\b(?:postfach|straße|str\.|weg|allee|platz|gasse|damm|ufer|c\/o|z\.?\s?h\.?\s?d\.?)\b/iu;
  const kept = [
    value,
    ...lines.flatMap((line) =>
      line
        .split(/[,;]+/u)
        .map((part) => part.trim())
        .filter(
          (part) =>
            part.length >= 3 &&
            !addressLike.test(part) &&
            !/\b\d{5}\s+\p{L}/u.test(part) &&
            !/\b\d+\s*$/u.test(part),
        ),
    ),
  ];
  return [...new Set(kept.map(normalizeName).filter(Boolean))];
}

function isoMonth(year: number, month: number): string | null {
  if (!Number.isInteger(year) || year < 1900 || year > 2200) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

function monthFromExpression(value: string): string | null {
  const named = /^([A-Za-zÄÖÜäöüß]+)\s+(\d{4})$/u.exec(value);
  if (named) return isoMonth(Number(named[2]), monthNames[named[1]!.toLocaleLowerCase('de')] ?? 0);
  const numeric = /^(\d{1,2})\/(\d{4})$/u.exec(value);
  if (numeric) return isoMonth(Number(numeric[2]), Number(numeric[1]));
  const iso = /^(\d{4})-(\d{2})$/u.exec(value);
  if (iso) return isoMonth(Number(iso[1]), Number(iso[2]));
  return null;
}

/**
 * Findet den eindeutigen Hauptmonat in der OCR-Überschrift. Zeilenwechsel und
 * dazwischenstehende Abrechnungsnummern werden überbrückt; Daten mit anderer
 * Rolle (etwa Gilt-ab, Rückrechnung oder Lieferdatum) werden ausgeschlossen.
 */
function monthsInOcr(ocr: string, headingOnly: boolean): readonly string[] {
  const text = ocr.replace(/\r?\n/gu, ' ').replace(/\s+/gu, ' ');
  const source = headingOnly ? text.slice(0, headingLength) : text;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${monthExpression})(?![\\p{L}\\p{N}])`, 'giu');
  const months = new Set<string>();
  for (const match of source.matchAll(pattern)) {
    const index = match.index ?? 0;
    const prefix = source.slice(Math.max(0, index - contextWindow), index);
    if (excludedRole.test(prefix)) continue;
    if (!billingContext.test(prefix)) continue;
    const month = monthFromExpression(match[1] ?? '');
    if (month) months.add(month);
  }
  return [...months];
}

function headingMonths(ocr: string): readonly string[] {
  return monthsInOcr(ocr, true);
}

function modelMonths(facts: DocumentFacts): readonly string[] {
  const months = new Set<string>();
  for (const source of [facts.referencePeriod, facts.dates?.billingPeriod ?? null]) {
    if (typeof source !== 'string' || source.trim() === '') continue;
    const parsed = monthOf(source);
    const month = parsed ? isoMonth(parsed.year, parsed.month) : null;
    if (month) months.add(month);
  }
  return [...months];
}

function issuerMatches(
  rule: DateRule,
  issuer: string,
  aliases: Readonly<Record<string, string>>,
): boolean {
  if (redactedFirmPlaceholder(issuer)) return false;
  const accepted = new Set<string>();
  for (const name of rule.korrespondenten) {
    accepted.add(normalizeName(name));
    const aliasTarget = aliases[name];
    if (aliasTarget) accepted.add(normalizeName(aliasTarget));
  }
  for (const [alias, target] of Object.entries(aliases))
    if ([...accepted].some((entry) => entry === normalizeName(target)))
      accepted.add(normalizeName(alias));
  const candidates = issuerCandidates(issuer);
  if (candidates.some((candidate) => accepted.has(candidate))) return true;
  // Der Aussteller kann einen Adresszusatz enthalten. Nur ein vollständiger,
  // an einer Wortgrenze beginnender Name zählt – keine freie Teilstringsuche.
  for (const name of accepted) {
    if (!name) continue;
    const pattern = new RegExp(
      `^${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\p{L}\\p{N}])`,
      'iu',
    );
    if (candidates.some((candidate) => pattern.test(candidate))) return true;
  }
  return false;
}

/**
 * Wendet eine konfigurierte Datumsregel an. Alle Kriterien müssen zutreffen; bei
 * Mehrdeutigkeit, echtem Datumskonflikt oder mehreren passenden Regeln wird
 * bewusst keine Ableitung vorgenommen und das Verhalten aus Issue #18 bleibt erhalten.
 */
export function evaluateDateRules(context: RuleContext): DateRuleEvaluation {
  const { rules, facts, code, canonicalDocumentType, aliases, ocr, conflicts, explicitIssueRole } =
    context;
  const reject = (reason: string): DateRuleEvaluation => ({
    application: null,
    ruleId: null,
    applied: false,
    reason,
  });
  if (rules.length === 0) return reject('Keine Datumsregel im aktiven Snapshot.');
  if (ocr === null || ocr.trim() === '')
    return reject('Kein OCR-Text für den Monatsbeleg vorhanden.');
  if (conflicts.length > 0)
    return reject('Die Datumsauflösung hat einen echten Konflikt; keine Ableitung.');
  const explicit = facts.issueDate ?? facts.dates?.explicitIssueDate ?? null;
  // Ein neutral im Text stehendes Altdatum ist kein belegtes Ausstellungsdatum.
  // Nur ein ausdrücklich als solches bezeichnetes Datum verdrängt die Archivregel.
  if (explicit !== null && explicit.trim() !== '' && explicitIssueRole)
    return reject('Ein belegtes Ausstellungsdatum hat Vorrang; keine Ableitung.');
  const issuer = context.issuer ?? facts.issuer ?? null;
  if (!issuer) return reject('Kein eindeutiger Aussteller im Dokument belegt.');
  const canonical = normalizeName(canonicalDocumentType);
  const matching = rules.filter(
    (rule) =>
      normalizeName(rule.dokumenttyp) === canonical &&
      rule.aktenzeichen === code &&
      issuerMatches(rule, issuer, aliases),
  );
  if (matching.length === 0)
    return reject('Keine Regel für Aktenzeichen, Dokumenttyp und Aussteller im Snapshot.');
  if (matching.length > 1) return reject('Mehrere Regeln passen; keine Ableitung.');

  const evidenced = headingMonths(ocr);
  if (evidenced.length === 0)
    return reject('Kein eindeutiger Abrechnungsmonat mit OCR-Beleg vorhanden.');
  if (evidenced.length > 1)
    return reject('Mehr unterschiedliche Abrechnungsmonate im OCR-Text; keine Ableitung.');
  // Ein zweiter belegter Monat kann auch erst nach dem Überschriftskopf stehen.
  if (monthsInOcr(ocr, false).length > 1)
    return reject('Mehr unterschiedliche Abrechnungsmonate im OCR-Text; keine Ableitung.');
  const proposed = modelMonths(facts);
  if (proposed.length > 1)
    return reject('Mehr unterschiedliche Abrechnungsmonate in den Fakten; keine Ableitung.');
  const proposedMonth = proposed[0];
  if (proposed.length === 1 && proposedMonth !== evidenced[0]) {
    // Eine abweichende Modellperiode ohne jeden OCR-Beleg ist fachfremdes
    // Bestandsdatum; sie verdrängt nicht den eindeutig belegten Hauptmonat.
    if (proposedMonth && monthsInOcr(ocr, false).includes(proposedMonth))
      return reject('Der Abrechnungsmonat im OCR-Text weicht von den Fakten ab.');
  }
  const billingMonth = evidenced[0]!;
  if (!billingContext.test(ocr)) return reject('Kein Abrechnungskontext im OCR-Text belegt.');

  const [year, month] = billingMonth.split('-').map(Number) as [number, number];
  const date = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
  const ruleId = matching[0]!.id;
  return {
    application: {
      ruleId,
      date,
      billingMonth,
      origin: 'Archivdatum aus Abrechnungsmonat',
    },
    ruleId,
    applied: true,
    reason: `Regel ${ruleId} angewendet: eindeutiger Abrechnungsmonat mit OCR-Beleg.`,
  };
}

export function applyDateRules(context: RuleContext): DateRuleApplication | null {
  return evaluateDateRules(context).application;
}
