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
const searchStopwords = new Set([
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
]);

interface IndexedNode extends PlanNode {
  /** Vollständiger hierarchischer Pfad als zusätzlicher Suchtext. */
  readonly path: string;
  /** Stichwortbezeichnungen zusätzlich zu den Rohwerten, normalisiert durchsuchbar. */
  readonly hint: string;
}

function ancestorTitles(snapshot: PlanSnapshot, node: PlanNode): string[] {
  const titles: string[] = [];
  let parentCode = node.parentCode;
  const seen = new Set<string>();
  while (parentCode && !seen.has(parentCode)) {
    seen.add(parentCode);
    const parent = snapshot.byCode.get(parentCode);
    if (!parent) break;
    titles.unshift(parent.title);
    parentCode = parent.parentCode;
  }
  return titles;
}

export class PlanSearch {
  private readonly index: MiniSearch<IndexedNode>;

  constructor(private readonly snapshot: PlanSnapshot) {
    this.index = new MiniSearch<IndexedNode>({
      // Titel, Pfad, Beschreibung/Hinweis, Stichwörter und Aktenzeichen werden
      // gemeinsam durchsucht; die fachliche Entscheidung bleibt dennoch bei Stufe 2.
      fields: ['code', 'title', 'keywords', 'classificationHint', 'path', 'hint'],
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
    this.index.addAll(
      snapshot.nodes.map((node) => ({
        ...node,
        path: [...ancestorTitles(snapshot, node), node.title].join(' '),
        hint: node.classificationHint ?? '',
      })),
    );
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
    const collect = (results: ReturnType<MiniSearch<IndexedNode>['search']>): void => {
      for (const result of results) {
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
        const pathHit = ancestorTitles(this.snapshot, node).some((title) =>
          normalize(title).includes(normalized),
        )
          ? 60
          : 0;
        const score = exact + titleHit + pathHit + result.score;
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
    };
    const search = (
      value: string,
      combineWith: 'AND' | 'OR',
    ): ReturnType<MiniSearch<IndexedNode>['search']> =>
      this.index.search(value, {
        fuzzy: 0.2,
        prefix: true,
        combineWith,
      });
    for (const term of terms) {
      const direct = search(term, 'AND');
      collect(direct);
      if (direct.length === 0) {
        // Erweiterte Suche: bei fehlendem exaktem Registertreffer über einzelne
        // Begriffe und ODER-Verknüpfung suchen, ohne die Trefferqualität zu verlieren.
        const tokens = normalize(term)
          .split(/[^\p{L}\p{N}]+/u)
          .filter((token) => token.length >= 3 && !searchStopwords.has(token));
        if (tokens.length > 1) collect(search(term, 'OR'));
        for (const token of tokens.slice(0, 8)) collect(search(token, 'AND'));
      }
    }
    return [...hits.values()]
      .sort((a, b) => b.score - a.score || a.node.code.localeCompare(b.node.code, 'de'))
      .slice(0, limit);
  }
}
