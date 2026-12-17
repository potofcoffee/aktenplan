import type { PlanService } from '../data/index.js';
import { requiresManualReview, safeSegment, validateAktenzeichen } from './aktenzeichen.js';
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
  readonly targets: {
    readonly paperless: boolean;
    readonly datei: boolean;
    readonly gmail: boolean;
    readonly imap: boolean;
  };
  readonly label?: boolean | undefined;
  readonly importAttachments?: boolean | undefined;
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
  const isMail = context.object.profile === 'email' || context.object.profile === 'anhang';
  if (wantsPaperless) {
    const attachmentId = context.object.metadata['attachmentId'];
    const hash = context.object.metadata['hash'];
    if (isMail && context.importAttachments && attachmentId && hash)
      actions.push({
        type: 'paperless.import',
        objectId: context.object.reference.objectId,
        attachmentId,
        hash,
        code: checked.value.code,
        path,
      });
    else if (isMail)
      return blocked({
        dryRun,
        approvedBy,
        reviewRequired: true,
        executionBlocked: null,
        warnings: [
          'Für E-Mails ist ohne bestätigten Anhangsimport keine Paperless-Ablage möglich.',
        ],
        code: checked.value.code,
        folderPath: checked.value.folderPath,
      });
    else
      actions.push({
        type: 'paperless.assign',
        code: checked.value.code,
        path,
        documentDate: proposal.documentDate,
      });
  }
  if (
    context.label &&
    (context.object.profile === 'email' || context.object.profile === 'anhang')
  ) {
    if (!context.targets.gmail)
      return blocked({
        dryRun,
        approvedBy,
        reviewRequired: true,
        executionBlocked: null,
        warnings: ['Für hierarchische E-Mail-Labels ist kein Gmail-Ziel konfiguriert.'],
        code: checked.value.code,
        folderPath: checked.value.folderPath,
      });
    actions.push({
      type: 'gmail.label',
      messageId: context.object.reference.objectId,
      labelNames: checked.value.path.map(
        (entry) => `${entry.code} - ${safeSegment(entry.title) || entry.code}`,
      ),
    });
  }
  if (wantsDatei) {
    if (context.object.reference.kind === 'imap') {
      if (!context.targets.imap)
        return blocked({
          dryRun,
          approvedBy,
          reviewRequired: true,
          executionBlocked: null,
          warnings: ['Für die IMAP-Ablage ist kein Ziel konfiguriert.'],
          code: checked.value.code,
          folderPath: checked.value.folderPath,
        });
      actions.push({
        type: 'imap.move',
        objectId: context.object.reference.objectId,
        path,
        uidvalidity: context.object.metadata['uidvalidity'] ?? null,
      });
    } else {
      actions.push({ type: 'file.file', path, objectId: context.object.reference.objectId });
    }
  }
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
