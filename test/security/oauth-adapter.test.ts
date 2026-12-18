import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/security/database.js';
import {
  removeOAuthClient,
  removeOAuthClientsByName,
  revokeOAuthGrantArtifacts,
  SqliteOidcAdapter,
} from '../../src/security/oidc-adapter.js';

const databases: Array<{ instance: Database.Database; directory: string }> = [];
async function database(): Promise<Database.Database> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-oauth-test-'));
  const instance = await openDatabase(directory);
  databases.push({ instance, directory });
  return instance;
}

afterEach(async () => {
  await Promise.all(
    databases.splice(0).map(async ({ instance, directory }) => {
      instance.close();
      await rm(directory, { recursive: true, force: true });
    }),
  );
});

describe('persistenter OAuth-Adapter', () => {
  it('speichert OIDC-Modelle und findet IDs und Sitzungskennungen', async () => {
    const adapter = new SqliteOidcAdapter(await database(), 'Session');
    await adapter.upsert('internal-id', {
      jti: 'internal-id',
      uid: 'user-session',
      kind: 'Session',
    });

    expect(await adapter.find('internal-id')).toMatchObject({ jti: 'internal-id' });
    expect(await adapter.findByUid('user-session')).toMatchObject({ uid: 'user-session' });
  });

  it('markiert Codes atomar als verwendet und lehnt Wiederverwendung ab', async () => {
    const adapter = new SqliteOidcAdapter(await database(), 'AuthorizationCode');
    await adapter.upsert('code-id', { jti: 'code-id', kind: 'AuthorizationCode' });
    await adapter.consume('code-id');

    expect(typeof (await adapter.find('code-id'))?.consumed).toBe('number');
    await expect(adapter.consume('code-id')).rejects.toThrow('bereits verwendet');
  });

  it('widerruft alle Artefakte eines Grant, aber keine anderen Grants', async () => {
    const adapter = new SqliteOidcAdapter(await database(), 'AccessToken');
    await adapter.upsert('token-a', { jti: 'token-a', grantId: 'grant-a' });
    await adapter.upsert('token-b', { jti: 'token-b', grantId: 'grant-b' });
    await adapter.revokeByGrantId('grant-a');

    expect(await adapter.find('token-a')).toBeUndefined();
    expect(await adapter.find('token-b')).toMatchObject({ jti: 'token-b' });
  });

  it('löscht bei Freigabewiderruf Tokens und den OIDC-Grant atomar aus dem Adapter', async () => {
    const db = await database();
    const grant = new SqliteOidcAdapter(db, 'Grant');
    const refresh = new SqliteOidcAdapter(db, 'RefreshToken');
    const access = new SqliteOidcAdapter(db, 'AccessToken');
    await grant.upsert('grant-a', { jti: 'grant-a', kind: 'Grant' });
    await refresh.upsert('refresh-a', {
      jti: 'refresh-a',
      grantId: 'grant-a',
      kind: 'RefreshToken',
    });
    await access.upsert('access-a', {
      jti: 'access-a',
      grantId: 'grant-a',
      kind: 'AccessToken',
    });
    await refresh.upsert('refresh-b', {
      jti: 'refresh-b',
      grantId: 'grant-b',
      kind: 'RefreshToken',
    });

    revokeOAuthGrantArtifacts(db, 'grant-a');

    expect(await grant.find('grant-a')).toBeUndefined();
    expect(await refresh.find('refresh-a')).toBeUndefined();
    expect(await access.find('access-a')).toBeUndefined();
    expect(await refresh.find('refresh-b')).toMatchObject({ jti: 'refresh-b' });
  });

  it('entfernt einen DCR-Client und widerruft seine Freigaben', async () => {
    const db = await database();
    const clients = new SqliteOidcAdapter(db, 'Client');
    const grants = new SqliteOidcAdapter(db, 'Grant');
    const refreshTokens = new SqliteOidcAdapter(db, 'RefreshToken');
    await clients.upsert('synthetic-client-id-0123456789', {
      jti: 'synthetic-client-id-0123456789',
      kind: 'Client',
    });
    await grants.upsert('synthetic-grant', { jti: 'synthetic-grant', kind: 'Grant' });
    await refreshTokens.upsert('synthetic-refresh-token', {
      jti: 'synthetic-refresh-token',
      grantId: 'synthetic-grant',
      kind: 'RefreshToken',
    });
    db.prepare('INSERT INTO users(id, display_name, created_at) VALUES (?, ?, ?)').run(
      'synthetic-user',
      'Diagnosekonto',
      new Date().toISOString(),
    );
    db.prepare(
      'INSERT INTO oauth_grants(id, user_id, client_id, scopes, resource, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      'synthetic-grant',
      'synthetic-user',
      'synthetic-client-id-0123456789',
      'aktenplan.read',
      'https://aktenplan.example/mcp',
      new Date().toISOString(),
    );

    await expect(removeOAuthClient(db, 'synthetic-client-id-0123456789')).resolves.toBe(true);
    expect(await clients.find('synthetic-client-id-0123456789')).toBeUndefined();
    expect(await grants.find('synthetic-grant')).toBeUndefined();
    expect(await refreshTokens.find('synthetic-refresh-token')).toBeUndefined();
    const grant = db
      .prepare('SELECT revoked_at FROM oauth_grants WHERE id=?')
      .get('synthetic-grant') as { revoked_at: string | null };
    expect(grant.revoked_at).toEqual(expect.any(String));
    await expect(removeOAuthClient(db, 'synthetic-client-id-0123456789')).resolves.toBe(false);
  });

  it('entfernt benannte Diagnoseclients ohne ihre Kennungen auszugeben', async () => {
    const db = await database();
    const clients = new SqliteOidcAdapter(db, 'Client');
    const clientId = 'urn:uuid:12345678-1234-4234-8234-123456789abc';
    await clients.upsert(clientId, {
      jti: clientId,
      clientId,
      client_name: 'Issue 27 Live Diagnostic',
      kind: 'Client',
    });
    await clients.upsert('unrelated-client-id-0123456789', {
      jti: 'unrelated-client-id-0123456789',
      clientId: 'unrelated-client-id-0123456789',
      client_name: 'Other Client',
      kind: 'Client',
    });

    await expect(removeOAuthClientsByName(db, 'Issue 27 Live Diagnostic')).resolves.toBe(1);
    expect(await clients.find(clientId)).toBeUndefined();
    expect(await clients.find('unrelated-client-id-0123456789')).toBeDefined();
  });
});
