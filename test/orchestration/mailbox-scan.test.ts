import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlanService } from '../../src/data/index.js';
import { SourceRegistry, TargetRegistry } from '../../src/orchestration/adapters.js';
import { enqueueFromMailbox } from '../../src/orchestration/worker.js';
import type { SourceReference } from '../../src/orchestration/types.js';
import { openDatabase } from '../../src/security/database.js';
import { fakePlan } from './support.js';

let directory: string;
let database: Database.Database;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-mailbox-scan-'));
  database = await openDatabase(directory);
});
afterEach(async () => {
  database.close();
  await rm(directory, { recursive: true, force: true });
});

describe('Postfachbezogenes Scannen', () => {
  it('erzeugt höchstens die konfigurierte Anzahl Aufträge je Postfach', async () => {
    const dependencies = {
      database,
      getPlan: (): PlanService => fakePlan(),
      sources: new SourceRegistry(),
      targets: new TargetRegistry(),
      defaultStrategy: 'nur-klassifizieren' as const,
      defaultDryRun: true,
      classify: (): never => {
        throw new Error('Im Scan-Test nicht verwendet');
      },
    };
    const source = {
      listPending: (limit: number): Promise<readonly SourceReference[]> =>
        Promise.resolve(
          [1, 2, 3, 4].slice(0, limit).map((nummer) => ({
            kind: 'gmail' as const,
            sourceId: 'postfach-eins',
            objectId: `nachricht-${nummer}`,
          })),
        ),
    };
    expect(await enqueueFromMailbox(dependencies, source, 'postfach-eins', 2)).toBe(2);
    const rows = database
      .prepare('SELECT source_id, object_id, dry_run FROM orchestration_jobs ORDER BY object_id')
      .all() as Array<{ source_id: string; object_id: string; dry_run: number }>;
    expect(rows.map((row) => row.object_id)).toEqual(['nachricht-1', 'nachricht-2']);
    expect(rows.every((row) => row.source_id === 'postfach-eins' && row.dry_run === 1)).toBe(true);
  });

  it('ignoriert Referenzen anderer Postfächer', async () => {
    const dependencies = {
      database,
      getPlan: (): PlanService => fakePlan(),
      sources: new SourceRegistry(),
      targets: new TargetRegistry(),
      defaultStrategy: 'nur-klassifizieren' as const,
      defaultDryRun: true,
      classify: (): never => {
        throw new Error('Im Scan-Test nicht verwendet');
      },
    };
    const source = {
      listPending: (): Promise<readonly SourceReference[]> =>
        Promise.resolve([{ kind: 'gmail' as const, sourceId: 'fremd', objectId: 'nachricht-1' }]),
    };
    expect(await enqueueFromMailbox(dependencies, source, 'postfach-eins', 10)).toBe(0);
  });
});
