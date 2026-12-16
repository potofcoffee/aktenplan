import type { PlanService } from '../data/index.js';
import type { PlanNode } from '../data/types.js';
import type {
  ClassificationCandidate,
  ClassificationTrace,
  DiagnosticCandidate,
  DocumentFacts,
  EvidenceBreakdown,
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

function tokenMatch(left: string, right: string): boolean {
  if (left === right) return true;
  if (stem(left) === stem(right)) return true;
  return synonymGroups.some((group) => group.includes(left) && group.includes(right));
}

/** Anteil der suchrelevanten Tokens, die im Label vorkommen (0 bis 1). */
function overlap(labelTokens: readonly string[], query: string): number {
  const needle = tokenize(query);
  if (!needle.length || !labelTokens.length) return 0;
  let matched = 0;
  for (const token of needle) {
    if (labelTokens.some((labelToken) => tokenMatch(labelToken, token))) matched += 1;
  }
  return matched / needle.length;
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

type MutableParts = { -readonly [K in keyof EvidenceBreakdown]: number };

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
  };
}

const partCaps: Readonly<Record<keyof Omit<EvidenceBreakdown, 'total'>, number>> = {
  mainConcern: 12,
  documentType: 10,
  abstract: 12,
  concrete: 8,
  keyword: 9,
  object: 6,
  hierarchy: 6,
  secondary: 2,
};

function finalize(parts: MutableParts): MutableParts {
  let total = 0;
  for (const key of Object.keys(partCaps) as (keyof typeof partCaps)[]) {
    parts[key] = Math.min(parts[key], partCaps[key]);
    total += parts[key];
  }
  return { ...parts, total: Math.round(total * 10) / 10 };
}

function factConcepts(facts: DocumentFacts): string[] {
  return tokenize(
    [
      facts.mainConcern,
      facts.documentType,
      ...(facts.documentTypeSynonyms ?? []),
      ...(facts.abstractTerms ?? []),
      ...(facts.concreteTerms ?? []),
      ...facts.searchTerms,
      ...facts.objects,
    ].join(' '),
  );
}

function scoreText(plan: PlanService, node: PlanNode, facts: DocumentFacts): MutableParts {
  const parts = emptyParts();
  const labelTokens = tokenize(
    [node.title, ...ancestors(plan, node).map((parent) => parent.title)].join(' '),
  );
  const concepts = factConcepts(facts);
  parts.mainConcern = overlap(labelTokens, facts.mainConcern) * 6;
  const docTypes = [facts.documentType, ...(facts.documentTypeSynonyms ?? [])];
  parts.documentType = Math.max(0, ...docTypes.map((type) => overlap(labelTokens, type) * 5));

  let abstractHits = 0;
  for (const term of (facts.abstractTerms ?? []).slice(0, 3))
    if (overlap(labelTokens, term) > 0) abstractHits += 1;
  parts.abstract = abstractHits * 4;

  let concreteHits = 0;
  for (const term of (facts.concreteTerms ?? []).slice(0, 3))
    if (overlap(labelTokens, term) > 0) concreteHits += 1;
  parts.concrete = concreteHits * 2;

  const matchedKeywords = new Set<string>();
  for (const keyword of node.keywords) {
    const keywordTokens = tokenize(plan.snapshot.keywordLabels.get(normalize(keyword)) ?? keyword);
    if (!keywordTokens.length) continue;
    if (keywordTokens.some((token) => concepts.some((concept) => tokenMatch(concept, token)))) {
      matchedKeywords.add(normalize(keyword));
      if (matchedKeywords.size >= 3) break;
    }
  }
  parts.keyword = matchedKeywords.size * 3;

  let objectHits = 0;
  for (const object of facts.objects.slice(0, 2))
    if (overlap(labelTokens, object) > 0) objectHits += 1;
  parts.object = objectHits * 2;

  let secondaryHits = 0;
  for (const note of (facts.secondaryInformation ?? []).slice(0, 2))
    if (overlap(labelTokens, note) > 0) secondaryHits += 1;
  parts.secondary = secondaryHits * 0.5;

  return finalize(parts);
}

interface ScoreState {
  readonly code: string;
  parts: MutableParts;
  readonly origins: Set<SearchOrigin>;
  readonly queries: string[];
  searchScore: number;
  bonus: number;
  rank: number;
}

function mergeParts(target: MutableParts, source: MutableParts): void {
  for (const key of Object.keys(partCaps) as (keyof typeof partCaps)[]) target[key] += source[key];
  finalize(target);
}

export interface CandidateBuildResult {
  readonly candidates: ClassificationCandidate[];
  readonly diagnostics: DiagnosticCandidate[];
  readonly originCounts: Readonly<Record<SearchOrigin, number>>;
}

