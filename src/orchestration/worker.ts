import type Database from 'better-sqlite3';
import type { PlanService } from '../data/index.js';
import type { SourceRegistry, TargetRegistry } from './adapters.js';
import { planActions } from './planning.js';
import {
  claimNextJob,
  failJob,
  finishJob,
  getJob,
  markAction,
  saveActions,
  saveCheckpoint,
} from './store.js';
import type { ClassificationProposal, InformationObject, Job } from './types.js';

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
    };
  } finally {
    clearTimeout(timeout);
  }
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
    targets: { paperless: targets.has('paperless'), datei: targets.has('datei') },
  });
  saveActions(database, job.id, plan.actions);
  if (proposal.status === 'error') {
    failJob(database, job.id, plan.executionBlocked ?? 'Klassifikationsfehler.');
    return { jobId: job.id, status: 'offen', code: null };
  }
  if (plan.reviewRequired) {
    finishJob(database, job.id, {
      status: 'pruefung',
      code: plan.code,
      reason: plan.warnings.join(' '),
    });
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
    return { jobId: job.id, status: 'erledigt', code: plan.code };
  }
  for (const [index, action] of plan.actions.entries()) {
    if (getJob(database, job.id)?.cancelRequested) {
      finishJob(database, job.id, { status: 'abgebrochen', code: plan.code });
      return { jobId: job.id, status: 'abgebrochen', code: plan.code };
    }
    try {
      await targets.apply(action, object);
      markAction(database, job.id, index, 'ausgefuehrt');
    } catch {
      markAction(database, job.id, index, 'fehlgeschlagen');
      failJob(database, job.id, 'Die Ablage im Zielsystem ist fehlgeschlagen.');
      return { jobId: job.id, status: 'offen', code: plan.code };
    }
  }
  finishJob(database, job.id, { status: 'erledigt', code: plan.code });
  return { jobId: job.id, status: 'erledigt', code: plan.code };
}

/** Reserviert und verarbeitet höchstens `maxJobs` fällige Aufträge. */
export async function tick(dependencies: WorkerDependencies, maxJobs = 1): Promise<JobResult[]> {
  const results: JobResult[] = [];
  for (let index = 0; index < Math.max(1, maxJobs); index += 1) {
    const job = claimNextJob(dependencies.database);
    if (!job) break;
    results.push(await processJob(dependencies, job));
  }
  return results;
}
