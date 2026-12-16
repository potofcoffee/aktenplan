import MiniSearch from 'minisearch';
import type { PlanNode, PlanSnapshot } from './types.js';

export interface SearchResult {
  readonly node: PlanNode;
  readonly score: number;
  readonly excerpt: string;
}
const normalize = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('de')
    .trim();
const synonymGroups = [
  ['aktenzeichen', 'az', 'signatur'],
  ['konto', 'bankkonto', 'girokonto'],
  ['software', 'programm', 'anwendung'],
  ['dokument', 'unterlage', 'schriftgut'],
];

export class PlanSearch {
  private readonly index: MiniSearch<PlanNode>;

  constructor(private readonly snapshot: PlanSnapshot) {
    this.index = new MiniSearch<PlanNode>({
      fields: ['code', 'title', 'keywords', 'classificationHint'],
      storeFields: [
        'code',
        'title',
        'kind',
        'prefix',
        'parentCode',
        'keywords',
        'classificationHint',
      ],
      idField: 'code',
      tokenize: (value: string): string[] =>
        normalize(value)
          .split(/[^\p{L}\p{N}.\-]+/u)
          .filter(Boolean),
      searchOptions: { fuzzy: 0.2, prefix: true, combineWith: 'AND' },
    });
    this.index.addAll(snapshot.nodes);
  }

  search(query: string, limit = 30): SearchResult[] {
    const cleaned = query.trim().slice(0, 200);
    if (!cleaned) return [];
    const normalized = normalize(cleaned);
    const terms = new Set([
      normalized,
      ...synonymGroups
        .filter((group) => group.some((term) => normalized.includes(normalize(term))))
        .flat(),
    ]);
    const hits = new Map<string, SearchResult>();
    for (const term of terms) {
      for (const result of this.index.search(term, {
        fuzzy: 0.2,
        prefix: true,
        combineWith: 'AND',
      })) {
        if (typeof result.id !== 'string') continue;
        const node = this.snapshot.byCode.get(result.id);
        if (!node) continue;
        const exact =
          normalize(node.code) === normalized
            ? 10000
            : normalize(node.code).startsWith(normalized)
              ? 2500
              : 0;
        const titleHit = normalize(node.title).includes(normalized) ? 500 : 0;
        const score = exact + titleHit + result.score;
        const previous = hits.get(node.code);
        if (!previous || score > previous.score)
          hits.set(node.code, {
            node,
            score,
            excerpt: [node.title, node.classificationHint ?? '', ...node.keywords]
              .filter(Boolean)
              .join(' · '),
          });
      }
    }
    return [...hits.values()]
      .sort((a, b) => b.score - a.score || a.node.code.localeCompare(b.node.code, 'de'))
      .slice(0, limit);
  }
}
