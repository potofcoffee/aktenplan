import { classifyDocument } from '../classifier/pipeline.js';
import type { ClassifierOptions, ModelClient } from '../classifier/types.js';
import type { PlanService } from '../data/index.js';
import { validateAktenzeichen } from './aktenzeichen.js';
import { buildClassifierInput } from './normalize.js';
import type { ClassificationProposal, InformationObject } from './types.js';

export interface ClassificationServiceOptions {
  readonly getPlan: () => PlanService | null;
  readonly model: ModelClient;
  readonly classifierOptions: ClassifierOptions;
}

function proposal(
  partial: Partial<ClassificationProposal> & Pick<ClassificationProposal, 'status'>,
): ClassificationProposal {
  return {
    status: partial.status,
    code: partial.code ?? null,
    title: partial.title ?? null,
    documentDate: partial.documentDate ?? null,
    tags: partial.tags ?? [],
    customFields: partial.customFields ?? [],
    documentType: partial.documentType ?? null,
    language: partial.language ?? null,
    correspondent: partial.correspondent ?? null,
    aktenzeichen: partial.aktenzeichen ?? null,
    snapshotCommit: partial.snapshotCommit ?? null,
    reason: partial.reason ?? null,
    errorCode: partial.errorCode ?? null,
    promptTokens: partial.promptTokens ?? 0,
    completionTokens: partial.completionTokens ?? 0,
  };
}

/**
 * Quellenunabhängige Klassifikation über die bestehende V3.1-Pipeline.
 * Ein Ergebnis wird nur übernommen, wenn sein Aktenzeichen im aktiven Snapshot existiert.
 */
export async function classifyInformationObject(
  object: InformationObject,
  options: ClassificationServiceOptions,
  today: string,
  signal: AbortSignal,
): Promise<ClassificationProposal> {
  if (object.alreadyClassified) {
    return proposal({
      status: 'skip',
      reason: 'Das Objekt ist in der Quelle bereits klassifiziert und wird übersprungen.',
    });
  }
  const plan = options.getPlan();
  if (!plan) {
    return proposal({
      status: 'error',
      reason: 'Der Aktenplan-Datenstand ist nicht verfügbar.',
      errorCode: 'plan_unavailable',
    });
  }
  try {
    const result = await classifyDocument(
      buildClassifierInput(object, today),
      plan,
      options.model,
      options.classifierOptions,
      signal,
    );
    const usage = options.model.usage();
    if (result.kind === 'review')
      return proposal({
        status: 'review',
        reason: result.message,
        snapshotCommit: plan.snapshot.commit,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
      });
    if (result.kind === 'technical_error')
      return proposal({
        status: 'error',
        reason: result.message,
        errorCode: result.code,
        snapshotCommit: plan.snapshot.commit,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
      });
    const checked = validateAktenzeichen(result.code, plan);
    if (!checked.ok)
      return proposal({
        status: 'review',
        reason: checked.reason,
        snapshotCommit: plan.snapshot.commit,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
      });
    return proposal({
      status: 'classified',
      code: checked.value.code,
      title: result.title,
      documentDate: result.documentDate,
      tags: result.tags,
      customFields: result.customFields,
      documentType: result.documentType,
      language: result.language,
      correspondent: result.correspondent,
      aktenzeichen: checked.value,
      snapshotCommit: plan.snapshot.commit,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
    });
  } catch (error) {
    if (signal.aborted)
      return proposal({
        status: 'error',
        reason: 'Der Lauf wurde abgebrochen.',
        errorCode: 'aborted',
      });
    void error;
    return proposal({
      status: 'error',
      reason: 'Die Klassifikation konnte nicht abgeschlossen werden.',
      errorCode: 'classification_failed',
    });
  }
}
