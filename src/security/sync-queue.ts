import type Database from 'better-sqlite3';

/** Stellt nach einem Prozessabbruch noch laufende Vormerkungen wieder in die Warteschlange. */
export function recoverInterruptedSyncJobs(database: Database.Database): number {
  return database
    .prepare(
      "UPDATE sync_jobs SET status='pending', next_attempt_at=NULL, last_error='Synchronisation wurde unterbrochen.' WHERE status='running'",
    )
    .run().changes;
}

/** Beansprucht alle derzeit wartenden Webhook-Anfragen in einer atomaren Transaktion. */
export function claimPendingSyncJobs(
  database: Database.Database,
  now = new Date().toISOString(),
): string[] {
  return database.transaction(() => {
    const jobs = database
      .prepare(
        "SELECT delivery_id FROM sync_jobs WHERE status='pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY requested_at",
      )
      .all(now) as Array<{ delivery_id: string }>;
    if (jobs.length === 0) return [];
    const ids = jobs.map(({ delivery_id }) => delivery_id);
    const placeholders = ids.map(() => '?').join(',');
    const updated = database
      .prepare(
        `UPDATE sync_jobs SET status='running', attempts=attempts+1 WHERE status='pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) AND delivery_id IN (${placeholders})`,
      )
      .run(now, ...ids);
    return updated.changes === ids.length ? ids : [];
  })();
}

/** Schließt nur die vom aktuellen Abgleich beanspruchten Aufträge ab. */
export function finishSyncJobs(
  database: Database.Database,
  deliveryIds: readonly string[],
  error?: string,
): void {
  if (deliveryIds.length === 0) return;
  const placeholders = deliveryIds.map(() => '?').join(',');
  if (error === undefined) {
    database
      .prepare(
        `UPDATE sync_jobs SET status='done', last_error=NULL, next_attempt_at=NULL WHERE status='running' AND delivery_id IN (${placeholders})`,
      )
      .run(...deliveryIds);
    return;
  }
  const retry = database.prepare(
    "SELECT attempts FROM sync_jobs WHERE status='running' AND delivery_id=?",
  );
  const fail = database.prepare(
    "UPDATE sync_jobs SET status=?, last_error=?, next_attempt_at=? WHERE status='running' AND delivery_id=?",
  );
  const transaction = database.transaction(() => {
    const now = Date.now();
    for (const id of deliveryIds) {
      const row = retry.get(id) as { attempts: number } | undefined;
      if (!row) continue;
      const permanentlyFailed = row.attempts >= 8;
      const delaySeconds = Math.min(3600, 2 ** row.attempts);
      fail.run(
        permanentlyFailed ? 'failed' : 'pending',
        error.slice(0, 300),
        permanentlyFailed ? null : new Date(now + delaySeconds * 1000).toISOString(),
        id,
      );
    }
  });
  transaction();
}
