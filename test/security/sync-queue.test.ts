import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/security/database.js';
import {
  claimPendingSyncJobs,
  finishSyncJobs,
  recoverInterruptedSyncJobs,
} from '../../src/security/sync-queue.js';

describe('dauerhafte Synchronisationswarteschlange', () => {
  let directory: string;
  let database: Awaited<ReturnType<typeof openDatabase>>;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-sync-queue-'));
    database = await openDatabase(directory);
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('stellt abgebrochene Aufträge wieder her, beansprucht wartende Batches und schließt nur diese ab', () => {
    const insert = database.prepare(
      'INSERT INTO sync_jobs(delivery_id, requested_at, status) VALUES (?, ?, ?)',
    );
    insert.run('zuerst', '2026-01-01T00:00:00.000Z', 'pending');
    insert.run('unterbrochen', '2026-01-01T00:00:01.000Z', 'running');
    insert.run('bereits-erledigt', '2026-01-01T00:00:02.000Z', 'done');

    expect(recoverInterruptedSyncJobs(database)).toBe(1);
    const claimed = claimPendingSyncJobs(database);
    expect(claimed).toEqual(['zuerst', 'unterbrochen']);
    insert.run('waehrenddessen', '2026-01-01T00:00:03.000Z', 'pending');

    finishSyncJobs(database, claimed);
    const rows = database
      .prepare('SELECT delivery_id, status FROM sync_jobs ORDER BY delivery_id')
      .all() as Array<{ delivery_id: string; status: string }>;
    expect(rows).toEqual([
      { delivery_id: 'bereits-erledigt', status: 'done' },
      { delivery_id: 'unterbrochen', status: 'done' },
      { delivery_id: 'waehrenddessen', status: 'pending' },
      { delivery_id: 'zuerst', status: 'done' },
    ]);
  });

  it('verzögert Wiederholungen exponentiell und beendet fehlgeschlagene Jobs nach acht Versuchen', () => {
    database
      .prepare('INSERT INTO sync_jobs(delivery_id, requested_at) VALUES (?, ?)')
      .run('wiederholung', '2026-01-01T00:00:00.000Z');
    const first = claimPendingSyncJobs(database, '2026-01-01T00:00:01.000Z');
    finishSyncJobs(database, first, 'Synthetischer Netzwerkfehler');
    const delayed = database
      .prepare(
        'SELECT status, attempts, last_error, next_attempt_at FROM sync_jobs WHERE delivery_id=?',
      )
      .get('wiederholung') as {
      status: string;
      attempts: number;
      last_error: string;
      next_attempt_at: string;
    };
    expect(delayed).toMatchObject({
      status: 'pending',
      attempts: 1,
      last_error: 'Synthetischer Netzwerkfehler',
    });
    expect(claimPendingSyncJobs(database, '2026-01-01T00:00:02.000Z')).toEqual([]);

    const second = claimPendingSyncJobs(database, delayed.next_attempt_at);
    expect(second).toEqual(['wiederholung']);
    database.prepare('UPDATE sync_jobs SET attempts=8 WHERE delivery_id=?').run('wiederholung');
    finishSyncJobs(database, second, 'Dauerhafter Fehler');
    expect(
      database
        .prepare('SELECT status, next_attempt_at FROM sync_jobs WHERE delivery_id=?')
        .get('wiederholung'),
    ).toEqual({ status: 'failed', next_attempt_at: null });
    expect(claimPendingSyncJobs(database, '2030-01-01T00:00:00.000Z')).toEqual([]);
  });
});
