import { describe, expect, it } from 'vitest';
import {
  addReview,
  claimNext,
  createJob,
  finishJob,
  getJob,
  jobCounts,
  listAudit,
  listJobs,
  listReview,
  listStaleJobs,
  markReviewDone,
  recordAudit,
  recoverAutoArchive,
  savePhase,
  scheduleRetry,
} from '../../src/autoarchive/store.js';
import { testData } from './support.js';

describe('Autoarchivierungsspeicher', () => {
  it('legt je Dokument und Zweck genau einen Auftrag an', () => {
    const database = testData();
    const first = createJob(database, { documentId: 1, zweck: 'eingang', dryRun: true }, 3);
    const second = createJob(database, { documentId: 1, zweck: 'eingang', dryRun: true }, 3);
    expect(second.id).toBe(first.id);
    expect(listJobs(database)).toHaveLength(1);
    expect(first.dryRun).toBe(true);
  });

  it('reserviert atomar und erhöht die Versuche', () => {
    const database = testData();
    createJob(database, { documentId: 1, zweck: 'eingang', dryRun: false }, 3);
    const claimed = claimNext(database, new Date('2026-12-18T12:00:00Z'));
    expect(claimed?.status).toBe('in_arbeit');
    expect(claimed?.attempts).toBe(1);
    expect(claimNext(database, new Date('2026-12-18T12:00:00Z'))).toBeNull();
    expect(recoverAutoArchive(database)).toBe(1);
    expect(claimNext(database, new Date('2026-12-18T12:00:01Z'))?.attempts).toBe(2);
  });

  it('plant Wiederholungen mit Backoff und beendet Aufträge ohne falschen Erfolg', () => {
    const database = testData();
    const job = createJob(database, { documentId: 5, zweck: 'eingang', dryRun: false }, 3);
    scheduleRetry(database, job.id, 'netzwerk', 60_000, new Date('2026-12-18T12:00:00Z'));
    expect(getJob(database, job.id)?.nextAttemptAt).toBe('2026-12-18T12:01:00.000Z');
    expect(claimNext(database, new Date('2026-12-18T12:00:30Z'))).toBeNull();
    finishJob(database, job.id, 'pruefung', { fehler: 'unleserlich' });
    const abgeschlossen = getJob(database, job.id);
    expect(abgeschlossen?.status).toBe('pruefung');
    expect(abgeschlossen?.finishedAt).not.toBeNull();
    expect(abgeschlossen?.reviewReason).toBe('unleserlich');
    expect(jobCounts(database)['pruefung']).toBe(1);
  });

  it('legt Reklassifizierungen nach Abschluss erneut an', () => {
    const database = testData();
    const job = createJob(database, { documentId: 9, zweck: 'eingang', dryRun: false }, 3);
    finishJob(database, job.id, 'abgeschlossen', { code: 'P21.1' });
    savePhase(database, job.id, {
      phase: 'abgeschlossen',
      snapshotCommit: 'alt',
      codeHash: 'hash-alt',
    });
    expect(listStaleJobs(database, 'neu', 10)).toHaveLength(1);
    expect(listStaleJobs(database, 'alt', 10)).toHaveLength(0);
    const re = createJob(
      database,
      { documentId: 9, zweck: 'reklassifizierung', dryRun: false, snapshotCommit: 'neu' },
      3,
    );
    expect(re.status).toBe('offen');
    finishJob(database, re.id, 'abgeschlossen');
    const erneut = createJob(
      database,
      { documentId: 9, zweck: 'reklassifizierung', dryRun: false },
      3,
    );
    expect(erneut.id).toBe(re.id);
    expect(erneut.status).toBe('offen');
  });

  it('führt Prüfungen und Protokoll datensparsam', () => {
    const database = testData();
    const job = createJob(database, { documentId: 11, zweck: 'eingang', dryRun: false }, 3);
    addReview(database, 11, job.id, 'unleserlich');
    addReview(database, 11, job.id, 'unleserlich');
    expect(listReview(database)).toHaveLength(1);
    recordAudit(database, { actor: 'system', documentId: 11, aktion: 'test', detail: 'AZ P21.1' });
    expect(listAudit(database, 11)).toHaveLength(1);
    markReviewDone(database, listReview(database)[0]!.id);
    expect(listReview(database)).toHaveLength(0);
  });
});
