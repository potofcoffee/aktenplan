/**
 * Deterministische Erkennung privater Auslagen- und Erstattungsnachweise.
 *
 * Die fachliche Konvention kommt ausschließlich aus dem aktiven Snapshot
 * (Zuordnungshinweise) und der geschützten Personenkonfiguration. Es gibt keine
 * fest verdrahteten Aktenzeichen, Personennamen, Organisationen oder Dokument-IDs.
 */

import type { PlanSnapshot } from '../data/types.js';
import { normalizeOcr, ocrTokens } from './ocr-evidence.js';
import type { ClassifierOptions, DocumentFacts } from './types.js';

const formPattern =
  /buchungsbeleg|buchungsbestätigung|buchungsschein|auszahlungsbeleg|auslagenbeleg|erstattungsbeleg|kostenerstattung|aufwandsentschädigung/iu;
const expensePattern = /ausgabe|auslagen|auszahl|erstatt|aufwand|ersatz/iu;
const settledPattern =
  /abgewickelt|abgeschlossen|erledigt|ausgezahlt|erstattet|überwiesen|beglichen|bezahlt/iu;
const openPattern = /offen|noch nicht|beantragt|antrag|geprüft werden/iu;
const applicationPattern =
  /erstattungsantrag|kostenantrag|reisekostenantrag|antrag\s+auf\s+(?:kosten|aufwands)?erstattung/iu;
const payoutRolePattern =
  /auszahlung|ausgezahlt|erstattung|erstattet|zahlungsempfänger|begünstigt|empfänger|zahlbar\s+an|an\s/iu;
// Die reale Konvention lautet „Private/Persönliche Nachweise … Erstattung“;
// allgemeine Zahlungs- oder Bankhinweise genügen nicht.
const hintPattern =
  /(?:private|persönliche)\s+nachweise[^\n]{0,200}(?:erstatt|auslagen|ausgelegte)/iu;

const genericRoles = new Set([
  'arztpraxis',
  'ärztliche praxis',
  'arzt',
  'praxis',
  'klinik',
  'krankenhaus',
  'medizinische einrichtung',
  'medizinisches zentrum',
  'mietfahrzeugvermieter',
  'mietwagenvermieter',
  'autovermietung',
  'vermieter',
  'vermieterin',
  'fahrschule',
  'handwerker',
  'dienstleister',
  'behörde',
  'amt',
  'institution',
  'organisation',
  'einrichtung',
  'firma',
  'unternehmen',
  'kunde',
  'empfänger',
  'adressat',
  'antragsteller',
  'patient',
  'versicherter',
]);

/** Generische Rollenbezeichnungen sind keine belegten Korrespondenten. */
export function isGenericCorrespondentRole(value: string | null | undefined): boolean {
  if (!value) return false;
  const normalized = normalizeOcr(value.replace(/\[[^\]]{1,60}\]/gu, ' '));
  if (!normalized || normalized.length < 4) return true;
  const parts = normalized
    .split(/\s+(?:oder|bzw\.?|sowie|und|,|;)\s+/u)
    .map((part) => part.replace(/^(?:die|der|das|eine|ein|als)\s+/u, '').trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((part) => genericRoles.has(part));
}

/** Positionen, deren Snapshot-Hinweis die Archivkonvention für Erstattungen beschreibt. */
export function refundHintCodes(snapshot: PlanSnapshot): readonly string[] {
  return snapshot.nodes
    .filter((node) => hintPattern.test(node.classificationHint ?? ''))
    .map((node) => node.code);
}

interface NameMatch {
  readonly tokens: readonly string[];
  readonly key: string;
}

function nameMatch(value: string): NameMatch | null {
  const tokens = ocrTokens(value).filter((token) => /^[\p{L}]/u.test(token));
  if (tokens.length < 2) return null;
  return { tokens, key: [...tokens].sort().join(' ') };
}

function configuredMembers(options: ClassifierOptions): readonly NameMatch[] {
  const values = [
    ...options.archiveMembers,
    ...Object.keys(options.aliases),
    ...Object.values(options.aliases),
    ...(options.personIdentities ?? []).flatMap((identity) => [
      identity.display,
      ...identity.names,
    ]),
  ];
  const seen = new Set<string>();
  const matches: NameMatch[] = [];
  for (const value of values) {
    const match = nameMatch(value);
    if (!match || seen.has(match.key)) continue;
    seen.add(match.key);
    matches.push(match);
  }
  return matches;
}

