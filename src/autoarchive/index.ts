import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { KiClient } from '../classifier/ki-client.js';
import { parsePersonIdentities } from '../classifier/persons.js';
import { classifyDocument } from '../classifier/pipeline.js';
import type { ClassifierOptions } from '../classifier/types.js';
import type { AppConfig } from '../config/env.js';
import type { PlanService } from '../data/index.js';
import { autoArchiveConfig } from './config.js';
import { createAutoArchiveRoutes } from './routes.js';
import { PaperlessClient } from './paperless-client.js';
import { processJob, type ClassifyFn, type ProcessorDependencies } from './processor.js';
import { enqueueFailedReclassifications, enqueueReclassifications } from './reclassify.js';
import {
  claimNext,
  createJob,
  jobCounts,
  listReview,
  recoverAutoArchive,
  recordAudit,
} from './store.js';
import type { AutoArchiveConfig, ReviewEintrag } from './types.js';

export interface AutoArchivierung {
  readonly config: AutoArchiveConfig;
  registerRoutes(app: FastifyInstance): void;
  recover(): number;
  enqueue(): Promise<number>;
  tick(maxJobs?: number): Promise<number>;
  reclassify(): { readonly geprueft: number; readonly vorgemerkt: number };
  requeueFailed(): { readonly geprueft: number; readonly vorgemerkt: number };
  readonly status: () => Readonly<Record<string, number>>;
  readonly review: () => readonly ReviewEintrag[];
}

function classifierOptions(config: AppConfig): ClassifierOptions {
  const parseArray = (raw: string): string[] => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')
        ? parsed
        : [];
    } catch {
      return [];
    }
  };
  const parseMap = (raw: string): Record<string, string> => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? Object.fromEntries(
            Object.entries(parsed).filter(
              (entry): entry is [string, string] => typeof entry[1] === 'string',
            ),
          )
        : {};
    } catch {
      return {};
    }
  };
  return {
    maxCandidates: config.CLASSIFIER_MAX_CANDIDATES,
    archiveMembers: parseArray(config.CLASSIFIER_ARCHIVE_MEMBERS),
    aliases: parseMap(config.CLASSIFIER_ALIASES),
    timeoutMs: 60_000,
    temperature: config.CLASSIFIER_TEMPERATURE ?? 0,
    archiveFamily: config.CLASSIFIER_ARCHIVE_FAMILY ?? '',
    personIdentities: parsePersonIdentities(config.CLASSIFIER_PERSONS),
    familyPersonTag: config.CLASSIFIER_FAMILY_TAG || undefined,
    mode: config.CLASSIFIER_MODE === 'strict' ? 'strict' : 'best-effort',
    fallbackCode: config.CLASSIFIER_FALLBACK_CODE || undefined,
  };
}

/**
 * Baut den Abschlussmechanismus nur bei ausdrücklicher Aktivierung. Die
 * Produktivkonfiguration wird durch die Umsetzung dieses Issues nicht geändert.
 */
export function createAutoArchivierung(
  config: AppConfig,
  database: Database.Database,
  getPlan: () => PlanService | null,
): AutoArchivierung | null {
  if (!config.AUTOARCHIVE_ENABLED) return null;
  const settings = autoArchiveConfig(config);
  const client = new PaperlessClient(settings.paperlessUrl, settings.paperlessToken);
  const options = classifierOptions(config);
  const classify: ClassifyFn = (input, signal, trace) => {
    const plan = getPlan();
    if (!plan) throw new Error('Kein akzeptierter Aktenplan-Snapshot verfügbar.');
    const model = new KiClient(
      config.KI_API_KEY,
      config.CLASSIFIER_MODEL,
      config.CLASSIFIER_TEMPERATURE ?? 0,
      config.KI_BASE_URL,
    );
    return classifyDocument(input, plan, model, options, signal, trace);
  };
  const abhängigkeiten: ProcessorDependencies = {
    database,
    config: settings,
    getPlan,
    client,
    classify,
  };
  const steuerung = {
    enqueue: async (): Promise<number> => {
      let erzeugt = 0;
      const trigger = await client.listDocumentsByTag(settings.triggerTag, settings.batchGroesse);
      for (const documentId of trigger) {
        const job = createJob(
          database,
          { documentId, zweck: 'eingang', dryRun: settings.trockenlauf },
          settings.maxVersuche,
        );
        if (job.status === 'offen') erzeugt += 1;
      }
      if (settings.testTag && settings.testTag !== settings.triggerTag) {
        const tests = await client.listDocumentsByTag(settings.testTag, settings.batchGroesse);
        for (const documentId of tests) {
          const job = createJob(
            database,
            { documentId, zweck: 'test', dryRun: settings.trockenlauf },
            settings.maxVersuche,
          );
          if (job.status === 'offen') erzeugt += 1;
        }
      }
      if (erzeugt > 0)
        recordAudit(database, {
          actor: 'scheduler',
          documentId: 0,
          aktion: 'eingang_erkannt',
          detail: `Anzahl ${erzeugt}`,
        });
      return erzeugt;
    },
  };
  return {
    config: settings,
    registerRoutes: (app): void =>
      createAutoArchiveRoutes(app, database, config, settings, getPlan, steuerung),
    recover: (): number => recoverAutoArchive(database),
    enqueue: steuerung.enqueue,
    tick: async (maxJobs = settings.maxParallel): Promise<number> => {
      let verarbeitet = 0;
      for (let index = 0; index < maxJobs; index += 1) {
        const job = claimNext(database, new Date());
        if (!job) break;
        const result = await processJob(job, abhängigkeiten);
        if (!result.wiederholen) verarbeitet += 1;
      }
      return verarbeitet;
    },
    reclassify: (): { geprueft: number; vorgemerkt: number } =>
      enqueueReclassifications(database, settings, getPlan),
    requeueFailed: (): { geprueft: number; vorgemerkt: number } =>
      enqueueFailedReclassifications(database, settings, getPlan),
    status: (): Readonly<Record<string, number>> => jobCounts(database),
    review: (): readonly ReviewEintrag[] => listReview(database, 100),
  };
}
