import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';

const LEASE_SECONDS = 60;
const HEARTBEAT_MILLISECONDS = 15_000;

/** Führt den Git-Abgleich mit einer datenbankgestützten, prozessübergreifenden Lease aus. */
export async function withSyncLock<T>(
  database: Database.Database,
  operation: () => Promise<T>,
): Promise<T> {
  const owner = randomUUID();
  const claim = database.prepare(`UPDATE sync_lock SET owner=?, lease_until=?
    WHERE id=1 AND (owner IS NULL OR lease_until < ?)`);
  while (true) {
    const now = Math.floor(Date.now() / 1000);
    if (claim.run(owner, now + LEASE_SECONDS, now).changes === 1) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  const heartbeat = setInterval(() => {
    const now = Math.floor(Date.now() / 1000);
    database
      .prepare('UPDATE sync_lock SET lease_until=? WHERE id=1 AND owner=?')
      .run(now + LEASE_SECONDS, owner);
  }, HEARTBEAT_MILLISECONDS);
  heartbeat.unref();
  try {
    return await operation();
  } finally {
    clearInterval(heartbeat);
    database
      .prepare('UPDATE sync_lock SET owner=NULL, lease_until=0 WHERE id=1 AND owner=?')
      .run(owner);
  }
}
