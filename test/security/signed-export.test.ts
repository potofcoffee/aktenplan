import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config as baseConfig } from '../../src/config/env.js';
import { loadSnapshot } from '../../src/data/loader.js';
import { createPlanService, type PlanService } from '../../src/data/index.js';
import { registerRoutes } from '../../src/http/routes.js';
import { openDatabase } from '../../src/security/database.js';
import { createSignedExportSignature } from '../../src/security/signed-export.js';
import { createPromptExportSignature } from '../../src/security/prompt-export.js';

describe('signierter YAML-Gesamtexport', () => {
  let directory: string;
  let app: FastifyInstance;
  let database: Database.Database;
  let dataDirectory: string;
  let currentPlan: PlanService | null;
  const config = {
    ...baseConfig,
    APP_URL: 'https://aktenplan.example.org',
    APP_SECRET: 'synthetischer-geheimschluessel-fuer-export-tests',
    PAPERLESS_FORMAT_EXPORT_TOKEN: 'a'.repeat(64),
  };

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'aktenplan-export-'));
    database = await openDatabase(directory);
    dataDirectory = path.join(directory, 'repository');
    await cp(path.resolve('test/fixtures/synthetic'), dataDirectory, { recursive: true });
    const snapshot = await loadSnapshot(dataDirectory, 'synthetic-commit');
    currentPlan = createPlanService(snapshot);
    app = Fastify({ logger: false });
    await app.register(cookie);
    await app.register(formbody);
    registerRoutes(app, database, config, () => currentPlan);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('liefert alle validierten Quelldateien ohne Anmeldung mit dauerhaft signiertem Link', async () => {
    const signature = createSignedExportSignature(config.APP_SECRET);
    const response = await app.inject({ url: `/aktenplan.yaml?signature=${signature}` });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/yaml');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-disposition']).toContain('aktenplan.yaml');
    expect(response.body).toContain('synthetic-commit');
    expect(response.body).toContain('alpha.yaml');
    expect(response.body).toContain('einzelakten.yaml');
    expect(response.body).toContain('stichwoerter.yaml');
    expect(response.body).toContain('Beispielsachgruppe');
  });

  it('weist fehlende oder manipulierte Signaturen ab', async () => {
    for (const url of ['/aktenplan.yaml', '/aktenplan.yaml?signature=ungueltig']) {
      const response = await app.inject({ url });
      expect(response.statusCode).toBe(403);
      expect(response.body).not.toContain('P31');
    }
  });

  it('liefert den Klartextexport ohne Anmeldung und prüft Header sowie ETag', async () => {
    const signature = createPromptExportSignature(config.APP_SECRET, false);
    const response = await app.inject({
      url: `/aktenplan.prompt.txt?signature=${signature}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers.etag).toMatch(/^"[a-f0-9]{64}"$/);
    expect(response.body).toContain('G41.1 Strom');
    expect(response.body.startsWith('\uFEFF')).toBe(false);

    const notModified = await app.inject({
      url: `/aktenplan.prompt.txt?signature=${signature}`,
      headers: { 'if-none-match': response.headers.etag },
    });
    expect(notModified.statusCode).toBe(304);
    expect(notModified.body).toBe('');
  });

  it('bindet Signatur an Endpunkt und Stichwortparameter und lehnt zusätzliche Parameter ab', async () => {
    const plain = createPromptExportSignature(config.APP_SECRET, false);
    const withKeywords = createPromptExportSignature(config.APP_SECRET, true);
    const invalidUrls = [
      '/aktenplan.prompt.txt',
      '/aktenplan.prompt.txt?signature=ungueltig',
      `/aktenplan.prompt.txt?signature=${plain}&keywords=1`,
      `/aktenplan.prompt.txt?signature=${withKeywords}&keywords=1&extra=1`,
      `/aktenplan.prompt.txt?signature=${withKeywords}&keywords=1&keywords=1`,
      `/aktenplan.prompt.txt?signature=${createSignedExportSignature(config.APP_SECRET)}`,
    ];

    for (const url of invalidUrls) {
      const response = await app.inject({ url });
      expect(response.statusCode).toBe(403);
      expect(response.body).not.toContain('G41.1');
    }
  });

  it('liefert Stichwörter nur für die gültig signierte Variante', async () => {
    const signature = createPromptExportSignature(config.APP_SECRET, true);
    const response = await app.inject({
      url: `/aktenplan.prompt.txt?keywords=1&signature=${signature}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('G41.1 Strom | Ölrechnung; Stromrechnung');
    expect(response.body).toContain('G41.2 Wasser und Abwasser | Stromrechnung');
  });

  it('liefert bei fehlendem Snapshot keinen leeren erfolgreichen Export', async () => {
    currentPlan = null;
    const signature = createPromptExportSignature(config.APP_SECRET, false);
    const response = await app.inject({
      url: `/aktenplan.prompt.txt?signature=${signature}`,
    });

    expect(response.statusCode).toBe(503);
    expect(response.body).not.toBe('');
  });

  it('verwendet nach Snapshotwechsel neue Daten statt eines alten Cacheeintrags', async () => {
    const signature = createPromptExportSignature(config.APP_SECRET, false);
    const url = `/aktenplan.prompt.txt?signature=${signature}`;
    const before = await app.inject({ url });
    expect(before.body).toContain('G4 Ämter und Öl');

    const gammaPath = path.join(dataDirectory, 'aktenplaene/gamma.yaml');
    const gamma = await readFile(gammaPath, 'utf8');
    await writeFile(gammaPath, gamma.replace('Ämter und Öl', 'Ämter und Klima'));
    currentPlan = createPlanService(await loadSnapshot(dataDirectory, 'next-commit'));

    const after = await app.inject({ url });
    expect(after.body).toContain('G4 Ämter und Klima');
    expect(after.headers.etag).not.toBe(before.headers.etag);
  });

  it('schützt Paperless-Exporte und erlaubt nur das separate gültige Lesetoken', async () => {
    const url = '/api/exports/paperless/filename-format';
    for (const authorization of ['', 'Bearer falsch', 'Bearer ' + config.APP_SECRET]) {
      const response = await app.inject({ url, headers: { authorization } });
      expect(response.statusCode).toBe(401);
      expect(response.body).not.toContain('G41.1');
    }
    const headers = { authorization: 'Bearer ' + config.PAPERLESS_FORMAT_EXPORT_TOKEN };
    const accepted = await app.inject({ url, headers });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.headers['cache-control']).toBe('no-store');
    expect(accepted.body).toContain('G41.1 Strom');
    const notModified = await app.inject({
      url,
      headers: { ...headers, 'if-none-match': accepted.headers.etag },
    });
    expect(notModified.statusCode).toBe(304);
    currentPlan = null;
    expect((await app.inject({ url, headers })).statusCode).toBe(503);
  });

  it('zeigt beide signierten KI-Links nur in der angemeldeten Exportoberfläche', async () => {
    const anonymous = await app.inject({ url: '/exporte' });
    expect(anonymous.statusCode).toBe(302);
    expect(anonymous.headers.location).toBe('/login');

    const token = randomBytes(32).toString('base64url');
    const now = new Date().toISOString();
    database
      .prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, ?, ?)')
      .run('synthetic-user', 'Testperson', 1, now);
    database
      .prepare('INSERT INTO sessions(id_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(
        createHash('sha256').update(token).digest('hex'),
        'synthetic-user',
        new Date(Date.now() + 60_000).toISOString(),
        now,
      );

    const authenticated = await app.inject({
      url: '/exporte',
      cookies: { aktenplan_session: token },
    });
    expect(authenticated.statusCode).toBe(200);
    expect(authenticated.body).toContain('KI-Kompaktexport');
    expect(authenticated.body).toContain('KI-Kompaktexport mit Stichwörtern');
    expect(authenticated.body).toContain('data-copy-url=');
    expect(authenticated.body).toContain('Vorschau öffnen');
    expect(authenticated.body).toContain('Byte');
    expect(authenticated.body).toContain('keywords=1&amp;signature=');
    expect(authenticated.body).toContain('/aktenplan.prompt.txt?signature=');
    expect(authenticated.body).toContain('/api/exports/paperless/filename-format');
    const paperless = await app.inject({
      url: '/api/exports/paperless/filename-format',
      cookies: { aktenplan_session: token },
    });
    expect(paperless.statusCode).toBe(200);
    expect(paperless.body).toContain('G41.1 Strom');
  });
});
