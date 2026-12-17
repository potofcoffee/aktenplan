import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { PlanService } from '../data/index.js';
import type { SourceAdapter, SourceRegistry, TargetRegistry } from './adapters.js';
import { planActions } from './planning.js';
import {
  claimNextJob,
  createJob,
  dailyCost,
  failJob,
  finishJob,
  getJob,
  markAction,
  recordUsage,
  saveActions,
  saveCheckpoint,
  setProgress,
  saveIndexEntry,
  saveMailState,
} from './store.js';
import type { ClassificationProposal, FilingStrategy, InformationObject, Job } from './types.js';

export type ClassifyObject = (
  object: InformationObject,
  signal: AbortSignal,
) => Promise<ClassificationProposal>;

export interface WorkerDependencies {
  readonly database: Database.Database;
  readonly getPlan: () => PlanService | null;
  readonly classify: ClassifyObject;
  readonly sources: SourceRegistry;
  readonly targets: TargetRegistry;
  readonly timeoutMs?: number | undefined;
  readonly labelEmails?: boolean | undefined;
  readonly importAttachments?: boolean | undefined;
  readonly maxInputTokens?: number | undefined;
  readonly costLimitEuro?: number | undefined;
  readonly indexEnabled?: boolean | undefined;
  readonly defaultStrategy?: FilingStrategy | undefined;
  readonly defaultDryRun?: boolean | undefined;
}

export interface JobResult {
  readonly jobId: string;
  readonly status: 'erledigt' | 'pruefung' | 'abgebrochen' | 'fehlgeschlagen' | 'offen';
  readonly code: string | null;
}

function sameReference(job: Job, object: InformationObject): boolean {
  return (
    job.reference.kind === object.reference.kind &&
    job.reference.sourceId === object.reference.sourceId &&
    job.reference.objectId === object.reference.objectId
  );
}

function recordOutcome(
  dependencies: WorkerDependencies,
  job: Job,
  object: InformationObject,
  code: string | null,
  status: 'erledigt' | 'pruefung',
  reason: string | null,
): void {
  const { database } = dependencies;
  if (job.reference.kind === 'gmail' || job.reference.kind === 'imap')
    saveMailState(database, {
      sourceId: job.reference.sourceId,
      messageId: job.reference.objectId,
      uid: object.metadata['uid'] ?? null,
      uidvalidity: object.metadata['uidvalidity'] ?? null,
      zustand: status === 'erledigt' ? 'klassifiziert' : 'pruefung',
      aktenzeichen: code,
    });
  if (code && status === 'erledigt' && dependencies.indexEnabled)
    saveIndexEntry(database, {
      sourceKind: job.reference.kind,
      sourceId: job.reference.sourceId,
      objectId: job.reference.objectId,
      code,
      titel: object.title.slice(0, 200),
      datum: object.receivedAt.slice(0, 10),
      aclTag: object.metadata['aclTag'] ?? null,
      restricted: object.restricted,
      link: object.metadata['link'] ?? '',
      hash: createHash('sha256').update(object.content).digest('hex'),
    });
  void reason;
}

