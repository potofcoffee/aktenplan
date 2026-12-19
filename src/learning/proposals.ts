import type { ClassificationResult, DocumentFacts } from '../classifier/types.js';
import type { PlanSnapshot } from '../data/types.js';
import {
  isSpecificTerm,
  isLikelyPersonalName,
  normalizeDocumentText,
  normalizeTerm,
  termOccursInDocument,
} from './normalize.js';
import type { LearningContext, LearningProposal } from './types.js';

interface RawTerm {
  readonly label: string;
  readonly source: string;
}

/** Bekannte Begriffe: explizite Stichwörter, alle Positionstitel und Dokumenttyp-Bezeichnungen. */
export function knownTerms(snapshot: PlanSnapshot): Set<string> {
  const known = new Set<string>();
  for (const term of snapshot.keywords.keys()) known.add(normalizeTerm(term));
  for (const node of snapshot.nodes) known.add(normalizeTerm(node.title));
  for (const type of snapshot.metadata.documentTypes) {
    known.add(normalizeTerm(type.name));
    for (const synonym of type.synonyms) known.add(normalizeTerm(synonym));
  }
  return known;
}

function cleanLabel(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 80);
}

function factTermsFromFacts(facts: DocumentFacts): RawTerm[] {
  const values: RawTerm[] = [];
  const push = (label: string | null | undefined, source: string): void => {
    if (typeof label === 'string' && label.trim())
      values.push({ label: cleanLabel(label), source });
  };
  for (const term of facts.searchTerms) push(term, 'fakten:suchbegriff');
  for (const term of facts.abstractTerms ?? []) push(term, 'fakten:abstrakt');
  for (const term of facts.concreteTerms ?? []) push(term, 'fakten:konkret');
  for (const term of facts.documentTypeSynonyms ?? []) push(term, 'fakten:typsynonym');
  for (const term of facts.objects) push(term, 'fakten:objekt');
  for (const term of facts.subjects) push(term, 'fakten:betreff');
  for (const term of facts.secondaryInformation ?? []) push(term, 'fakten:nebeninformation');
  if (facts.mainConcern.length <= 80) push(facts.mainConcern, 'fakten:hauptanliegen');
  push(facts.preciseDocumentType, 'fakten:typ');
  return values;
}

function factTerms(result: ClassificationResult): RawTerm[] {
  return result.kind === 'classified' ? factTermsFromFacts(result.facts) : [];
}

/**
 * Fachliche Stütze des Aktenzeichens ohne den vorgeschlagenen Begriff. Die reine
 * Hierarchie zählt hier ausdrücklich als Stütze: genau dann fehlen oft Stichwörter.
 */
function independentSupport(result: ClassificationResult): boolean {
  if (result.kind !== 'classified') return false;
  // Unsichere Rückfälle und Auffangpositionen sind keine qualifizierten Lernbelege.
  if (result.fallback?.used || result.uncertain) return false;
  if (result.candidates.length === 0) return false;
  const candidate = result.candidates.find((entry) => entry.code === result.code);
  if (!candidate) return false;
  const parts = candidate.evidenceParts;
  if (!parts) return false;
  // Nur die ausdrücklich gewählte hierarchische Position zählt als unabhängige
  // Stütze. Suchbegriff, Dokumentart und Objektbezug können denselben Modellbegriff
  // enthalten und werden daher nicht als unabhängige Bestätigung addiert.
  return parts.hierarchy > 0;
}

/**
 * Erzeugt Vorschläge ausschließlich aus bereits vorhandenen Fakten, Kandidaten und
 * Snapshot-Daten. Es gibt keinen zusätzlichen Modellaufruf und keinen Zugriff auf
 * personenbezogene Freitexte über die lokale Belegprüfung hinaus.
 */
