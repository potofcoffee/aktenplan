import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/security/database.js';
import {
  cancelJob,
  claimNextJob,
  createJob,
  failJob,
  finishJob,
  getJob,
  jobCounts,
  listActions,
  listAudit,
  listJobs,
  pauseJob,
  recoverOrchestrationJobs,
  resumeJob,
  saveActions,
} from '../../src/orchestration/store.js';
import type { CreateJobInput } from '../../src/orchestration/types.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function database(): Promise<Database.Database> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-orch-store-'));
  directories.push(directory);
  return openDatabase(directory);
}

function input(overrides: Partial<CreateJobInput> = {}): CreateJobInput {
  return {
    reference: { kind: 'datei', sourceId: 'nas', objectId: 'posteingang/a.txt' },
    purpose: 'eingang',
    profile: 'datei',
    strategy: 'nur-klassifizieren',
    dryRun: true,
    approvedBy: null,
    requestedBy: 'user-1',
    snapshotCommit: 'a'.repeat(40),
    ...overrides,
  };
}

describe('Auftragsspeicher', () => {
  it('verhindert doppelte Aufträge für dieselbe Quellreferenz', async () => {
    const db = await database();
    const first = createJob(db, input());
    const second = createJob(db, input());
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
    expect(listJobs(db)).toHaveLength(1);
    expect(listAudit(db, first.id).some((entry) => entry.event === 'auftrag.erstellt')).toBe(true);
  });

  it('bevorzugt laufende Archivpflege vor Altbeständen', async () => {
    const db = await database();
    createJob(
      db,
      input({
        purpose: 'aufraumen',
        reference: { kind: 'datei', sourceId: 'nas', objectId: 'alt/b.txt' },
      }),
    );
    createJob(db, input());
    const claimed = claimNextJob(db);
    expect(claimed?.purpose).toBe('eingang');
    expect(claimed?.status).toBe('laufend');
    expect(claimed?.attempts).toBe(1);
  });

  it('pausiert, setzt fort und bricht ab', async () => {
    const db = await database();
    const { id } = createJob(db, input());
    expect(pauseJob(db, id, 'user-1')).toBe(true);
    expect(claimNextJob(db)).toBeNull();
    expect(resumeJob(db, id, 'user-1')).toBe(true);
    expect(claimNextJob(db)?.id).toBe(id);
    expect(cancelJob(db, id, 'user-1')).toBe(true);
    expect(getJob(db, id)?.cancelRequested).toBe(true);
    expect(claimNextJob(db)).toBeNull();
    expect(jobCounts(db).laufend).toBe(1);
  });

  it('verwendet exponentielles Backoff und gibt nach dem Maximum auf', async () => {
    const db = await database();
    const { id } = createJob(db, input({ maxAttempts: 2 }));
    claimNextJob(db);
    failJob(db, id, 'Klassifikationsfehler.');
    let job = getJob(db, id);
    expect(job?.status).toBe('offen');
    expect(Date.parse(job?.nextAttemptAt ?? '')).toBeGreaterThan(Date.now());
    db.prepare('UPDATE orchestration_jobs SET next_attempt_at=NULL WHERE id=?').run(id);
    claimNextJob(db);
    failJob(db, id, 'Klassifikationsfehler.');
    job = getJob(db, id);
    expect(job?.status).toBe('fehlgeschlagen');
    expect(job?.finishedAt).not.toBeNull();
  });

  it('nimmt reservierte Aufträge nach einem Neustart wieder auf', async () => {
    const db = await database();
    const { id } = createJob(db, input());
    claimNextJob(db);
    expect(recoverOrchestrationJobs(db)).toBe(1);
    expect(getJob(db, id)?.status).toBe('offen');
    expect(listAudit(db, id).some((entry) => entry.event === 'auftrag.wiederaufgenommen')).toBe(
      true,
    );
  });

  it('speichert Aktionen ohne Inhalte und schließt Aufträge ab', async () => {
    const db = await database();
    const { id } = createJob(db, input());
    claimNextJob(db);
    saveActions(db, id, [
      { type: 'file.file', path: ['P2', 'P21'], objectId: 'posteingang/a.txt' },
    ]);
    expect(listActions(db, id)[0]?.type).toBe('file.file');
    expect(finishJob(db, id, { status: 'erledigt', code: 'P21.1' })).toBe(true);
    expect(getJob(db, id)?.classificationCode).toBe('P21.1');
    expect(finishJob(db, id, { status: 'erledigt' })).toBe(false);
  });
});