/** Verarbeitet einen reservierten Auftrag; Checkpoints enthalten keine Inhalte. */
export async function processJob(dependencies: WorkerDependencies, job: Job): Promise<JobResult> {
  const { database, classify, sources, targets, getPlan } = dependencies;
  if (job.cancelRequested) {
    finishJob(database, job.id, { status: 'abgebrochen' });
    return { jobId: job.id, status: 'abgebrochen', code: null };
  }
  const object = await sources.fetch(job.reference);
  if (!object) {
    failJob(database, job.id, 'Das Quellobjekt ist nicht verfügbar oder nicht lesbar.');
    return { jobId: job.id, status: 'offen', code: null };
  }
  if (!sameReference(job, object)) {
    failJob(database, job.id, 'Die Quellreferenz stimmt nicht mit dem Auftrag überein.');
    return { jobId: job.id, status: 'offen', code: null };
  }
  const tokenLimit = dependencies.maxInputTokens ?? 0;
  if (tokenLimit > 0 && Math.ceil(object.content.length / 4) > tokenLimit) {
    finishJob(database, job.id, {
      status: 'pruefung',
      reason: 'Der Text überschreitet das konfigurierte Tokenlimit; keine KI-Übermittlung.',
    });
    return { jobId: job.id, status: 'pruefung', code: null };
  }
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error('timeout')),
    dependencies.timeoutMs ?? 60_000,
  );
  let proposal: ClassificationProposal;
  try {
    proposal = await classify(object, controller.signal);
  } catch {
    proposal = {
      status: 'error',
      code: null,
      title: null,
      documentDate: null,
      tags: [],
      customFields: [],
      documentType: null,
      language: null,
      correspondent: null,
      aktenzeichen: null,
      snapshotCommit: null,
      reason: 'Die Klassifikation konnte nicht abgeschlossen werden.',
      errorCode: 'classification_failed',
      promptTokens: 0,
      completionTokens: 0,
    };
  } finally {
    clearTimeout(timeout);
  }
  const costEuro = ((proposal.promptTokens + proposal.completionTokens) / 1000) * 0.0015;
  recordUsage(database, job.id, {
    promptTokens: proposal.promptTokens,
    completionTokens: proposal.completionTokens,
    costEuro,
  });
  saveCheckpoint(
    database,
    job.id,
    JSON.stringify({ phase: 'klassifiziert', status: proposal.status, code: proposal.code }),
  );
  if (getJob(database, job.id)?.cancelRequested) {
    finishJob(database, job.id, { status: 'abgebrochen' });
    return { jobId: job.id, status: 'abgebrochen', code: proposal.code };
  }
  const plan = planActions({
    proposal,
    object,
    strategy: job.strategy,
    dryRun: job.dryRun,
    approvedBy: job.approvedBy,
    plan: getPlan(),
    targets: {
      paperless: targets.has('paperless'),
      datei: targets.has('datei'),
      gmail: targets.has('gmail'),
      imap: targets.has('imap'),
    },
    label: dependencies.labelEmails ?? false,
    importAttachments: dependencies.importAttachments ?? false,
  });
  saveActions(database, job.id, plan.actions);
  setProgress(
    database,
    job.id,
    plan.actions.length === 0
      ? 'klassifiziert; keine Aktion'
      : `geplant: ${plan.actions.length} Aktion(en)`,
  );
  if (proposal.status === 'error') {
    failJob(database, job.id, plan.executionBlocked ?? 'Klassifikationsfehler.');
    return { jobId: job.id, status: 'offen', code: null };
  }
  if (plan.reviewRequired) {
    const reason = plan.warnings.join(' ');
    finishJob(database, job.id, { status: 'pruefung', code: plan.code, reason });
    recordOutcome(dependencies, job, object, plan.code, 'pruefung', reason);
    return { jobId: job.id, status: 'pruefung', code: plan.code };
  }
  if (plan.executionBlocked) {
    finishJob(database, job.id, {
      status: 'pruefung',
      code: plan.code,
      reason: plan.executionBlocked,
    });
    return { jobId: job.id, status: 'pruefung', code: plan.code };
  }
  if (job.dryRun) {
    finishJob(database, job.id, { status: 'erledigt', code: plan.code, reason: 'Trockenlauf' });
    recordOutcome(dependencies, job, object, plan.code, 'erledigt', 'Trockenlauf');
    return { jobId: job.id, status: 'erledigt', code: plan.code };
  }
  const attachments = sources.attachment(job.reference);
  for (const [index, action] of plan.actions.entries()) {
    if (getJob(database, job.id)?.cancelRequested) {
      finishJob(database, job.id, { status: 'abgebrochen', code: plan.code });
      return { jobId: job.id, status: 'abgebrochen', code: plan.code };
    }
    try {
      await targets.apply(action, object, attachments ?? undefined);
      markAction(database, job.id, index, 'ausgefuehrt');
    } catch {
      markAction(database, job.id, index, 'fehlgeschlagen');
      failJob(database, job.id, 'Die Ablage im Zielsystem ist fehlgeschlagen.');
      return { jobId: job.id, status: 'offen', code: plan.code };
    }
  }
  finishJob(database, job.id, { status: 'erledigt', code: plan.code });
  recordOutcome(dependencies, job, object, plan.code, 'erledigt', null);
  return { jobId: job.id, status: 'erledigt', code: plan.code };
}

/** Meldet neue Objekte aus konfigurierten Eingangsbereichen als Aufträge; idempotent. */
export async function enqueueFromSources(
  dependencies: WorkerDependencies,
  limit: number,
): Promise<number> {
  const references = await dependencies.sources.listPending(limit);
  let created = 0;
  for (const reference of references) {
    const result = createJob(dependencies.database, {
      reference,
      purpose: 'eingang',
      profile: reference.kind === 'gmail' || reference.kind === 'imap' ? 'email' : 'datei',
      strategy: dependencies.defaultStrategy ?? 'nur-klassifizieren',
      dryRun: dependencies.defaultDryRun ?? true,
      approvedBy: null,
      requestedBy: 'scheduler',
      snapshotCommit: dependencies.getPlan()?.snapshot.commit ?? null,
    });
    if (result.created) created += 1;
  }
  return created;
}

/** Meldet neue Nachrichten eines einzelnen Postfachs bis zur konfigurierten Batch-Größe. */
export async function enqueueFromMailbox(
  dependencies: WorkerDependencies,
  source: SourceAdapter,
  sourceId: string,
  limit: number,
): Promise<number> {
  if (!source.listPending) return 0;
  const references = await source.listPending(limit);
  let created = 0;
  for (const reference of references) {
    if (reference.sourceId !== sourceId) continue;
    const result = createJob(dependencies.database, {
      reference,
      purpose: 'eingang',
      profile: 'email',
      strategy: dependencies.defaultStrategy ?? 'nur-klassifizieren',
      dryRun: dependencies.defaultDryRun ?? true,
      approvedBy: null,
      requestedBy: 'scheduler',
      snapshotCommit: dependencies.getPlan()?.snapshot.commit ?? null,
    });
    if (result.created) created += 1;
  }
  return created;
}

/** Reserviert und verarbeitet höchstens `maxJobs` fällige Aufträge. */
export async function tick(dependencies: WorkerDependencies, maxJobs = 1): Promise<JobResult[]> {
  const results: JobResult[] = [];
  const limit = dependencies.costLimitEuro ?? 0;
  if (limit > 0 && dailyCost(dependencies.database) >= limit) return results;
  for (let index = 0; index < Math.max(1, maxJobs); index += 1) {
    const job = claimNextJob(dependencies.database);
    if (!job) break;
    results.push(await processJob(dependencies, job));
  }
  return results;
}
