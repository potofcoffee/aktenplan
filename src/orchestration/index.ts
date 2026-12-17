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
import { GmailOAuth, GmailQuelle, GmailZiel, type GmailConfig } from './gmail.js';
import { ImapQuelle, ImapZiel, type ImapConfig } from './imap.js';
import { PaperlessZiel } from './paperless.js';
import { registerOrchestrationRoutes } from './routes.js';
import { hasHash, markHash, recoverOrchestrationJobs } from './store.js';
import type { InformationObject } from './types.js';
import { enqueueFromSources, tick, type JobResult, type WorkerDependencies } from './worker.js';

export interface Orchestration {
  readonly manualSource: ManuelleQuelle;
  readonly sources: SourceRegistry;
  readonly targets: TargetRegistry;
  registerRoutes(app: FastifyInstance): void;
  recover(): number;
  tick(maxJobs?: number): Promise<JobResult[]>;
  enqueue(): Promise<number>;
  readonly gmailOAuth: GmailOAuth | null;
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
    sources.register(
      'datei',
      new DateiQuelle(
        config.ABLAGE_DATEI_QUELLE,
        config.ABLAGE_DATEI_QUEUELLKENNUNG,
        config.ABLAGE_PDF_TEXT,
      ),
    );
  const gmailConfig: GmailConfig = {
    clientId: config.ABLAGE_GMAIL_CLIENT_ID,
    clientSecret: config.ABLAGE_GMAIL_CLIENT_SECRET,
    redirectUri: config.ABLAGE_GMAIL_REDIRECT_URI,
    sourceId: config.ABLAGE_GMAIL_QUELLEKENNUNG,
    labels: config.ABLAGE_GMAIL_LABELS.split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    statusLabels: config.ABLAGE_PAPERLESS_STATUS_LABELS.split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    archivedOnly: config.ABLAGE_GMAIL_MODUS === 'archiviert',
  };
  const targets = new TargetRegistry();
  const gmailOAuth =
    gmailConfig.clientId && config.ABLAGE_CREDENTIAL_SECRET
      ? new GmailOAuth(database, config.ABLAGE_CREDENTIAL_SECRET, gmailConfig)
      : null;
  if (gmailOAuth) {
    const gmail = new GmailQuelle(database, config.ABLAGE_CREDENTIAL_SECRET, gmailConfig);
    sources.register('gmail', gmail);
    targets.register(new GmailZiel(() => gmail.accessToken()));
  }
  const imapConfig: ImapConfig = {
    host: config.ABLAGE_IMAP_HOST,
    port: config.ABLAGE_IMAP_PORT,
    user: config.ABLAGE_IMAP_USER,
    password: config.ABLAGE_IMAP_PASSWORD,
    sourceId: config.ABLAGE_IMAP_QUELLEKENNUNG,
    archivOrdner: config.ABLAGE_IMAP_ARCHIV_ORDNER,
    eingangOrdner: config.ABLAGE_IMAP_EINGANG_ORDNER,
  };
  if (
    imapConfig.host &&
    imapConfig.user &&
    imapConfig.password &&
    config.ABLAGE_CREDENTIAL_SECRET
  ) {
    sources.register('imap', new ImapQuelle(database, config.ABLAGE_CREDENTIAL_SECRET, imapConfig));
    targets.register(new ImapZiel(database, config.ABLAGE_CREDENTIAL_SECRET, imapConfig));
  }
  if (config.ABLAGE_DATEI_ZIEL)
    targets.register(new DateiZiel(config.ABLAGE_DATEI_QUELLE, config.ABLAGE_DATEI_ZIEL));
  if (config.ABLAGE_PAPERLESS_URL && config.ABLAGE_PAPERLESS_TOKEN)
    targets.register(
      new PaperlessZiel(
        config.ABLAGE_PAPERLESS_URL,
        config.ABLAGE_PAPERLESS_TOKEN,
        config.ABLAGE_PAPERLESS_STATUS_LABELS.split(',')
          .map((value) => value.trim())
          .filter(Boolean),
        (url, init) => fetch(url, init),
        (hash) => hasHash(database, hash),
        (hash) => markHash(database, hash),
      ),
    );
  const options = classifierOptions(config);
  const dependencies: WorkerDependencies = {
    database,
    getPlan,
    sources,
    targets,
    labelEmails: true,
    importAttachments: Boolean(config.ABLAGE_PAPERLESS_URL),
    maxInputTokens: config.ABLAGE_TOKENLIMIT_PRO_AUFTRAG,
    costLimitEuro: config.ABLAGE_KOSTENLIMIT_EURO,
    indexEnabled: config.ABLAGE_INDEX_ENABLED,
    defaultStrategy: config.ABLAGE_STRATEGIE,
    defaultDryRun: true,
    classify: (object, signal) => {
      const model: ModelClient = new MistralClient(
        config.MISTRAL_API_KEY,
        config.CLASSIFIER_MODEL,
        config.CLASSIFIER_TEMPERATURE ?? 0,
      );
      return classifyInformationObject(
        object,
        { getPlan, model, classifierOptions: options },
        new Date().toISOString().slice(0, 10),
        signal,
      );
    },
  };
  return {
    manualSource,
    sources,
    targets,
    registerRoutes: (app) =>
      registerOrchestrationRoutes(app, database, config, getPlan, manualSource, gmailOAuth),
    recover: () => recoverOrchestrationJobs(database),
    gmailOAuth,
    tick: (maxJobs = config.ABLAGE_MAX_PARALLEL) => tick(dependencies, maxJobs),
    enqueue: () => enqueueFromSources(dependencies, config.ABLAGE_BATCH_GROESSE),
    classify: dependencies.classify,
  };
}
