import { mkdtemp, rm } from 'node:fs/promises';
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
import { createPlanService } from '../../src/data/index.js';
import { registerRoutes } from '../../src/http/routes.js';
import { openDatabase } from '../../src/security/database.js';
import { createSignedExportSignature } from '../../src/security/signed-export.js';

describe('signierter YAML-Gesamtexport', () => {
  let directory: string;
  let app: FastifyInstance;
  let database: Database.Database;
  const config = {
    ...baseConfig,
    APP_URL: 'https://aktenplan.example.org',
    APP_SECRET: 'synthetischer-geheimschluessel-fuer-export-tests',
  };

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'aktenplan-export-'));
    database = await openDatabase(directory);
    const snapshot = await loadSnapshot(
      path.resolve('test/fixtures/synthetic'),
      'synthetic-commit',
    );
    app = Fastify({ logger: false });
    await app.register(cookie);
    await app.register(formbody);
    registerRoutes(app, database, config, () => createPlanService(snapshot));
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
});
