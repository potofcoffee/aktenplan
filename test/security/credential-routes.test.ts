import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config as baseConfig } from '../../src/config/env.js';
import { registerAuthRoutes } from '../../src/security/auth.js';
import { openDatabase } from '../../src/security/database.js';

describe('Verwaltung zusätzlicher Passkeys', () => {
  let directory: string;
  let database: Database.Database;
  let app: FastifyInstance;
  const sessionToken = randomBytes(32).toString('base64url');
  const config = {
    ...baseConfig,
    APP_URL: 'http://localhost:18120',
    APP_SECRET: 'synthetic-test-secret-that-is-long-enough',
    WEBAUTHN_ORIGIN: 'http://localhost:18120',
    WEBAUTHN_RP_ID: 'localhost',
  };

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'aktenplan-auth-'));
    database = await openDatabase(directory);
    const now = new Date().toISOString();
    database
      .prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, ?, ?)')
      .run('synthetic-user', 'Testperson', 1, now);
    database
      .prepare(
        'INSERT INTO credentials(id, user_id, public_key, counter, transports, device_type, backed_up, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        'synthetic-credential',
        'synthetic-user',
        Buffer.from('synthetic'),
        0,
        '[]',
        'singleDevice',
        0,
        now,
      );
    database
      .prepare('INSERT INTO sessions(id_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(
        createHash('sha256').update(sessionToken).digest('hex'),
        'synthetic-user',
        new Date(Date.now() + 60_000).toISOString(),
        now,
      );
    database
      .prepare(
        'INSERT INTO oauth_grants(id, user_id, client_id, scopes, resource, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        'own-grant',
        'synthetic-user',
        'synthetic-client',
        'aktenplan.read',
        `${config.APP_URL}/mcp`,
        now,
      );
    database
      .prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, ?, ?)')
      .run('other-user', 'Andere Person', 0, now);
    database
      .prepare(
        'INSERT INTO oauth_grants(id, user_id, client_id, scopes, resource, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        'other-grant',
        'other-user',
        'other-client',
        'aktenplan.read',
        `${config.APP_URL}/mcp`,
        now,
      );
    app = Fastify({ logger: false });
    await app.register(cookie);
    await app.register(formbody);
    registerAuthRoutes(app, database, config);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('schützt Kontoeinstellungen und verlangt einen Passkey-Session-Cookie', async () => {
    const anonymous = await app.inject({ method: 'GET', url: '/konto' });
    expect(anonymous.statusCode).toBe(302);
    expect(anonymous.headers.location).toBe('/login');

    const signedIn = await app.inject({
      method: 'GET',
      url: '/konto',
      cookies: { aktenplan_session: sessionToken },
    });
    expect(signedIn.statusCode).toBe(200);
    expect(signedIn.body).toContain('Weiteren Passkey einrichten');
    expect(signedIn.body).toContain('synthetic-cr…');
    expect(signedIn.body).toContain('synthetic-client');
    expect(signedIn.body).not.toContain('other-client');
  });

  it('widerruft eigene MCP-Freigaben sofort und schützt fremde Freigaben', async () => {
    const otherGrant = await app.inject({
      method: 'POST',
      url: '/api/auth/authorizations/revoke',
      headers: { origin: config.APP_URL },
      cookies: { aktenplan_session: sessionToken },
      payload: { grantId: 'other-grant' },
    });
    expect(otherGrant.statusCode).toBe(404);
    expect(
      database.prepare('SELECT revoked_at FROM oauth_grants WHERE id = ?').get('other-grant'),
    ).toEqual({
      revoked_at: null,
    });

    const ownGrant = await app.inject({
      method: 'POST',
      url: '/api/auth/authorizations/revoke',
      headers: { origin: config.APP_URL },
      cookies: { aktenplan_session: sessionToken },
      payload: { grantId: 'own-grant' },
    });
    expect(ownGrant.statusCode).toBe(200);
    const savedGrant = database
      .prepare('SELECT revoked_at FROM oauth_grants WHERE id = ?')
      .get('own-grant') as { revoked_at: string | null } | undefined;
    expect(typeof savedGrant?.revoked_at).toBe('string');
  });

  it('prüft Origin, bindet die neue Passkey-Challenge ans Konto und lässt den letzten Schlüssel bestehen', async () => {
    const wrongOrigin = await app.inject({
      method: 'POST',
      url: '/api/auth/credentials/options',
      headers: { origin: 'https://fremde.example' },
      cookies: { aktenplan_session: sessionToken },
      payload: {},
    });
    expect(wrongOrigin.statusCode).toBe(403);

    const options = await app.inject({
      method: 'POST',
      url: '/api/auth/credentials/options',
      headers: { origin: config.APP_URL },
      cookies: { aktenplan_session: sessionToken },
      payload: {},
    });
    expect(options.statusCode).toBe(200);
    expect(options.json()).toMatchObject({
      options: { rp: { id: 'localhost' }, user: { name: 'Testperson' } },
    });
    expect(
      database
        .prepare(
          "SELECT user_id FROM webauthn_challenges WHERE purpose = 'additional-registration'",
        )
        .get(),
    ).toEqual({ user_id: 'synthetic-user' });

    const revokeLast = await app.inject({
      method: 'POST',
      url: '/api/auth/credentials/revoke',
      headers: { origin: config.APP_URL },
      cookies: { aktenplan_session: sessionToken },
      payload: { credentialId: 'synthetic-credential' },
    });
    expect(revokeLast.statusCode).toBe(409);
    expect(
      database
        .prepare('SELECT revoked_at FROM credentials WHERE id = ?')
        .get('synthetic-credential'),
    ).toEqual({ revoked_at: null });
  });
});
