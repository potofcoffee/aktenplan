import type { PlanService } from '../data/index.js';
import { requiresManualReview, validateAktenzeichen } from './aktenzeichen.js';
import type {
  ActionPlan,
  ClassificationProposal,
  FilingAction,
  FilingStrategy,
  InformationObject,
} from './types.js';

export interface PlanningContext {
  readonly proposal: ClassificationProposal;
  readonly object: InformationObject;
  readonly strategy: FilingStrategy;
  readonly dryRun: boolean;
  readonly approvedBy: string | null;
  readonly plan: PlanService | null;
  readonly targets: { readonly paperless: boolean; readonly datei: boolean };
}

function blocked(
  plan: Omit<ActionPlan, 'actions'> & { readonly actions?: readonly FilingAction[] },
): ActionPlan {
  return { actions: [], ...plan };
}

/**
 * Determinstische Ableitung erlaubter Aktionen aus einem geprüften Klassifikationsergebnis.
 * Die KI bestimmt nie direkt eine Aktion; Regeln und Freigaben entscheiden.
 */
export function planActions(context: PlanningContext): ActionPlan {
  const { proposal, strategy, dryRun, approvedBy } = context;
  if (proposal.status === 'skip')
    return blocked({
      dryRun,
      approvedBy,
      reviewRequired: false,
      executionBlocked: null,
      warnings: proposal.reason ? [proposal.reason] : [],
      code: proposal.code,
      folderPath: null,
    });
  if (proposal.status === 'review')
    return blocked({
      dryRun,
      approvedBy,
      reviewRequired: true,
      executionBlocked: null,
      warnings: [proposal.reason ?? 'Die Zuordnung ist unklar und muss geprüft werden.'],
      code: null,
      folderPath: null,
    });
  if (proposal.status === 'error')
    return blocked({
      dryRun,
      approvedBy,
      reviewRequired: false,
      executionBlocked: proposal.reason ?? 'Die Klassifikation war nicht erfolgreich.',
      warnings: [],
      code: null,
      folderPath: null,
    });

  const plan = context.plan;
  if (!plan)
    return blocked({
      dryRun,
      approvedBy,
      reviewRequired: true,
      executionBlocked: null,
      warnings: ['Der Aktenplan-Datenstand ist nicht verfügbar.'],
      code: null,
      folderPath: null,
    });
  const checked = validateAktenzeichen(proposal.code, plan);
  if (!checked.ok)
    return blocked({
      dryRun,
      approvedBy,
      reviewRequired: true,
      executionBlocked: null,
      warnings: [checked.reason],
      code: null,
      folderPath: null,
    });
  if (strategy === 'manuelle-pruefung')
    return blocked({
      dryRun,
      approvedBy,
      reviewRequired: true,
      executionBlocked: null,
      warnings: ['Für diesen Auftrag ist eine manuelle Prüfung konfiguriert.'],
      code: checked.value.code,
      folderPath: checked.value.folderPath,
    });

  const wantsPaperless = strategy === 'nur-paperless' || strategy === 'beides';
  const wantsDatei = strategy === 'nur-dateiablage' || strategy === 'beides';
  if (wantsPaperless && !context.targets.paperless)
    return blocked({
      dryRun,
      approvedBy,
      reviewRequired: true,
      executionBlocked: null,
      warnings: ['Für die Paperless-Ablage ist kein Ziel konfiguriert.'],
      code: checked.value.code,
      folderPath: checked.value.folderPath,
    });
  if (wantsDatei && !context.targets.datei)
    return blocked({
      dryRun,
      approvedBy,
      reviewRequired: true,
      executionBlocked: null,
      warnings: ['Für die Dateiablage ist kein Ziel konfiguriert.'],
      code: checked.value.code,
      folderPath: checked.value.folderPath,
    });
  if ((wantsPaperless || wantsDatei) && requiresManualReview(checked.value))
    return blocked({
      dryRun,
      approvedBy,
      reviewRequired: true,
      executionBlocked: null,
      warnings: [
        'Das Aktenzeichen bezeichnet keine konkrete Einzelakte; die Ablage braucht eine Prüfung.',
      ],
      code: checked.value.code,
      folderPath: checked.value.folderPath,
    });

  const path = checked.value.path.map((entry) => entry.code);
  const actions: FilingAction[] = [];
  if (wantsPaperless)
    actions.push({
      type: 'paperless.assign',
      code: checked.value.code,
      path,
      documentDate: proposal.documentDate,
    });
  if (wantsDatei)
    actions.push({ type: 'file.file', path, objectId: context.object.reference.objectId });
  return {
    actions,
    dryRun,
    approvedBy,
    reviewRequired: false,
    executionBlocked:
      !dryRun && actions.length > 0 && approvedBy === null
        ? 'Für Änderungen an Zielsystemen ist eine ausdrückliche Freigabe erforderlich.'
        : null,
    warnings: [],
    code: checked.value.code,
    folderPath: checked.value.folderPath,
  };
}
