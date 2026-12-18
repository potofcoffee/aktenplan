import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { registerPlaygroundRoutes } from '../../src/classifier/playground.js';
import type { AppConfig } from '../../src/config/env.js';
import type Database from 'better-sqlite3';
import { openDatabase } from '../../src/security/database.js';

const config = (enabled: boolean): AppConfig =>
  ({
    NODE_ENV: 'test',
    APP_URL: 'http://localhost:8080',
    CLASSIFIER_ENABLED: enabled,
    CLASSIFIER_MODEL: 'synthetic-model',
    CLASSIFIER_MAX_CANDIDATES: 12,
    CLASSIFIER_ARCHIVE_MEMBERS: '[]',
    CLASSIFIER_ALIASES: '{}',
    KI_API_KEY: 'test-key',
    KI_BASE_URL: 'https://api.mistral.ai/v1',
  }) as AppConfig;

describe('Klassifikations-Playground-Routen', () => {
  it('registriert bei deaktiviertem Dienst keine Playground-Seite', async () => {
    const app = Fastify({ logger: false });
    await app.register(cookie);
    registerPlaygroundRoutes(app, {} as Database.Database, config(false), () => null);
    expect((await app.inject('/klassifikations-playground')).statusCode).toBe(404);
    await app.close();
  });

  it('verlangt eine Passkey-Sitzung und ignoriert Paperless-Bearer-Zugriff', async () => {
    const app = Fastify({ logger: false });
    await app.register(cookie);
    registerPlaygroundRoutes(app, {} as Database.Database, config(true), () => null);
    const page = await app.inject('/klassifikations-playground');
    expect(page.statusCode).toBe(302);
    expect(page.headers.location).toBe('/login');
    const response = await app.inject({
      method: 'POST',
      url: '/api/classifier-playground/run',
      headers: { authorization: 'Bearer arbitrary-paperless-key', origin: 'http://localhost:8080' },
      payload: { content: 'synthetischer Text', referenceDate: '2026-12-16' },
    });
    expect(response.statusCode).toBe(302);
    await app.close();
  });

  it('schützt authentifizierte Schreibzugriffe vor fremder Herkunft und sendet No-store', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'aktenplan-playground-'));
    const database = await openDatabase(directory);
    const sessionToken = randomBytes(32).toString('base64url');
    const now = new Date().toISOString();
    database
      .prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, ?, ?)')
      .run('synthetic-user', 'Testperson', 1, now);
    database
      .prepare('INSERT INTO sessions(id_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(
        createHash('sha256').update(sessionToken).digest('hex'),
        'synthetic-user',
        new Date(Date.now() + 60_000).toISOString(),
        now,
      );
    const app = Fastify({ logger: false });
    await app.register(cookie);
    registerPlaygroundRoutes(app, database, config(true), () => null);
    const page = await app.inject({
      url: '/klassifikations-playground',
      cookies: { aktenplan_session: sessionToken },
    });
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.body).toContain('<script type="module" src="/classifier-playground.js"></script>');
    const crossOrigin = await app.inject({
      method: 'POST',
      url: '/api/classifier-playground/run',
      headers: { origin: 'https://fremde.example' },
      cookies: { aktenplan_session: sessionToken },
      payload: { content: 'synthetischer Text', referenceDate: '2026-12-16' },
    });
    expect(crossOrigin.statusCode).toBe(403);
    await app.close();
    database.close();
    await rm(directory, { recursive: true, force: true });
  });
});
