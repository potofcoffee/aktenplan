import type { PlanService } from '../data/index.js';
import type { PlanNode } from '../data/types.js';
import type { RefundEvidence } from './refunds.js';
import type {
  ClassificationCandidate,
  ClassificationTrace,
  DiagnosticCandidate,
  DocumentFacts,
  EvidenceBreakdown,
  EvidenceSource,
  SearchOrigin,
} from './types.js';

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
  'nach',
  'als',
  'ist',
  'sind',
  'war',
  'wurde',
  'auch',
  'nicht',
  'ohne',
]);

/**
 * Synonymgruppen ab vier Einträgen gelten als allgemeine Wortbestandteile. Ein solcher
 * Bestandteil (etwa Kfz/Fahrzeug/Auto) darf nur einmal stark gewichtet werden.
 */
const synonymGroups: readonly (readonly string[])[] = [
  [
    'gehaltsmitteilung',
    'entgeltabrechnung',
    'lohnabrechnung',
    'bezugsabrechnung',
    'gehaltsabrechnung',
  ],
  ['gehalt', 'entgelt', 'bezüge', 'lohn', 'vergütung', 'besoldung'],
  ['befundbericht', 'ärztlicherbefund', 'medizinischerbefund', 'befund', 'arztbericht'],
  ['gesundheitsunterlagen', 'medizinischeunterlagen', 'krankengeschichte'],
  ['mietfahrzeug', 'mietwagen', 'leihfahrzeug', 'transporter'],
  ['mietvertrag', 'leihvertrag'],
  ['fahrzeug', 'kraftfahrzeug', 'kfz', 'auto'],
  ['leasingvertrag', 'fahrzeugleasing'],
];
const genericGroups = synonymGroups.filter((group) => group.length >= 4);

const normalize = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLocaleLowerCase('de')
    .trim();

function tokenize(value: string): string[] {
  return normalize(value)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((part) => part.length >= 2 && !stopwords.has(part));
}

function stem(token: string): string {
  if (token.length > 5) {
    for (const suffix of ['ungen', 'er', 'en', 'es', 'e', 'n', 's'])
      if (token.endsWith(suffix) && token.length - suffix.length >= 4)
        return token.slice(0, -suffix.length);
  }
  return token;
}

interface WordMatch {
  readonly strong: boolean;
  /** Identifiziert das allgemeine Synonymkonzept zusammen mit dem Faktenwort. */
  readonly genericKey: string | null;
}

/** Wortgrenzenbasierte Übereinstimmung ohne Teilzeichenketten-Treffer. */
function wordMatch(left: string, right: string): WordMatch | null {
  if (left === right) return { strong: true, genericKey: null };
  if (stem(left) === stem(right)) return { strong: true, genericKey: null };
  const synonymIndex = synonymGroups.findIndex(
    (group) => group.includes(left) && group.includes(right),
  );
  if (synonymIndex >= 0) {
    const generic = genericGroups.some((group) => group.includes(left) && group.includes(right));
    return { strong: true, genericKey: generic ? `${synonymIndex}|${right}` : null };
  }
  return null;
}

function partialMatch(left: string, right: string): boolean {
  if (left.length < 4 || right.length < 4) return false;
  return left.includes(right) || right.includes(left);
}

function ancestors(plan: PlanService, node: PlanNode): PlanNode[] {
  const found: PlanNode[] = [];
  let parent = node.parentCode ? plan.snapshot.byCode.get(node.parentCode) : undefined;
  while (parent) {
    found.unshift(parent);
    parent = parent.parentCode ? plan.snapshot.byCode.get(parent.parentCode) : undefined;
  }
  return found;
}

type LegacyBucket =
  | 'mainConcern'
  | 'documentType'
  | 'abstract'
  | 'concrete'
  | 'keyword'
  | 'object'
  | 'hierarchy'
  | 'secondary';
