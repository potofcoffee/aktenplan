import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { MistralClient } from '../classifier/mistral.js';
import { parsePersonIdentities } from '../classifier/persons.js';
import type { ClassifierOptions, ModelClient } from '../classifier/types.js';
import type { AppConfig } from '../config/env.js';
import type { PlanService } from '../data/index.js';
import {
  DateiQuelle,
  DateiZiel,
  ManuelleQuelle,
  SourceRegistry,
  TargetRegistry,
} from './adapters.js';
import { classifyInformationObject } from './classification.js';
import { registerOrchestrationRoutes } from './routes.js';
import { recoverOrchestrationJobs } from './store.js';
import type { InformationObject } from './types.js';
import { tick, type JobResult, type WorkerDependencies } from './worker.js';

export interface Orchestration {
  readonly manualSource: ManuelleQuelle;
  readonly sources: SourceRegistry;
  readonly targets: TargetRegistry;
  registerRoutes(app: FastifyInstance): void;
  recover(): number;
  tick(maxJobs?: number): Promise<JobResult[]>;
  classify(
    object: InformationObject,
    signal: AbortSignal,
  ): ReturnType<typeof classifyInformationObject>;
}

function stringList(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'string')
      ? parsed
      : [];
  } catch {
    return [];
  }
}

function stringMap(raw: string): Record<string, string> {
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
}

function classifierOptions(config: AppConfig): ClassifierOptions {
  return {
    maxCandidates: config.CLASSIFIER_MAX_CANDIDATES,
    archiveMembers: stringList(config.CLASSIFIER_ARCHIVE_MEMBERS),
    aliases: stringMap(config.CLASSIFIER_ALIASES),
    timeoutMs: 60_000,
    temperature: config.CLASSIFIER_TEMPERATURE ?? 0,
    archiveFamily: config.CLASSIFIER_ARCHIVE_FAMILY ?? '',
    personIdentities: parsePersonIdentities(config.CLASSIFIER_PERSONS),
    familyPersonTag: config.CLASSIFIER_FAMILY_TAG || undefined,
  };
}

/** Baut die quellenübergreifende Ablage nur bei ausdrücklicher Aktivierung auf. */
export function createOrchestration(
  config: AppConfig,
  database: Database.Database,
  getPlan: () => PlanService | null,
): Orchestration | null {
  if (!config.ABLAGE_ENABLED) return null;
  const manualSource = new ManuelleQuelle();
  const sources = new SourceRegistry();
  sources.register('manuell', manualSource);
  if (config.ABLAGE_DATEI_QUELLE)
    sources.register('datei', new DateiQuelle(config.ABLAGE_DATEI_QUELLE));
  const targets = new TargetRegistry();
  if (config.ABLAGE_DATEI_ZIEL)
    targets.register(new DateiZiel(config.ABLAGE_DATEI_QUELLE, config.ABLAGE_DATEI_ZIEL));
  const model: ModelClient = new MistralClient(
    config.MISTRAL_API_KEY,
    config.CLASSIFIER_MODEL,
    config.CLASSIFIER_TEMPERATURE ?? 0,
  );
  const options = classifierOptions(config);
  const dependencies: WorkerDependencies = {
    database,
    getPlan,
    sources,
    targets,
    classify: (object, signal) =>
      classifyInformationObject(
        object,
        { getPlan, model, classifierOptions: options },
        new Date().toISOString().slice(0, 10),
        signal,
      ),
  };
  return {
    manualSource,
    sources,
    targets,
    registerRoutes: (app) =>
      registerOrchestrationRoutes(app, database, config, getPlan, manualSource),
    recover: () => recoverOrchestrationJobs(database),
    tick: (maxJobs = config.ABLAGE_MAX_PARALLEL) => tick(dependencies, maxJobs),
    classify: dependencies.classify,
  };
}
