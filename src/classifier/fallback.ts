import type { PlanService } from '../data/index.js';
import type { PlanNode } from '../data/types.js';
import type { ClassificationCandidate, DocumentFacts, FallbackKind } from './types.js';

export interface FallbackSelection {
  readonly code: string;
  readonly node: PlanNode;
  readonly kind: FallbackKind;
  readonly reason: string;
  readonly alternatives: readonly string[];
}

export interface FallbackInput {
  readonly plan: PlanService;
  readonly facts: DocumentFacts;
  readonly offered: readonly ClassificationCandidate[];
  /** Konfigurierte, gegen den Snapshot geprüfte Auffangposition. */
  readonly fallbackCode?: string | null | undefined;
  /** Suchdiagnose zur besseren Bewertung, optional für reine Aufrufer. */
  readonly diagnostics?: readonly { readonly code: string; readonly ownEvidence?: number }[];
}

/** Validiert die konfigurierte Auffangposition gegen den aktiven Snapshot. */
export function validateFallbackCode(
  plan: PlanService,
  fallbackCode: string | null | undefined,
): PlanNode | null {
  const code = fallbackCode?.trim();
  if (!code) return null;
  const node = plan.snapshot.byCode.get(code);
  if (!node) return null;
  // Eine Auffangposition ist eine ablagefähige Gruppe, Sachgruppe oder Untergruppe;
  // Einzelakten werden niemals als generischer Auffang erfunden oder verwendet.
  return node.kind === 'file' ? null : node;
}

function isFilingCapable(node: PlanNode): boolean {
  return node.kind !== 'file';
}

function parentsOf(plan: PlanService, code: string): PlanNode[] {
  const result: PlanNode[] = [];
  let parentCode = plan.snapshot.byCode.get(code)?.parentCode ?? null;
  const seen = new Set<string>();
  while (parentCode && !seen.has(parentCode)) {
    seen.add(parentCode);
    const parent = plan.snapshot.byCode.get(parentCode);
    if (!parent) break;
    result.push(parent);
    parentCode = parent.parentCode;
  }
  return result;
}

function nearestFilingParent(plan: PlanService, code: string): PlanNode | null {
  return parentsOf(plan, code).find((node) => isFilingCapable(node)) ?? null;
}

function commonFilingAncestor(plan: PlanService, codes: readonly string[]): PlanNode | null {
  if (codes.length < 2) return null;
  const chains = codes.map((code) => {
    const node = plan.snapshot.byCode.get(code);
    return node ? [node, ...parentsOf(plan, code)] : [];
  });
  if (chains.some((chain) => chain.length === 0)) return null;
  const first = chains[0] ?? [];
  const common = first.find(
    (candidate) =>
      isFilingCapable(candidate) &&
      chains.every((chain) => chain.some((node) => node.code === candidate.code)),
  );
  return common ?? null;
}

function candidateScore(
  candidate: ClassificationCandidate,
  diagnostics?: readonly { readonly code: string; readonly ownEvidence?: number }[],
): number {
  const diag = diagnostics?.find((entry) => entry.code === candidate.code);
  const own =
    diag?.ownEvidence ??
    (candidate.evidenceParts
      ? candidate.evidenceParts.exactKeyword +
        candidate.evidenceParts.wholeWord +
        candidate.evidenceParts.partialWord +
        candidate.evidenceParts.labelMatch +
        candidate.evidenceParts.ancestorMatch +
        candidate.evidenceParts.objectIdentification
      : candidate.evidence);
  const preselect = candidate.evidenceParts?.modelPreselect ?? 0;
  const specificity = candidate.evidenceParts?.exactKeyword ?? 0;
  return own * 100 + preselect * 10 + specificity + candidate.evidence;
}

function plausibleCandidates(input: FallbackInput): ClassificationCandidate[] {
  const { plan, facts } = input;
  return input.offered.filter((candidate) => {
    const node = plan.snapshot.byCode.get(candidate.code);
    if (!node) return false;
    if (node.kind === 'file') {
      const explicit = facts.suggestedPositions?.includes(node.code) === true;
      return facts.objects.length > 0 || explicit;
    }
    return true;
  });
}

/**
 * Deterministischer fachlicher Rückfall. Es wird niemals ein lexikografischer
 * Zufallsentscheid getroffen: eindeutig beste belegte Position, bei gleichwertigen
 * Unterpositionen die nächste gültige Oberposition, sonst die konfigurierte und im
 * Snapshot validierte Auffangposition. Ohne zulässige Wahl bleibt null (Prüfstatus).
 */
export function selectFallback(input: FallbackInput): FallbackSelection | null {
  const validFallback = validateFallbackCode(input.plan, input.fallbackCode);
  const plausible = plausibleCandidates(input);
  const alternatives = plausible
    .slice()
    .sort((a, b) => candidateScore(b, input.diagnostics) - candidateScore(a, input.diagnostics))
    .slice(0, 5)
    .map((candidate) => candidate.code);

  if (plausible.length === 0) {
    return validFallback
      ? {
          code: validFallback.code,
          node: validFallback,
          kind: 'fallback-position',
          reason: 'no_plausible_candidate',
          alternatives: [],
        }
      : null;
  }

  const scored = plausible
    .map((candidate) => ({ candidate, score: candidateScore(candidate, input.diagnostics) }))
    .sort((a, b) => b.score - a.score);
  const topScore = scored[0]?.score ?? 0;
  const tied = scored.filter((entry) => entry.score === topScore).map((entry) => entry.candidate);
  if (tied.length === 1) {
    const top = tied[0]!;
    const node = input.plan.snapshot.byCode.get(top.code);
    if (node) {
      if (
        node.kind === 'file' &&
        top.code &&
        input.facts.objects.length === 0 &&
        !input.facts.suggestedPositions?.includes(node.code)
      ) {
        const parent = nearestFilingParent(input.plan, node.code);
        if (parent)
          return {
            code: parent.code,
            node: parent,
            kind: 'parent',
            reason: 'file_without_object',
            alternatives: alternatives.filter((code) => code !== parent.code),
          };
      } else {
        return {
          code: node.code,
          node,
          kind: 'best-evidence',
          reason: 'unique_best_evidence',
          alternatives: alternatives.filter((code) => code !== node.code),
        };
      }
    }
  }

  const common = commonFilingAncestor(
    input.plan,
    tied.map((candidate) => candidate.code),
  );
  if (common) {
    return {
      code: common.code,
      node: common,
      kind: 'parent',
      reason: 'equal_candidates_parent',
      alternatives: tied.map((candidate) => candidate.code).filter((code) => code !== common.code),
    };
  }

  if (validFallback) {
    return {
      code: validFallback.code,
      node: validFallback,
      kind: 'fallback-position',
      reason: 'equal_candidates_without_parent',
      alternatives,
    };
  }
  return null;
}

/** Nächstgeeignete ablagefähige Oberposition für eine ungültige oder nicht zulässige Einzelakte. */
export function filingParentFallback(
  plan: PlanService,
  code: string,
  fallbackCode?: string | null,
): FallbackSelection | null {
  const parent = nearestFilingParent(plan, code);
  if (parent)
    return {
      code: parent.code,
      node: parent,
      kind: 'parent',
      reason: 'filing_parent_fallback',
      alternatives: [],
    };
  const validFallback = validateFallbackCode(plan, fallbackCode);
  return validFallback
    ? {
        code: validFallback.code,
        node: validFallback,
        kind: 'fallback-position',
        reason: 'fallback_position',
        alternatives: [],
      }
    : null;
}

export type { FallbackKind };