type PrimaryBucket =
  | 'exactKeyword'
  | 'wholeWord'
  | 'partialWord'
  | 'labelMatch'
  | 'ancestorMatch'
  | 'modelPreselect'
  | 'objectIdentification'
  | 'hierarchy'
  | 'secondary';
type MutableParts = { -readonly [K in keyof EvidenceBreakdown]: number };

const primaryCaps: Readonly<Record<PrimaryBucket, number>> = {
  exactKeyword: 10,
  wholeWord: 8,
  partialWord: 2,
  labelMatch: 8,
  ancestorMatch: 5,
  modelPreselect: 8,
  objectIdentification: 8,
  hierarchy: 6,
  secondary: 2,
};
const legacyCaps: Readonly<Record<LegacyBucket, number>> = {
  mainConcern: 12,
  documentType: 10,
  abstract: 12,
  concrete: 8,
  keyword: 9,
  object: 6,
  hierarchy: 6,
  secondary: 2,
};

function emptyParts(): MutableParts {
  return {
    mainConcern: 0,
    documentType: 0,
    abstract: 0,
    concrete: 0,
    keyword: 0,
    object: 0,
    hierarchy: 0,
    secondary: 0,
    total: 0,
    exactKeyword: 0,
    wholeWord: 0,
    partialWord: 0,
    labelMatch: 0,
    ancestorMatch: 0,
    modelPreselect: 0,
    objectIdentification: 0,
  };
}

/** Summiert nur primäre Buckets; alte Felder bleiben als dekorierte Teilansicht erhalten. */
function finalize(parts: MutableParts): MutableParts {
  for (const key of Object.keys(primaryCaps) as PrimaryBucket[])
    parts[key] = Math.min(parts[key], primaryCaps[key]);
  for (const key of Object.keys(legacyCaps) as LegacyBucket[])
    parts[key] = Math.min(parts[key], legacyCaps[key]);
  let total = 0;
  for (const key of Object.keys(primaryCaps) as PrimaryBucket[]) total += parts[key];
  parts.total = Math.round(total * 10) / 10;
  return parts;
}

function mergeParts(target: MutableParts, source: MutableParts): void {
  for (const key of Object.keys(emptyParts()) as (keyof MutableParts)[]) target[key] += source[key];
  finalize(target);
}

interface FactEntry {
  readonly text: string;
  readonly tokens: readonly string[];
  readonly legacy: LegacyBucket;
  readonly origin: SearchOrigin;
}

function factEntries(facts: DocumentFacts, secondaryHints: readonly string[] = []): FactEntry[] {
  const entries: FactEntry[] = [];
  const push = (text: string | undefined | null, legacy: LegacyBucket): void => {
    if (!text?.trim()) return;
    entries.push({ text, tokens: tokenize(text), legacy, origin: 'lexikalisch' });
  };
  push(facts.mainConcern, 'mainConcern');
  push(facts.documentType, 'documentType');
  for (const synonym of facts.documentTypeSynonyms ?? []) push(synonym, 'documentType');
  for (const term of facts.abstractTerms ?? []) push(term, 'abstract');
  for (const term of facts.concreteTerms ?? []) push(term, 'concrete');
  for (const term of facts.searchTerms) push(term, 'keyword');
  for (const object of facts.objects) push(object, 'object');
  for (const note of facts.secondaryInformation ?? []) push(note, 'secondary');
  // Dateiname und vorhandener Titel sind ausschließlich schwache Sekundärevidenz.
  for (const hint of secondaryHints.slice(0, 12)) push(hint, 'secondary');
  return entries;
}

