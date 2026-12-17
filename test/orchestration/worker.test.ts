import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { SourceRegistry, TargetRegistry } from '../../src/orchestration/adapters.js';
import type { TargetAdapter } from '../../src/orchestration/adapters.js';
import {
  cancelJob,
  createJob,
  getJob,
  listActions,
  listAudit,
} from '../../src/orchestration/store.js';
import type {
  ClassificationProposal,
  FilingAction,
  InformationObject,
} from '../../src/orchestration/types.js';
import {
  tick,
  type ClassifyObject,
  type WorkerDependencies,
} from '../../src/orchestration/worker.js';
import { openDatabase } from '../../src/security/database.js';
import { classifiedProposal, fakeObject, fakePlan } from './support.js';

interface TestSetup {
  readonly database: Database.Database;
  readonly id: string;
  readonly applied: FilingAction[];
  readonly deps: WorkerDependencies;
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function setup(
  classify: ClassifyObject,
  object: InformationObject | null = fakeObject({
    reference: { kind: 'datei', sourceId: 'nas', objectId: 'beleg.txt' },
  }),
  target = true,
): Promise<TestSetup> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-orch-worker-'));
  directories.push(directory);
  const database = await openDatabase(directory);
  const sources = new SourceRegistry();
  sources.register('datei', { fetch: () => Promise.resolve(object) });
  const applied: FilingAction[] = [];
  const targets = new TargetRegistry();
  if (target) {
    const adapter: TargetAdapter = {
      kind: 'datei',
      apply: (action) => {
        applied.push(action);
        return Promise.resolve('P2/P21/beleg.txt');
      },
    };
    targets.register(adapter);
  }
  const { id } = createJob(database, {
    reference: { kind: 'datei', sourceId: 'nas', objectId: 'beleg.txt' },
    purpose: 'eingang',
    profile: 'datei',
    strategy: 'nur-dateiablage',
    dryRun: true,
    approvedBy: null,
    requestedBy: 'user-1',
    snapshotCommit: 'a'.repeat(40),
  });
  return {
    database,
    id,
    applied,
    deps: { database, getPlan: () => fakePlan(), classify, sources, targets },
  };
}

const classifyWith =
  (proposal: ClassificationProposal): ClassifyObject =>
  () =>
    Promise.resolve(proposal);

describe('Auftragsarbeiter', () => {
  it('führt einen Trockenlauf ohne Zieländerung aus', async () => {
    const { deps, id, applied, database } = await setup(classifyWith(classifiedProposal()));
    const result = await tick(deps);
    expect(result[0]?.status).toBe('erledigt');
    expect(applied).toEqual([]);
    expect(getJob(database, id)?.classificationCode).toBe('P21.1');
    expect(getJob(database, id)?.checkpoint).toContain('klassifiziert');
    expect(listActions(database, id)).toHaveLength(1);
    expect(listAudit(database, id).some((entry) => entry.event === 'auftrag.erledigt')).toBe(true);
  });

  it('führt eine freigegebene Ablage aus', async () => {
    const { deps, id, applied, database } = await setup(classifyWith(classifiedProposal()));
    const job = getJob(database, id);
    database
      .prepare('UPDATE orchestration_jobs SET dry_run=0, approved_by=? WHERE id=?')
      .run('user-1', id);
    expect(job?.dryRun).toBe(true);
    const result = await tick(deps);
    expect(result[0]?.status).toBe('erledigt');
    expect(applied).toHaveLength(1);
  });

  it('giebt unklare Fälle zur Prüfung zurück', async () => {
    const { deps, id, applied } = await setup(
      classifyWith({ ...classifiedProposal(), status: 'review', reason: 'Zwei Kandidaten' }),
    );
    const result = await tick(deps);
    expect(result[0]?.status).toBe('pruefung');
    expect(applied).toEqual([]);
    expect(listActions(deps.database, id)).toEqual([]);
  });

  it('verwirft erfundene Aktenzeichen', async () => {
    const { deps } = await setup(classifyWith(classifiedProposal('P99.99-999')));
    expect((await tick(deps))[0]?.status).toBe('pruefung');
  });

  it('wiederholt fehlende Quellobjekte mit Backoff', async () => {
    const { deps, id } = await setup(classifyWith(classifiedProposal()), null);
    expect((await tick(deps))[0]?.status).toBe('offen');
    expect(getJob(deps.database, id)?.nextAttemptAt).not.toBeNull();
  });

  it('beachtet einen Abbruch während der Klassifikation', async () => {
    const { deps, id } = await setup(() => Promise.resolve(classifiedProposal()));
    const classify: ClassifyObject = () => {
      cancelJob(deps.database, id, 'user-1');
      return Promise.resolve(classifiedProposal());
    };
    const result = await tick({ ...deps, classify });
    expect(result[0]?.status).toBe('abgebrochen');
    expect(getJob(deps.database, id)?.status).toBe('abgebrochen');
  });

  it('verarbeitet jeden Auftrag nur einmal', async () => {
    const { deps } = await setup(classifyWith(classifiedProposal()));
    expect(await tick(deps, 3)).toHaveLength(1);
    expect(await tick(deps, 3)).toHaveLength(0);
  });
});
