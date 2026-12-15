import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/security/database.js';
import { withSyncLock } from '../../src/security/sync-lock.js';

const fixtures: Array<{ close: () => void; directory: string }> = [];

afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map(async ({ close, directory }) => {
      close();
      await rm(directory, { recursive: true, force: true });
    }),
  );
});

describe('prozessübergreifende Synchronisationssperre', () => {
  it('führt parallele Abgleiche nacheinander aus', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-sync-lock-'));
    const database = await openDatabase(directory);
    const secondDatabase = await openDatabase(directory);
    fixtures.push({
      close: () => {
        database.close();
        secondDatabase.close();
      },
      directory,
    });
    let active = 0;
    let peak = 0;
    const perform = (connection: typeof database): Promise<void> =>
      withSyncLock(connection, async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 30));
        active -= 1;
      });

    await Promise.all([perform(database), perform(secondDatabase), perform(database)]);
    expect(peak).toBe(1);
  });

  it('übernimmt eine abgelaufene Sperre nach einem Prozessabsturz', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-sync-stale-'));
    const database = await openDatabase(directory);
    fixtures.push({ close: () => database.close(), directory });
    database
      .prepare('UPDATE sync_lock SET owner = ?, lease_until = ? WHERE id = 1')
      .run('abgestürzt', 0);

    await expect(withSyncLock(database, () => Promise.resolve('abgeschlossen'))).resolves.toBe(
      'abgeschlossen',
    );
    expect(database.prepare('SELECT owner FROM sync_lock WHERE id=1').get()).toEqual({
      owner: null,
    });
  });
});
