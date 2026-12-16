import type { PlanService } from '../data/index.js';
import type { PlanNode } from '../data/types.js';

export interface AktenzeichenTreffer {
  readonly aktenzeichen: string;
  readonly titel: string;
  readonly art: PlanNode['kind'];
  readonly hinweis?: string;
}

function normalized(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('de')
    .trim();
}

function distanceAtMostOne(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1 || left.length < 4 || right.length < 4) return false;
  let row = Array.from({ length: right.length + 1 }, (_value, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const next = [i];
    let rowMinimum = i;
    for (let j = 1; j <= right.length; j += 1) {
      const value = Math.min(
        (row[j] ?? Number.POSITIVE_INFINITY) + 1,
        (next[j - 1] ?? Number.POSITIVE_INFINITY) + 1,
        (row[j - 1] ?? Number.POSITIVE_INFINITY) + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
      next.push(value);
      rowMinimum = Math.min(rowMinimum, value);
    }
    if (rowMinimum > 1) return false;
    row = next;
  }
  return (row[right.length] ?? Number.POSITIVE_INFINITY) <= 1;
}

function nodeResult(node: PlanNode): AktenzeichenTreffer {
  return {
    aktenzeichen: node.code,
    titel: node.title,
    art: node.kind,
    ...(node.classificationHint ? { hinweis: node.classificationHint } : {}),
  };
}

function ancestors(plan: PlanService, node: PlanNode): PlanNode[] {
  const result: PlanNode[] = [];
  let parentCode = node.parentCode;
  while (parentCode) {
    const parent = plan.snapshot.byCode.get(parentCode);
    if (!parent) break;
    result.unshift(parent);
    parentCode = parent.parentCode;
  }
  return result;
}

// Die konkrete Rückgabe wird aus den einzelnen Werkzeugfunktionen abgeleitet.
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function createAktenplanTools(plan: PlanService) {
  return Object.freeze({
    search_aktenplan(query: string, limit = 20) {
      const max = Math.min(50, Math.max(1, Math.trunc(limit)));
      return {
        suchanfrage: query,
        treffer: plan.search.search(query, max).map(({ node, score, excerpt }) => ({
          ...nodeResult(node),
          score,
          auszug: excerpt,
        })),
      };
    },

    get_aktenzeichen(code: string) {
      const node = plan.snapshot.byCode.get(code);
      if (!node) return null;
      const parent = node.parentCode ? plan.snapshot.byCode.get(node.parentCode) : undefined;
      return {
        ...nodeResult(node),
        praefix: node.prefix,
        stichwoerter: node.keywords,
        uebergeordneterEintrag: parent ? nodeResult(parent) : null,
        uebergeordnete: ancestors(plan, node).map((ancestor) => ancestor.code),
        kinder: (plan.snapshot.children.get(node.code) ?? []).map(nodeResult),
      };
    },

    list_children(code: string) {
      const node = plan.snapshot.byCode.get(code);
      return {
        aktenzeichen: code,
        vorhanden: node !== undefined,
        kinder: (plan.snapshot.children.get(code) ?? []).map(nodeResult),
      };
    },

    get_ancestors(code: string) {
      const node = plan.snapshot.byCode.get(code);
      return {
        aktenzeichen: code,
        vorhanden: node !== undefined,
        uebergeordnete: node ? ancestors(plan, node).map(nodeResult) : [],
      };
    },

    search_stichwortverzeichnis(query: string, limit = 20) {
      const needle = normalized(query);
      const max = Math.min(50, Math.max(1, Math.trunc(limit)));
      const treffer = [...plan.snapshot.keywords.entries()]
        .map(([stichwort, codes]) => {
          const word = normalized(stichwort);
          const exact = word === needle;
          const prefix = word.startsWith(needle);
          const near = distanceAtMostOne(word, needle);
          const contains = word.includes(needle);
          const relevance = exact ? 100 : prefix ? 70 : contains ? 50 : near ? 30 : 0;
          return {
            stichwort: plan.snapshot.keywordLabels.get(stichwort) ?? stichwort,
            normalizedWord: stichwort,
            aktenzeichen: codes,
            relevance,
          };
        })
        .filter((entry) => entry.relevance > 0)
        .sort(
          (left, right) =>
            right.relevance - left.relevance ||
            left.normalizedWord.localeCompare(right.normalizedWord, 'de'),
        )
        .slice(0, max)
        .map(({ stichwort, aktenzeichen }) => ({ stichwort, aktenzeichen }));
      return { suchanfrage: query, treffer };
    },

    suggest_aktenzeichen(query: string, limit = 10) {
      const max = Math.min(20, Math.max(1, Math.trunc(limit)));
      const vorschlaege = plan.search.search(query, max).map(({ node, score }) => ({
        ...nodeResult(node),
        score,
      }));
      return {
        suchanfrage: query,
        mehrdeutig: vorschlaege.length > 1,
        vorschlaege,
      };
    },

    get_aktenplan_info() {
      return {
        commit: plan.snapshot.commit,
        aktiviertAm: plan.snapshot.activatedAt,
        anzahlAktenzeichen: plan.snapshot.nodes.length,
        anzahlStichwoerter: plan.snapshot.keywords.size,
        praefixe: [...new Set(plan.snapshot.nodes.map((node) => node.prefix))].sort(),
      };
    },
  });
}