/** Synonyme des kanonischen Dokumenttyps aus dem Snapshot (nicht fest verdrahtet). */
function metadataTypeSynonyms(facts: DocumentFacts, plan: PlanService): string[] {
  const keys = new Set(
    [facts.documentType, facts.preciseDocumentType ?? '', ...(facts.documentTypeSynonyms ?? [])]
      .map((value) => normalize(value))
      .filter(Boolean),
  );
  const synonyms: string[] = [];
  for (const entry of plan.snapshot.metadata.documentTypes) {
    const names = [entry.name, ...entry.synonyms].map((value) => normalize(value));
    if (!names.some((name) => keys.has(name))) continue;
    for (const value of [entry.name, ...entry.synonyms])
      if (!synonyms.includes(value)) synonyms.push(value);
  }
  return synonyms.slice(0, 16);
}

export interface NodeScore {
  readonly parts: MutableParts;
  readonly sources: readonly EvidenceSource[];
  readonly matchedTerms: readonly string[];
  readonly matchedKeywords: readonly string[];
  readonly matchedAncestorTerms: readonly string[];
  readonly ownEvidence: number;
}

function scoreNode(
  plan: PlanService,
  node: PlanNode,
  facts: DocumentFacts,
  preselect: number,
  refund?: RefundEvidence | null,
  secondaryHints: readonly string[] = [],
): NodeScore {
  const parts = emptyParts();
  const sources: EvidenceSource[] = [];
  const matchedTerms = new Set<string>();
  const matchedKeywords = new Set<string>();
  const matchedAncestors = new Set<string>();
  const genericUsed = new Set<string>();
  const countedConcepts = new Set<string>();
  const entries = factEntries(facts, secondaryHints);
  const labelTokens = tokenize(node.title);
  const ancestorTokens = [
    ...new Set(ancestors(plan, node).flatMap((parent) => tokenize(parent.title))),
  ];

  const add = (
    primary: PrimaryBucket,
    legacy: LegacyBucket,
    points: number,
    term: string,
    origin: SearchOrigin | 'modellvorauswahl',
  ): void => {
    const key = `${primary}|${normalize(term)}`;
    if (countedConcepts.has(key)) return;
    if (points <= 0) return;
    countedConcepts.add(key);
    parts[primary] += points;
    if (legacy !== primary) parts[legacy] += points;
    sources.push({ category: primary, points, term: term.slice(0, 80), origin });
    matchedTerms.add(term.slice(0, 80));
  };

  // Exakte Stichworttreffer und Wortübereinstimmungen, getrennt nach Stärke.
  for (const rawKeyword of node.keywords) {
    const keyword = plan.snapshot.keywordLabels.get(normalize(rawKeyword)) ?? rawKeyword;
    const keywordKey = normalize(keyword);
    if (!keywordKey) continue;
    const exact = entries.find(
      (entry) =>
        entry.legacy !== 'secondary' &&
        (normalize(entry.text) === keywordKey || entry.tokens.includes(keywordKey)),
    );
    if (exact) {
      // Spezifische Mehrwortbegriffe sind fachlich aussagekräftiger als Einworttreffer.
      const specificity = tokenize(keyword).length > 1 ? 6 : 4;
      add('exactKeyword', exact.legacy, specificity, keyword, 'lexikalisch');
      matchedKeywords.add(keyword);
      continue;
    }
    const keywordTokens = tokenize(keyword);
    let strong = false;
    let partial = false;
    for (const keywordToken of keywordTokens) {
      for (const entry of entries) {
        if (entry.legacy === 'secondary') continue;
        for (const factToken of entry.tokens) {
          const match = wordMatch(keywordToken, factToken);
          if (match?.strong) {
            if (match.genericKey && genericUsed.has(match.genericKey)) continue;
            if (match.genericKey) genericUsed.add(match.genericKey);
            add('wholeWord', entry.legacy, match.genericKey ? 1 : 2, keyword, 'lexikalisch');
            matchedKeywords.add(keyword);
            strong = true;
          } else if (!strong && partialMatch(keywordToken, factToken)) {
            partial = true;
          }
        }
      }
    }
    if (!strong && partial) {
      add('partialWord', 'keyword', 0.5, keyword, 'lexikalisch');
      matchedKeywords.add(keyword);
    }
  }

  // Positionsbezeichnung und übergeordnete Bezeichnungen.
  for (const entry of entries) {
    if (entry.legacy === 'secondary') {
      // Dateiname/vorhandener Titel: ausschließlich schwache Sekundärevidenz auf
      // der Positionsbezeichnung, niemals ein exakter Stichwort- oder Typbeleg.
      const hintHits = entry.tokens.filter((token) =>
        labelTokens.some((labelToken) => Boolean(wordMatch(labelToken, token))),
      );
      if (hintHits.length)
        add('secondary', 'secondary', 0.5, hintHits[0] ?? node.title, 'lexikalisch');
      continue;
    }
    const labelHits = entry.tokens.filter((token) =>
      labelTokens.some((labelToken) => Boolean(wordMatch(labelToken, token))),
    );
    if (labelHits.length) {
      const full = labelHits.length >= labelTokens.length && labelTokens.length > 1;
      const weight = entry.legacy === 'mainConcern' || entry.legacy === 'documentType' ? 1 : 0.6;
      add(
        full ? 'labelMatch' : 'wholeWord',
        entry.legacy,
        (full ? 2.5 : 1.5) * weight,
        full ? node.title : (labelHits[0] ?? node.title),
        'lexikalisch',
      );
    }
    const ancestorHits = entry.tokens.filter((token) =>
      ancestorTokens.some((ancestorToken) => Boolean(wordMatch(ancestorToken, token))),
    );
    if (ancestorHits.length) {
      add('ancestorMatch', 'hierarchy', 0.8, ancestorHits[0] ?? '', 'lexikalisch');
      matchedAncestors.add(ancestorHits[0] ?? '');
    }
  }

  // Bei belegter privater Erstattung zählt der fachliche Snapshot-Hinweis der
  // passenden Position als eigene Evidenz – ohne fest verdrahtetes Aktenzeichen.
  if (refund?.detected && refund.hintCodes.includes(node.code) && node.classificationHint) {
    const hintTokens = tokenize(node.classificationHint);
    const hits = entries
      .filter((entry) => entry.legacy !== 'secondary')
      .flatMap((entry) =>
        entry.tokens.filter((token) =>
          hintTokens.some((hintToken) => Boolean(wordMatch(hintToken, token)?.strong)),
        ),
      );
    if (hits.length)
      add(
        'labelMatch',
        'mainConcern',
        Math.min(4, 1 + hits.length),
        'Erstattungshinweis',
        'lexikalisch',
      );
  }

  // Konkrete Objektidentifikation (nur bei tatsächlich benannten Objekten).
  const genericWords = new Set(genericGroups.flat());
  for (const object of facts.objects) {
    const objectTokens = tokenize(object);
    if (objectTokens.length === 1 && genericWords.has(objectTokens[0] ?? '')) continue;
    const identified =
      objectTokens.some((token) =>
        labelTokens.some((labelToken) => Boolean(wordMatch(labelToken, token))),
      ) ||
      node.keywords.some((keyword) =>
        tokenize(plan.snapshot.keywordLabels.get(normalize(keyword)) ?? keyword).some((token) =>
          objectTokens.some((objectToken) => Boolean(wordMatch(token, objectToken))),
        ),
      );
    if (identified) {
      add('objectIdentification', 'object', 2.5, object, 'einzelakte');
      break;
    }
  }

  // Nebeninformationen bleiben ausdrücklich schwach gewichtet.
  for (const note of (facts.secondaryInformation ?? []).slice(0, 2)) {
    if (
      tokenize(note).some((token) =>
        labelTokens.some((labelToken) => Boolean(wordMatch(labelToken, token))),
      )
    )
      add('secondary', 'secondary', 0.5, note, 'lexikalisch');
  }

  if (preselect > 0)
    add('modelPreselect', 'hierarchy', preselect, 'Modellvorauswahl', 'modellvorauswahl');

  const result = finalize(parts);
  const ownEvidence =
    Math.round(
      (result.exactKeyword +
        result.wholeWord +
        result.partialWord +
        result.labelMatch +
        result.ancestorMatch +
        result.objectIdentification) *
        10,
    ) / 10;
  return {
    parts: result,
    sources,
    matchedTerms: [...matchedTerms],
    matchedKeywords: [...matchedKeywords],
    matchedAncestorTerms: [...matchedAncestors],
    ownEvidence,
  };
}

