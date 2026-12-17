import type { PlanService } from '../data/index.js';
import type { ResolvedAktenzeichen } from './types.js';

export type AktenzeichenValidation =
  | { readonly ok: true; readonly value: ResolvedAktenzeichen }
  | { readonly ok: false; readonly reason: string };

const MAX_PATH_DEPTH = 32;

/** Entfernt Zeichen, die in Datei- oder Labelnamen nicht sicher verwendet werden können. */
export function safeSegment(value: string): string {
  const cleaned = value
    .normalize('NFKD')
    .replace(/[\u0000-\u001f\u007f]/gu, '')
    .replace(/[\\/:*?"<>|]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim();
  return cleaned.slice(0, 100);
}

function pathFor(plan: PlanService, code: string): readonly { code: string; title: string }[] {
  const path: { code: string; title: string }[] = [];
  const visited = new Set<string>();
  let current = plan.snapshot.byCode.get(code);
  while (current && visited.size < MAX_PATH_DEPTH) {
    if (visited.has(current.code)) break;
    visited.add(current.code);
    path.unshift({ code: current.code, title: current.title });
    if (!current.parentCode) break;
    current = plan.snapshot.byCode.get(current.parentCode);
  }
  return path;
}

/**
 * Prüft ein Aktenzeichen ausschließlich gegen den aktiven, validierten Snapshot.
 * Frei erfundene oder nicht mehr vorhandene Codes werden nie akzeptiert.
 */
export function validateAktenzeichen(
  code: string | null | undefined,
  plan: PlanService,
): AktenzeichenValidation {
  const trimmed = typeof code === 'string' ? code.trim() : '';
  if (!trimmed)
    return { ok: false, reason: 'Es wurde kein Aktenzeichen für die Ablage vorgeschlagen.' };
  if (!/^[^\s\u0000-\u001f\u007f]{1,128}$/u.test(trimmed))
    return { ok: false, reason: 'Das vorgeschlagene Aktenzeichen hat ein ungültiges Format.' };
  const node = plan.snapshot.byCode.get(trimmed);
  if (!node)
    return {
      ok: false,
      reason: `Das Aktenzeichen ${trimmed} ist im aktiven Aktenplan nicht vorhanden.`,
    };
  const path = pathFor(plan, node.code);
  const folderPath = path
    .map((entry) => {
      const label = safeSegment(entry.title);
      return label && label !== entry.code ? `${entry.code} - ${label}` : entry.code;
    })
    .join('/');
  return {
    ok: true,
    value: {
      code: node.code,
      title: node.title,
      kind: node.kind,
      path,
      folderPath: folderPath || node.code,
    },
  };
}

/** Konkrete Ablagepositionen sind Einzelakten; Gruppen und Sachgruppen brauchen Prüfung. */
export function requiresManualReview(value: ResolvedAktenzeichen): boolean {
  return value.kind !== 'file';
}