export function buildCandidates(
  plan: PlanService,
  facts: DocumentFacts,
  max: number,
  trace?: ClassificationTrace,
): CandidateBuildResult {
  const scores = new Map<string, ScoreState>();
  const queries = [
    ...new Set([
      facts.mainConcern,
      facts.documentType,
      ...(facts.documentTypeSynonyms ?? []),
      ...(facts.abstractTerms ?? []),
      ...(facts.concreteTerms ?? []),
      ...facts.searchTerms,
      ...facts.objects,
    ]),
  ].slice(0, 24);
  trace?.search.queries.push(...queries);
  const hasObject = facts.objects.length > 0;

  const add = (
    node: PlanNode,
    origin: SearchOrigin,
    parts: MutableParts,
    query: string,
    searchScore: number,
    bonus: number,
  ): void => {
    const existing = scores.get(node.code);
    if (!existing) {
      const state: ScoreState = {
        code: node.code,
        parts,
        origins: new Set([origin]),
        queries: [query],
        searchScore,
        bonus,
        rank: 0,
      };
      state.rank = Math.round(state.parts.total * 10 + state.bonus + Math.min(searchScore, 5));
      scores.set(node.code, state);
      return;
    }
    mergeParts(existing.parts, parts);
    existing.origins.add(origin);
    if (!existing.queries.includes(query)) existing.queries.push(query);
    existing.searchScore = Math.max(existing.searchScore, searchScore);
    existing.bonus = Math.max(existing.bonus, bonus);
    existing.rank = Math.round(
      existing.parts.total * 10 + existing.bonus + Math.min(existing.searchScore, 5),
    );
  };

  const filtered = (code: string, query: string, reason: string): void => {
    if (trace && trace.search.filtered.length < 500)
      trace.search.filtered.push({ code, query, reason });
  };

  // A: Lexikalische Suche über Hauptanliegen, Dokumentart, abstrakte/konkrete Begriffe und Objekte.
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
      const parts = scoreText(plan, result.node, facts);
      if (parts.total <= 0) {
        filtered(result.node.code, query, 'Keine fachliche Übereinstimmung');
        continue;
      }
      const bonus =
        result.node.kind === 'file' && hasObject ? 3 : result.node.kind === 'subsubject' ? 2 : 0;
      add(result.node, 'lexikalisch', parts, query, result.score, bonus);
    }
  }

  // B: Hierarchische Suche aus der validierten Sachgruppenvorauswahl.
  for (const groupCode of facts.suggestedGroups ?? []) {
    const group = plan.snapshot.byCode.get(groupCode);
    if (!group) {
      filtered(groupCode, 'Sachgruppenvorauswahl', 'Sachgruppe nicht im Snapshot');
      continue;
    }
    const groupParts = emptyParts();
    groupParts.hierarchy = 3;
    add(group, 'hierarchie', finalize(groupParts), 'Sachgruppenvorauswahl', 0, 0);
    const children = plan.snapshot.children.get(group.code) ?? [];
    const descendants = [
      ...children,
      ...children.flatMap((child) => plan.snapshot.children.get(child.code) ?? []),
    ];
    for (const node of descendants) {
      if (node.kind === 'file' && !hasObject) {
        filtered(node.code, groupCode, 'Einzelakte ohne konkreten Objektbezug');
        continue;
      }
      const parts = scoreText(plan, node, facts);
      parts.hierarchy = node.kind === 'group' ? 3 : 2;
      finalize(parts);
      const bonus = node.kind === 'file' && hasObject ? 3 : node.kind === 'subsubject' ? 2 : 0;
      add(node, 'hierarchie', parts, groupCode, 0, bonus);
    }
  }

  // C: Gezielte Suche nach passenden Einzelakten bei konkretem Objektbezug.
  if (hasObject) {
    const objectQueries = [...new Set([...facts.objects, ...(facts.concreteTerms ?? [])])].slice(
      0,
      8,
    );
    for (const query of objectQueries) {
      for (const result of plan.search.search(query, 40)) {
        if (result.node.kind !== 'file') continue;
        const parts = scoreText(plan, result.node, facts);
        parts.object += 2;
        finalize(parts);
        add(result.node, 'einzelakte', parts, query, result.score, 3);
      }
    }
  }

  const ordered = [...scores.values()].sort(
    (a, b) => b.rank - a.rank || a.code.localeCompare(b.code, 'de'),
  );
  const cap = Math.max(1, Math.ceil(max / 2));
  const chosen: ScoreState[] = [];
  const counts: Record<SearchOrigin, number> = { hierarchie: 0, lexikalisch: 0, einzelakte: 0 };
  const primary = (state: ScoreState): SearchOrigin => [...state.origins][0] ?? 'lexikalisch';
  for (const state of ordered) {
    const origin = primary(state);
    if (counts[origin] >= cap) continue;
    chosen.push(state);
    counts[origin] += 1;
    if (chosen.length >= max) break;
  }
  if (chosen.length < max) {
    const selected = new Set(chosen.map((state) => state.code));
    for (const state of ordered) {
      if (selected.has(state.code)) continue;
      chosen.push(state);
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
    };
  });

  const concepts = factConcepts(facts);
  const diagnostics: DiagnosticCandidate[] = candidates.map((candidate) => {
    const state = scores.get(candidate.code)!;
    const node = plan.snapshot.byCode.get(candidate.code)!;
    return {
      ...candidate,
      kind: node.kind,
      searchScore: state.searchScore,
      specificityBonus: state.bonus,
      rank: state.rank,
      matchedKeywords: node.keywords.filter((keyword) => {
        const keywordTokens = tokenize(
          plan.snapshot.keywordLabels.get(normalize(keyword)) ?? keyword,
        );
        return keywordTokens.some((token) =>
          concepts.some((concept) => tokenMatch(concept, token)),
        );
      }),
      matchedAncestorTerms: [
        ...new Set(ancestors(plan, node).flatMap((parent) => tokenize(parent.title))),
      ].filter((term) => concepts.includes(term)),
      triggeredBy: [...new Set(state.queries)].slice(0, 8),
      origins: [...state.origins],
      evidenceParts: state.parts,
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
