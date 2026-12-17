import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { SourceRegistry, TargetRegistry } from '../../src/orchestration/adapters.js';
import type { InformationObject } from '../../src/orchestration/types.js';
import {
  createJob,
  dailyCost,
  getJob,
  listJobs,
  recordUsage,
} from '../../src/orchestration/store.js';
import {
  enqueueFromSources,
  tick,
  type ClassifyObject,
  type WorkerDependencies,
} from '../../src/orchestration/worker.js';
import { openDatabase } from '../../src/security/database.js';
import { classifiedProposal, fakeObject, fakePlan } from './support.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface TestSetup {
  readonly database: Database.Database;
  readonly deps: WorkerDependencies;
  readonly id: string;
  readonly object: InformationObject;
  readonly calls: () => number;
}

async function setup(): Promise<TestSetup> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-limits-'));
  directories.push(directory);
  const database = await openDatabase(directory);
  const object = fakeObject({
    reference: { kind: 'datei', sourceId: 'nas', objectId: 'beleg.txt' },
    content: 'Ein langer Text, der mehrere Symbole enthält.',
  });
  const sources = new SourceRegistry();
  sources.register('datei', { fetch: () => Promise.resolve(object) });
  let classified = 0;
  const classify: ClassifyObject = () => {
    classified += 1;
    return Promise.resolve(classifiedProposal());
  };
  const deps: WorkerDependencies = {
    database,
    getPlan: () => fakePlan(),
    sources,
    targets: new TargetRegistry(),
    classify,
  };
  const { id } = createJob(database, {
    reference: object.reference,
    purpose: 'eingang',
    profile: 'datei',
    strategy: 'nur-klassifizieren',
    dryRun: true,
    approvedBy: null,
    requestedBy: 'user-1',
    snapshotCommit: 'a'.repeat(40),
  });
  return { database, deps, id, object, calls: () => classified };
}

describe('Limits, Scheduler und Verbrauch', () => {
  it('verhindert KI-Übermittlung über dem Tokenlimit', async () => {
    const { deps, id, calls } = await setup();
    const result = await tick({ ...deps, maxInputTokens: 1 });
    expect(result[0]?.status).toBe('pruefung');
    expect(calls()).toBe(0);
    expect(getJob(deps.database, id)?.reviewReason).toContain('Tokenlimit');
  });

  it('mist Tokenverbrauch und schätzt Kosten', async () => {
    const { deps, id } = await setup();
    expect((await tick(deps))[0]?.status).toBe('erledigt');
    const job = getJob(deps.database, id);
    expect(job?.promptTokens).toBe(100);
    expect(job?.completionTokens).toBe(50);
    expect(job?.costEuro).toBeGreaterThan(0);
    expect(dailyCost(deps.database)).toBeGreaterThan(0);
  });

  it('stoppt neue Aufträge bei erreichtem Tagesbudget', async () => {
    const { deps, id } = await setup();
    recordUsage(deps.database, id, { promptTokens: 0, completionTokens: 0, costEuro: 5 });
    expect(await tick({ ...deps, costLimitEuro: 1 })).toEqual([]);
  });

  it('meldet neue Objekte idempotent aus Eingangsbereichen', async () => {
    const { database, object } = await setup();
    const sources = new SourceRegistry();
    sources.register('datei', {
      fetch: () => Promise.resolve(object),
      listPending: () =>
        Promise.resolve([{ kind: 'datei' as const, sourceId: 'nas', objectId: 'neu.txt' }]),
    });
    const deps: WorkerDependencies = {
      database,
      getPlan: () => fakePlan(),
      sources,
      targets: new TargetRegistry(),
      classify: () => Promise.resolve(classifiedProposal()),
    };
    expect(await enqueueFromSources(deps, 10)).toBe(1);
    expect(await enqueueFromSources(deps, 10)).toBe(0);
    expect(listJobs(database)).toHaveLength(2);
  });
});
