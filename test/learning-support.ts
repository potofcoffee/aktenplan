import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import type { AppConfig } from '../src/config/env.js';
import { createPlanService, type PlanService } from '../src/data/index.js';
import { loadSnapshot } from '../src/data/loader.js';
import { LearningStore } from '../src/learning/store.js';
import { normalizeTerm } from '../src/learning/normalize.js';
import { openDatabase } from '../src/security/database.js';

export interface TestUmgebung {
  readonly directory: string;
  readonly database: Database.Database;
  readonly config: AppConfig;
  readonly plan: PlanService;
  readonly store: LearningStore;
  aufraeumen(): Promise<void>;
}

export async function lernUmgebung(overrides: Partial<AppConfig> = {}): Promise<TestUmgebung> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-mcp-lernen-'));
  const database = await openDatabase(directory);
  const config = {
    NODE_ENV: 'test',
    APP_URL: 'https://aktenplan.example',
    APP_SECRET: 'synthetisches-geheimnis-mit-mindestens-32-zeichen',
    DATA_DIR: directory,
    CLASSIFIER_LEARNING_ENABLED: true,
    CLASSIFIER_LEARNING_EDITORS: '',
    CLASSIFIER_LEARNING_MIN_EVIDENCE: 3,
    AKTENPLAN_REPOSITORY_ID: 'synthetic/repository',
    AKTENPLAN_REPOSITORY: '',
    ABLAGE_ENABLED: false,
    ...overrides,
  } as AppConfig;
  const plan = createPlanService(await loadSnapshot('test/fixtures/synthetic', 'snapshot-c1'));
  const store = new LearningStore(database, 'synthetic/repository');
  return {
    directory,
    database,
    config,
    plan,
    store,
    async aufraeumen(): Promise<void> {
      database.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

export function benutzer(database: Database.Database, id = 'editor', isAdmin = 1): void {
  database
    .prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, ?, ?)')
    .run(id, 'Synthetische Fachredaktion', isAdmin, new Date().toISOString());
}

export function vorschlag(store: LearningStore, begriff: string, ziel: string): string {
  return store.recordProposals([
    {
      kind: 'stichwort',
      term: begriff,
      normalized: normalizeTerm(begriff),
      targetCode: ziel,
      parentCode: null,
      sources: ['fakten:objekt'],
      rationale: 'Im synthetischen Dokument belegt.',
      byModel: false,
      inDocument: true,
      independent: true,
    },
  ])[0]!;
}

export function beobachte(
  store: LearningStore,
  begriff: string,
  ziel: string,
  anzahl: number,
  prefix = 'doc',
): void {
  for (let index = 1; index <= anzahl; index += 1)
    store.recordObservation({
      repoId: store.repoId,
      term: normalizeTerm(begriff),
      termLabel: begriff,
      targetCode: ziel,
      docKey: `${prefix}-${normalizeTerm(begriff)}-${ziel}-${index}`,
      contentHmac: `${prefix}-hmac-${normalizeTerm(begriff)}-${ziel}-${index}`,
      sourceId: `${prefix}-${ziel}-${index}`,
      origin: 'produktiv',
      snapshotCommit: 'snapshot-c1',
      rationale: 'Synthetischer fachlicher Beleg.',
      proposedByModel: false,
      documentConfirmed: true,
      independentEvidence: true,
    });
}