export function buildLearningProposals(context: LearningContext): LearningProposal[] {
  const { result, snapshot, input, trace } = context;
  if (result.kind === 'technical_error') return [];
  const selectedCode =
    result.kind === 'classified' ? result.code : (trace?.selection?.offered[0]?.code ?? null);
  const known = knownTerms(snapshot);
  const document = normalizeDocumentText(input.content);
  const proposals: LearningProposal[] = [];
  const grouped = new Map<string, { label: string; sources: Set<string> }>();

  const observedFacts =
    result.kind === 'classified'
      ? factTerms(result)
      : trace?.facts
        ? factTermsFromFacts(trace.facts)
        : [];
  for (const raw of observedFacts) {
    const normalized = normalizeTerm(raw.label);
    if (
      isLikelyPersonalName(raw.label) ||
      !isSpecificTerm(normalized, context.personNames) ||
      known.has(normalized)
    )
      continue;
    const entry = grouped.get(normalized) ?? { label: raw.label, sources: new Set<string>() };
    entry.sources.add(raw.source);
    grouped.set(normalized, entry);
  }

  // Modell-Synonyme allein sind kein Beleg; sie erscheinen hier nur zusammen mit
  // einem Dokumentbeleg und werden entsprechend ausgezeichnet.
  for (const [normalized, entry] of grouped) {
    const inDocument = termOccursInDocument(normalized, document);
    if (!inDocument) continue;
    const sources = [...entry.sources].sort(germanCompareStrings);
    if (!selectedCode) continue;
    proposals.push({
      kind: 'stichwort',
      term: entry.label,
      normalized,
      targetCode: selectedCode,
      parentCode: null,
      sources,
      rationale:
        result.kind === 'classified'
          ? result.fallback?.used || result.uncertain
            ? 'Im Dokument belegt; fachlicher Rückfall oder unsichere Zuordnung – nicht als qualifizierter Lernbeleg gezählt.'
            : 'Im Dokument belegt; fachliche Zuordnung ohne dieses Stichwort gestützt.'
          : 'Im Dokument belegt; Klassifikation unsicher, Ziel-Aktenzeichen muss manuell geprüft werden.',
      byModel: true,
      inDocument,
      independent:
        result.kind === 'classified' &&
        !result.fallback?.used &&
        !result.uncertain &&
        independentSupport(result),
    });
  }

  if (result.kind === 'review' && selectedCode && trace?.facts) {
    for (const object of trace.facts.objects) {
      const label = cleanLabel(object);
      const normalized = normalizeTerm(label);
      if (
        !label ||
        known.has(normalized) ||
        isLikelyPersonalName(label) ||
        !isSpecificTerm(normalized, context.personNames) ||
        !termOccursInDocument(normalized, document)
      )
        continue;
      proposals.push({
        kind: 'neue_position',
        term: label,
        normalized,
        targetCode: '',
        parentCode: selectedCode,
        sources: ['fakten:objekt'],
        rationale:
          'Konkreter Objektbezug im Dokument; neue Position und Eltern-Aktenzeichen manuell prüfen.',
        byModel: true,
        inDocument: true,
        independent: false,
      });
    }
  }

  // Konkurrierende Positionen: nur Hinweise, niemals automatisch.
  if (result.kind === 'classified' && result.candidates.length > 1) {
    const alternatives = result.candidates
      .filter((candidate) => candidate.code !== result.code)
      .slice(0, 2);
    for (const alternative of alternatives) {
      const normalized = normalizeTerm(`abgrenzung ${alternative.code}`);
      proposals.push({
        kind: 'hinweis',
        term: `Abgrenzung zu ${alternative.code}`,
        normalized,
        targetCode: result.code,
        parentCode: null,
        sources: ['auswahl:konkurrierende-position'],
        rationale: 'Konkurrierende Position: Abgrenzung im classification_hint manuell prüfen.',
        byModel: true,
        inDocument: false,
        independent: false,
      });
    }
  }

  // Lücken: Vorschläge ohne erfundenes Aktenzeichen, ausschließlich manuell.
  for (const label of trace?.suggestedPositions?.invalid ?? []) {
    const normalized = normalizeTerm(label);
    if (!isSpecificTerm(normalized, context.personNames) || known.has(normalized)) continue;
    proposals.push({
      kind: 'neue_position',
      term: cleanLabel(label),
      normalized,
      targetCode: '',
      parentCode: result.kind === 'classified' ? result.code : null,
      sources: ['modell:neue-position'],
      rationale: 'Neue Position ohne gültiges Aktenzeichen; manuelle Vergabe erforderlich.',
      byModel: true,
      inDocument: termOccursInDocument(normalized, document),
      independent: false,
    });
  }

  return proposals;
}

function germanCompareStrings(a: string, b: string): number {
  return new Intl.Collator('de-DE', { sensitivity: 'base', numeric: true }).compare(a, b);
}
