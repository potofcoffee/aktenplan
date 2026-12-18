import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Adapter, AdapterPayload } from 'oidc-provider';

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

type Stored = {
  payload: string;
  expires_at: number | null;
  consumed_at: number | null;
};

/** SQLite-Adapter für kurzlebige OAuth-Artefakte; IDs werden nur gehasht indiziert. */
export class SqliteOidcAdapter implements Adapter {
  public constructor(
    private readonly database: Database.Database,
    private readonly model: string,
  ) {}

  // OIDC definiert ein Promise-basiertes Adapterprotokoll; SQLite ist synchron.
  // eslint-disable-next-line @typescript-eslint/require-await
  public async upsert(id: string, payload: AdapterPayload, expiresIn?: number): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = expiresIn === undefined ? null : now + expiresIn;
    const serialized = JSON.stringify(payload);
    const insert = this.database.prepare(`
      INSERT INTO oidc_artifacts (model, id_hash, payload, expires_at, uid_hash, user_code_hash, grant_id, consumed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
      ON CONFLICT(model, id_hash) DO UPDATE SET payload=excluded.payload, expires_at=excluded.expires_at,
        uid_hash=excluded.uid_hash, user_code_hash=excluded.user_code_hash, grant_id=excluded.grant_id, consumed_at=NULL
    `);
    insert.run(
      this.model,
      digest(id),
      serialized,
      expiresAt,
      typeof payload.uid === 'string' ? digest(payload.uid) : null,
      typeof payload.userCode === 'string' ? digest(payload.userCode) : null,
      typeof payload.grantId === 'string' ? payload.grantId : null,
    );
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  public async find(id: string): Promise<AdapterPayload | undefined> {
    const row = this.database
      .prepare(
        'SELECT payload, expires_at, consumed_at FROM oidc_artifacts WHERE model=? AND id_hash=?',
      )
      .get(this.model, digest(id)) as Stored | undefined;
    if (!row || (row.expires_at !== null && row.expires_at <= Math.floor(Date.now() / 1000))) {
      return undefined;
    }
    const payload = JSON.parse(row.payload) as AdapterPayload;
    return row.consumed_at === null ? payload : { ...payload, consumed: row.consumed_at };
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  public async findByUid(uid: string): Promise<AdapterPayload | undefined> {
    const row = this.database
      .prepare('SELECT id_hash FROM oidc_artifacts WHERE model=? AND uid_hash=?')
      .get(this.model, digest(uid)) as { id_hash: string } | undefined;
    if (!row) return undefined;
    const record = this.database
      .prepare(
        'SELECT payload, expires_at, consumed_at FROM oidc_artifacts WHERE model=? AND id_hash=?',
      )
      .get(this.model, row.id_hash) as Stored | undefined;
    return this.fromStored(record);
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  public async findByUserCode(userCode: string): Promise<AdapterPayload | undefined> {
    const row = this.database
      .prepare('SELECT id_hash FROM oidc_artifacts WHERE model=? AND user_code_hash=?')
      .get(this.model, digest(userCode)) as { id_hash: string } | undefined;
    if (!row) return undefined;
    const record = this.database
      .prepare(
        'SELECT payload, expires_at, consumed_at FROM oidc_artifacts WHERE model=? AND id_hash=?',
      )
      .get(this.model, row.id_hash) as Stored | undefined;
    return this.fromStored(record);
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  public async consume(id: string): Promise<void> {
    const result = this.database
      .prepare(
        `UPDATE oidc_artifacts SET consumed_at=? WHERE model=? AND id_hash=? AND consumed_at IS NULL
        AND (expires_at IS NULL OR expires_at > ?)`,
      )
      .run(Math.floor(Date.now() / 1000), this.model, digest(id), Math.floor(Date.now() / 1000));
    if (result.changes !== 1)
      throw new Error('Das OAuth-Artefakt fehlt, ist abgelaufen oder wurde bereits verwendet.');
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  public async destroy(id: string): Promise<void> {
    this.database
      .prepare('DELETE FROM oidc_artifacts WHERE model=? AND id_hash=?')
      .run(this.model, digest(id));
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  public async revokeByGrantId(grantId: string): Promise<void> {
    this.database.prepare('DELETE FROM oidc_artifacts WHERE grant_id=?').run(grantId);
  }

  private fromStored(record: Stored | undefined): AdapterPayload | undefined {
    if (
      !record ||
      (record.expires_at !== null && record.expires_at <= Math.floor(Date.now() / 1000))
    ) {
      return undefined;
    }
    const payload = JSON.parse(record.payload) as AdapterPayload;
    return record.consumed_at === null ? payload : { ...payload, consumed: record.consumed_at };
  }
}

/** Entfernt Provider-Grant und alle zugehörigen Tokens bei anwendungsseitigem Widerruf. */
export function revokeOAuthGrantArtifacts(database: Database.Database, grantId: string): void {
  database.prepare('DELETE FROM oidc_artifacts WHERE grant_id=?').run(grantId);
  database
    .prepare("DELETE FROM oidc_artifacts WHERE model='Grant' AND id_hash=?")
    .run(digest(grantId));
}

/** Entfernt einen dynamisch registrierten OAuth-Client samt bestehenden Freigaben. */
export async function removeOAuthClient(
  database: Database.Database,
  clientId: string,
): Promise<boolean> {
  if (!/^(?:urn:uuid:[0-9a-f-]{36}|[A-Za-z0-9_-]{20,128})$/iu.test(clientId)) {
    throw new Error('Ungültige OAuth-Clientkennung.');
  }
  const adapter = new SqliteOidcAdapter(database, 'Client');
  const existing = await adapter.find(clientId);
  if (!existing) return false;
  const revoke = database.transaction(() => {
    const grantIds = database
      .prepare('SELECT id FROM oauth_grants WHERE client_id=?')
      .all(clientId) as Array<{ id: string }>;
    database
      .prepare('UPDATE oauth_grants SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL')
      .run(new Date().toISOString(), clientId);
    for (const grant of grantIds) revokeOAuthGrantArtifacts(database, grant.id);
    const resourceMappings = database
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='oauth_grant_resources'")
      .get();
    if (resourceMappings)
      database
        .prepare(
          'DELETE FROM oauth_grant_resources WHERE grant_id IN (SELECT id FROM oauth_grants WHERE client_id=?)',
        )
        .run(clientId);
  });
  revoke();
  await adapter.destroy(clientId);
  return true;
}

/** Entfernt Diagnoseclients mit exakt passendem Namen, ohne Kennungen offenzulegen. */
export async function removeOAuthClientsByName(
  database: Database.Database,
  clientName: string,
): Promise<number> {
  const rows = database
    .prepare("SELECT payload FROM oidc_artifacts WHERE model='Client'")
    .all() as Array<{ payload: string }>;
  let removed = 0;
  for (const row of rows) {
    const payload = JSON.parse(row.payload) as {
      clientId?: string;
      client_id?: string;
      client_name?: string;
      metadata?: { client_name?: string };
    };
    const id = payload.clientId ?? payload.client_id;
    const name = payload.client_name ?? payload.metadata?.client_name;
    if (id && name === clientName && (await removeOAuthClient(database, id))) removed += 1;
  }
  return removed;
}