function indexOfName(text: string, match: NameMatch): number {
  for (const ordered of [match.tokens, [...match.tokens].reverse()]) {
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}])${ordered.map((token) => token.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('\\s+')}(?![\\p{L}\\p{N}])`,
      'iu',
    );
    const found = pattern.exec(text);
    if (found) return found.index;
  }
  return -1;
}

/** Der Name muss im OCR-Text in einer Auszahlungs- oder Erstattungsrolle stehen. */
function payoutToConfiguredMember(
  facts: DocumentFacts,
  ocr: string,
  options: ClassifierOptions,
): string | null {
  const normalized = normalizeOcr(ocr);
  const mentioned = [
    facts.recipient,
    facts.counterparty,
    ...(facts.affectedPersons ?? []),
    ...(facts.subjects ?? []),
    ...(facts.additionalInformation ?? []),
    ...(facts.secondaryInformation ?? []),
  ]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .join(' ');
  const mentionedNormalized = normalizeOcr(mentioned);
  for (const member of configuredMembers(options)) {
    if (indexOfName(mentionedNormalized, member) < 0) continue;
    const index = indexOfName(normalized, member);
    if (index < 0) continue;
    const prefix = normalized.slice(Math.max(0, index - 60), index);
    if (payoutRolePattern.test(prefix)) return member.key;
  }
  return null;
}

function factText(facts: DocumentFacts): string {
  return [
    facts.mainConcern,
    facts.documentType,
    facts.preciseDocumentType ?? '',
    ...(facts.documentTypeSynonyms ?? []),
    ...(facts.abstractTerms ?? []),
    ...(facts.concreteTerms ?? []),
    ...(facts.additionalInformation ?? []),
    ...(facts.secondaryInformation ?? []),
    ...(facts.searchTerms ?? []),
  ]
    .filter(Boolean)
    .join(' ');
}

export interface RefundEvidence {
  /** Private Erstattung mit belegter Auszahlung an ein konfiguriertes Archivmitglied. */
  readonly detected: boolean;
  /** Abwicklung ist belegt; ein Antrag allein ist es nicht. */
  readonly settled: boolean;
  /** Ein tatsächlicher Erstattungsantrag liegt vor. */
  readonly application: boolean;
  /** Datensparsame Kennung der auszahlenden Konvention (kein Personenname). */
  readonly payoutKey: string | null;
  /** Aktenzeichen mit passendem Snapshot-Hinweis. */
  readonly hintCodes: readonly string[];
  /** Kaufgegenstand aus einem beigefügten Beleg, nur bei ausdrücklichem Beleg. */
  readonly purchaseSubject: string | null;
  /** Kaufdatum des Anhangs, getrennt vom Belegdatum. */
  readonly receiptDate: string | null;
  /** Kurzer, datensparsame Grund für die Erkennung oder Ablehnung. */
  readonly reason: string;
}

const noEvidence = (reason: string, hintCodes: readonly string[]): RefundEvidence => ({
  detected: false,
  settled: false,
  application: false,
  payoutKey: null,
  hintCodes,
  purchaseSubject: null,
  receiptDate: null,
  reason,
});

/**
 * Erkennt die Archivkonvention „persönlicher Erstattungsnachweis“ nur aus
 * Fakten, OCR-Beleg, Snapshot-Hinweisen und geschützter Konfiguration.
 */
export function detectRefundEvidence(
  facts: DocumentFacts,
  ocr: string,
  options: ClassifierOptions,
  snapshot: PlanSnapshot,
): RefundEvidence {
  const hintCodes = refundHintCodes(snapshot);
  const text = `${factText(facts)} ${normalizeOcr(ocr)}`;
  // Ein Buchungsbeleg Ausgabe dokumentiert die Abwicklung; ein Antrag allein nicht.
  const payoutSettled = /auszahlung|ausgezahlt|erstattung|erstattet/iu.test(text);
  const settled =
    (settledPattern.test(text) || (payoutSettled && !applicationPattern.test(text))) &&
    !openPattern.test(text);
  const application = applicationPattern.test(text);
  const purchaseMatch =
    /(?:kaufgegenstand|artikel|ware)\s*[:\-]?\s*([\p{L}\d][^\n.,;:]{0,60})/iu.exec(ocr);
  const purchaseSubject = purchaseMatch?.[1]?.trim().slice(0, 80) || null;
  const receiptMatch = /kaufdatum\s*[:\-]?\s*(\d{1,2})\.(\d{1,2})\.(\d{4})/iu.exec(ocr);
  const receiptDate = receiptMatch
    ? `${receiptMatch[3]}-${receiptMatch[2]!.padStart(2, '0')}-${receiptMatch[1]!.padStart(2, '0')}`
    : null;
  if (!formPattern.test(text) || !expensePattern.test(text))
    return noEvidence(
      'Kein belegter Buchungsbeleg mit Ausgaben- oder Erstattungsfunktion.',
      hintCodes,
    );
  if (facts.privateContext !== true)
    return noEvidence('Kein privater Archivkontext für einen Erstattungsnachweis.', hintCodes);
  if (!hintCodes.length)
    return noEvidence('Keine Erstattungsposition mit Fachhinweis im aktiven Snapshot.', hintCodes);
  const payoutKey = payoutToConfiguredMember(facts, ocr, options);
  if (!payoutKey)
    return noEvidence(
      'Keine Auszahlung an eine eindeutig identifizierte Archivperson belegt.',
      hintCodes,
    );
  return {
    detected: true,
    settled,
    application,
    payoutKey,
    hintCodes,
    purchaseSubject,
    receiptDate,
    reason:
      'Buchungsbeleg mit Ausgaben- und Erstattungsfunktion und belegter privater Auszahlung an eine Archivperson.',
  };
}