interface ScoreState {
  readonly code: string;
  parts: MutableParts;
  readonly origins: Set<SearchOrigin>;
  readonly queries: string[];
  readonly sources: Map<string, EvidenceSource>;
  readonly matchedTerms: Set<string>;
  readonly matchedKeywords: Set<string>;
  readonly matchedAncestors: Set<string>;
  searchScore: number;
  bonus: number;
  rank: number;
  ownEvidence: number;
}

export interface CandidateBuildResult {
  readonly candidates: ClassificationCandidate[];
  readonly diagnostics: DiagnosticCandidate[];
  readonly originCounts: Readonly<Record<SearchOrigin, number>>;
}

export interface CandidateSearchContext {
  /** Schwache Hinweise aus Dateiname und vorhandenem Titel. */
  readonly secondaryHints?: readonly string[];
  /** Erweiterte deterministische Suche für das Best-Effort-Profil. */
  readonly expanded?: boolean;
}

export function buildCandidates(
  plan: PlanService,
  facts: DocumentFacts,
  max: number,
  trace?: ClassificationTrace,
  refund?: RefundEvidence | null,
  context: CandidateSearchContext = {},
): CandidateBuildResult {
  const scores = new Map<string, ScoreState>();
  const secondaryHints = [...new Set(context.secondaryHints ?? [])].slice(0, 12);
  const synonymHints = metadataTypeSynonyms(facts, plan);
  // Synonyme erweitern ausschließlich die Suchanfragen; sie werden nicht als
  // zusätzliche Fakten gewertet, damit ein Oberbegriff wie "Bescheinigung" nicht
  // sämtliche Unterarten (etwa Lohnsteuerbescheinigung) fachlich aufwertet.
  const searchFacts: DocumentFacts = facts;
  const baseQueries = [
    ...new Set(
      [
        facts.mainConcern,
        facts.documentType,
        facts.preciseDocumentType ?? '',
        ...(facts.documentTypeSynonyms ?? []),
        ...synonymHints,
        ...(facts.abstractTerms ?? []),
        ...(facts.concreteTerms ?? []),
        ...facts.searchTerms,
        ...facts.objects,
        ...secondaryHints,
      ].filter((value) => typeof value === 'string' && value.trim()),
    ),
  ];
  const queries = baseQueries.slice(0, 32);
  trace?.search.queries.push(...queries);
  const hasObject = facts.objects.length > 0;

  const add = (
    node: PlanNode,
    origin: SearchOrigin,
    score: NodeScore,
    query: string,
    searchScore: number,
    bonus: number,
  ): void => {
    const existing = scores.get(node.code);
    if (!existing) {
      const state: ScoreState = {
        code: node.code,
        parts: { ...score.parts },
        origins: new Set([origin]),
        queries: [query],
        sources: new Map(
          score.sources.map((source) => [`${source.category}|${source.term}`, source]),
        ),
        matchedTerms: new Set(score.matchedTerms),
        matchedKeywords: new Set(score.matchedKeywords),
        matchedAncestors: new Set(score.matchedAncestorTerms),
        searchScore,
        bonus,
        rank: 0,
        ownEvidence: score.ownEvidence,
      };
      state.rank = Math.round(state.parts.total * 10 + state.bonus + Math.min(searchScore, 5));
      scores.set(node.code, state);
      return;
    }
    mergeParts(existing.parts, score.parts);
    existing.origins.add(origin);
    if (!existing.queries.includes(query)) existing.queries.push(query);
    for (const source of score.sources)
      existing.sources.set(`${source.category}|${source.term}`, source);
    for (const term of score.matchedTerms) existing.matchedTerms.add(term);
    for (const term of score.matchedKeywords) existing.matchedKeywords.add(term);
    for (const term of score.matchedAncestorTerms) existing.matchedAncestors.add(term);
    existing.searchScore = Math.max(existing.searchScore, searchScore);
    existing.bonus = Math.max(existing.bonus, bonus);
    existing.ownEvidence = Math.max(existing.ownEvidence, score.ownEvidence);
    existing.rank = Math.round(
      existing.parts.total * 10 + existing.bonus + Math.min(existing.searchScore, 5),
    );
  };

  const filtered = (code: string, query: string, reason: string): void => {
    if (trace && trace.search.filtered.length < 500)
      trace.search.filtered.push({ code, query, reason });
  };

  // A: Unabhängige lexikalische Suche über alle Ebenen und außerhalb der Vorauswahl.
  for (const query of queries) {
    const hits = plan.search.search(query, 40);
    if (trace) {
      for (const result of plan.search.search(query, plan.snapshot.nodes.length).slice(40)) {
        if (trace.search.filtered.length >= 500) break;
        trace.search.filtered.push({
          code: result.node.code,
          query,
          reason: 'Suchtrefferlimit 40 je Anfrage',
        });
      }
    }
    for (const result of hits) {
      const score = scoreNode(plan, result.node, searchFacts, 0, refund, secondaryHints);
      if (score.parts.total <= 0) {
        filtered(result.node.code, query, 'Keine fachliche Übereinstimmung');
        continue;
      }
      if (result.node.kind === 'file' && (!hasObject || score.parts.objectIdentification <= 0)) {
        filtered(result.node.code, query, 'Einzelakte ohne konkreten Objektbezug');
        continue;
      }
      const bonus =
        result.node.kind === 'file' && hasObject ? 3 : result.node.kind === 'subsubject' ? 2 : 0;
      add(result.node, 'lexikalisch', score, query, result.score, bonus);
    }
  }

  // A2: Erweiterte deterministische Suche im Best-Effort-Profil, wenn die
  // regulären Anfragen keine fachliche Übereinstimmung geliefert haben.
  if (context.expanded && scores.size === 0) {
    const tokens = [
      ...new Set(
        baseQueries
          .flatMap((value) => tokenize(value))
          .filter((token) => token.length >= 4)
          .slice(0, 24),
      ),
    ];
    for (const token of tokens) {
      for (const result of plan.search.search(token, 40)) {
        const score = scoreNode(plan, result.node, searchFacts, 0, refund, secondaryHints);
        if (score.parts.total <= 0) continue;
        if (result.node.kind === 'file' && (!hasObject || score.parts.objectIdentification <= 0)) {
          filtered(result.node.code, token, 'Einzelakte ohne konkreten Objektbezug');
          continue;
        }
        const bonus =
          result.node.kind === 'file' && hasObject ? 3 : result.node.kind === 'subsubject' ? 2 : 0;
        add(result.node, 'lexikalisch', score, token, result.score, bonus);
      }
    }
  }

  // B: Hierarchische Suche aus gültigen Sachgruppen und direkt vorgeschlagenen Positionen.
  const preselect = new Map<string, number>();
  for (const code of facts.suggestedGroups ?? [])
    preselect.set(code, Math.max(preselect.get(code) ?? 0, 2));
  for (const code of facts.suggestedPositions ?? [])
    preselect.set(code, Math.max(preselect.get(code) ?? 0, 5));
  for (const [code, points] of preselect) {
    const node = plan.snapshot.byCode.get(code);
    if (!node) {
      filtered(code, 'Modellvorauswahl', 'Position nicht im Snapshot');
      continue;
    }
    const score = scoreNode(plan, node, searchFacts, points, refund, secondaryHints);
    score.parts.hierarchy = Math.max(score.parts.hierarchy, points >= 5 ? 4 : 3);
    finalize(score.parts);
    add(node, 'hierarchie', score, 'Modellvorauswahl', 0, node.kind === 'subsubject' ? 2 : 0);
    const children = plan.snapshot.children.get(node.code) ?? [];
    const descendants = [
      ...children,
      ...children.flatMap((child) => plan.snapshot.children.get(child.code) ?? []),
    ];
    for (const child of descendants) {
      // Nur eine ausdrückliche Modellvorauswahl darf eine Einzelakte ohne
      // benanntes Objekt anbieten; bloßes Raten aus der Hierarchie bleibt ausgeschlossen.
      const explicitFile = child.kind === 'file' && preselect.has(child.code);
      if (child.kind === 'file' && !hasObject && !explicitFile) {
        filtered(child.code, code, 'Einzelakte ohne konkreten Objektbezug');
        continue;
      }
      const childScore = scoreNode(plan, child, searchFacts, 0, refund, secondaryHints);
      if (child.kind === 'file' && childScore.parts.objectIdentification <= 0 && !explicitFile) {
        filtered(child.code, code, 'Einzelakte ohne konkreten Objektbezug');
        continue;
      }
      childScore.parts.hierarchy = child.kind === 'group' ? 3 : 2;
      finalize(childScore.parts);
      const bonus =
        child.kind === 'file' && (hasObject || explicitFile)
          ? 3
          : child.kind === 'subsubject'
            ? 2
            : 0;
      add(child, 'hierarchie', childScore, code, 0, bonus);
    }
  }

  // C: Gezielte Objektsuche nach Einzelakten – ausschließlich bei konkreter Objektidentifikation.
  if (hasObject) {
    const objectQueries = [...new Set([...facts.objects, ...(facts.concreteTerms ?? [])])].slice(
      0,
      8,
    );
    for (const query of objectQueries) {
      for (const result of plan.search.search(query, 40)) {
        if (result.node.kind !== 'file') continue;
        const score = scoreNode(plan, result.node, searchFacts, 0, refund, secondaryHints);
        if (score.parts.objectIdentification <= 0) {
          filtered(result.node.code, query, 'Einzelakte ohne konkreten Objektbezug');
          continue;
        }
        score.parts.objectIdentification += 2;
        finalize(score.parts);
        add(result.node, 'einzelakte', score, query, result.score, 3);
      }
    }
  }

  // Hierarchische Rückfälle: zu belegten Treffern werden vorhandene Oberpositionen
  // als schwache, ablagefähige Kandidaten ergänzt (ohne Einzelakten zu erfinden).
  for (const state of [...scores.values()]) {
    if (state.ownEvidence <= 0) continue;
    let parentCode = plan.snapshot.byCode.get(state.code)?.parentCode ?? null;
    const seen = new Set<string>();
    while (parentCode && !seen.has(parentCode)) {
      seen.add(parentCode);
      const parent = plan.snapshot.byCode.get(parentCode);
      if (!parent) break;
      if (!scores.has(parent.code) && parent.kind !== 'file') {
        const parentScore = scoreNode(plan, parent, searchFacts, 0, refund, secondaryHints);
        parentScore.parts.hierarchy = Math.max(parentScore.parts.hierarchy, 2);
        const mutable = {
          ...parentScore.parts,
          hierarchy: Math.max(parentScore.parts.hierarchy, 2),
        } as MutableParts;
        let total = 0;
        for (const key of Object.keys(primaryCaps) as PrimaryBucket[]) total += mutable[key];
        mutable.total = Math.round(total * 10) / 10;
        add(
          parent,
          'hierarchie',
          { ...parentScore, parts: mutable },
          'Hierarchische Oberposition',
          0,
          0,
        );
      }
      parentCode = parent.parentCode;
    }
  }

  const ordered = [...scores.values()].sort(
    (a, b) =>
      b.ownEvidence - a.ownEvidence || b.rank - a.rank || a.code.localeCompare(b.code, 'de'),
  );
  const cap = Math.max(1, Math.ceil(max / 2));
  const chosen: ScoreState[] = [];
  const selected = new Set<string>();
  const counts: Record<SearchOrigin, number> = { hierarchie: 0, lexikalisch: 0, einzelakte: 0 };
  const primary = (state: ScoreState): SearchOrigin => [...state.origins][0] ?? 'lexikalisch';
  // Eine belegte Erstattungskonvention darf nicht im Kandidatenlimit verloren gehen.
  if (refund?.detected) {
    for (const state of ordered) {
      if (chosen.length >= Math.min(2, max)) break;
      if (!refund.hintCodes.includes(state.code)) continue;
      chosen.push(state);
      selected.add(state.code);
      counts[primary(state)] += 1;
    }
  }
  const branchCounts = new Map<string, number>();
  const branchCap = Math.max(2, Math.ceil(max / 3));
  const branchOf = (state: ScoreState): string =>
    plan.snapshot.byCode.get(state.code)?.parentCode ?? state.code;
  for (const state of ordered) {
    if (selected.has(state.code)) continue;
    const origin = primary(state);
    if (counts[origin] >= cap) continue;
    const branch = branchOf(state);
    if ((branchCounts.get(branch) ?? 0) >= branchCap) continue;
    chosen.push(state);
    selected.add(state.code);
    counts[origin] += 1;
    branchCounts.set(branch, (branchCounts.get(branch) ?? 0) + 1);
    if (chosen.length >= max) break;
  }
  if (chosen.length < max) {
    for (const state of ordered) {
      if (selected.has(state.code)) continue;
      chosen.push(state);
      selected.add(state.code);
      if (chosen.length >= max) break;
    }
  }
  const chosenCodes = new Set(chosen.map((state) => state.code));
  for (const state of ordered)
    if (!chosenCodes.has(state.code))
      filtered(state.code, state.queries.join(', '), 'Kandidatenlimit; nicht an Stufe 2 übergeben');

  const candidates: ClassificationCandidate[] = chosen.map((state, index) => {
    const node = plan.snapshot.byCode.get(state.code);
    if (!node) throw new Error('Kandidatenindex inkonsistent');
    return {
      id: `c${index + 1}`,
      code: state.code,
      label: node.title,
      path: [...ancestors(plan, node), node].map((part) => `${part.code} ${part.title}`),
      keywords: node.keywords.slice(0, 30),
      evidence: Math.round(state.parts.total),
      origins: [...state.origins],
      classificationHint: node.classificationHint,
      evidenceParts: state.parts,
      matchedTerms: [...state.matchedTerms].slice(0, 12),
    };
  });

  const diagnostics: DiagnosticCandidate[] = candidates.map((candidate) => {
    const state = scores.get(candidate.code)!;
    const node = plan.snapshot.byCode.get(candidate.code)!;
    return {
      ...candidate,
      kind: node.kind,
      searchScore: state.searchScore,
      specificityBonus: state.bonus,
      rank: state.rank,
      matchedKeywords: [...state.matchedKeywords],
      matchedAncestorTerms: [...state.matchedAncestors],
      triggeredBy: [...new Set(state.queries)].slice(0, 8),
      origins: [...state.origins],
      evidenceParts: state.parts,
      evidenceSources: [...state.sources.values()].slice(0, 30),
      ownEvidence: state.ownEvidence,
      offered: true,
      excludedReason: null,
    };
  });
  if (trace) {
    trace.search.candidates = diagnostics;
    trace.search.originCounts = counts;
  }
  return { candidates, diagnostics, originCounts: counts };
}
