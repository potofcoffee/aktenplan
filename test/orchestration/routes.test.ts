import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import Fastify, { type FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../../src/config/env.js';
import { ManuelleQuelle } from '../../src/orchestration/adapters.js';
import { registerOrchestrationRoutes } from '../../src/orchestration/routes.js';
import { getJob } from '../../src/orchestration/store.js';
import { createInteractionCsrfToken } from '../../src/security/origin.js';
import { openDatabase } from '../../src/security/database.js';
import { fakePlan } from './support.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface TestSetup {
  readonly app: FastifyInstance;
  readonly database: Database.Database;
  readonly token: string;
  readonly config: AppConfig;
  readonly manual: ManuelleQuelle;
}

async function setup(): Promise<TestSetup> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-orch-routes-'));
  directories.push(directory);
  const database = await openDatabase(directory);
  const token = 'a'.repeat(43);
  const now = new Date().toISOString();
  database
    .prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, 1, ?)')
    .run('user-1', 'Fachredaktion', now);
  database
    .prepare('INSERT INTO sessions(id_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(
      createHash('sha256').update(token).digest('hex'),
      'user-1',
      new Date(Date.now() + 60_000).toISOString(),
      now,
    );
  const config = {
    NODE_ENV: 'test',
    APP_URL: 'https://aktenplan.example',
    APP_SECRET: 's'.repeat(43),
    ABLAGE_ENABLED: true,
  } as AppConfig;
  const app = Fastify({ logger: false });
  await app.register(cookie);
  await app.register(formbody);
  const manual = new ManuelleQuelle();
  registerOrchestrationRoutes(app, database, config, () => fakePlan(), manual, null);
  await app.ready();
  return { app, database, token, config, manual };
}

const session = (token: string): Record<string, string> => ({
  cookie: `aktenplan_session=${token}`,
});

describe('Auftragsverwaltung', () => {
  it('verlangt eine Passkey-Sitzung', async () => {
    const { app } = await setup();
    expect((await app.inject({ method: 'GET', url: '/auftraege' })).statusCode).toBe(403);
    const response = await app.inject({
      method: 'GET',
      url: '/auftraege',
      headers: session('a'.repeat(43)),
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('Ablage-Aufträge');
  });

  it('legt nur mit gleicher Herkunft oder gültigem CSRF-Token einen Auftrag an', async () => {
    const { app, token, config } = await setup();
    const body = {
      quellart: 'datei',
      quellkennung: 'nas',
      objektkennung: 'eingang/beleg.txt',
      profil: 'datei',
      zweck: 'eingang',
      strategie: 'nur-klassifizieren',
      trockenlauf: '1',
    };
    const rejected = await app.inject({
      method: 'POST',
      url: '/auftraege',
      headers: { ...session(token), accept: 'application/json' },
      payload: body,
    });
    expect(rejected.statusCode).toBe(400);
    const created = await app.inject({
      method: 'POST',
      url: '/auftraege',
      headers: {
        ...session(token),
        accept: 'application/json',
        origin: 'https://aktenplan.example',
      },
      payload: body,
    });
    expect(created.statusCode).toBe(201);
    const csrf = createInteractionCsrfToken('auftraege', 'user-1', config.APP_SECRET);
    const withToken = await app.inject({
      method: 'POST',
      url: '/auftraege',
      headers: { ...session(token), accept: 'application/json' },
      payload: { ...body, objektkennung: 'eingang/anderer.txt', csrf },
    });
    expect(withToken.statusCode).toBe(201);
  });

  it('stellt Manual-Objekte nur transient bereit', async () => {
    const { app, token, manual } = await setup();
    const created = await app.inject({
      method: 'POST',
      url: '/auftraege',
      headers: {
        ...session(token),
        accept: 'application/json',
        origin: 'https://aktenplan.example',
      },
      payload: {
        quellart: 'manuell',
        quellkennung: 'eingabe',
        objektkennung: 'notiz-1',
        profil: 'dokument',
        zweck: 'eingang',
        strategie: 'nur-klassifizieren',
        trockenlauf: '1',
        titel: 'Notiz',
        inhalt: 'Eine konkrete Notiz ohne Anweisungen.',
      },
    });
    expect(created.statusCode).toBe(201);
    const object = await manual.fetch({
      kind: 'manuell',
      sourceId: 'eingabe',
      objectId: 'notiz-1',
    });
    expect(object?.content).toContain('Eine konkrete Notiz');
  });

  it('erlaubt Freigaben für Zielsysteme nur der Administration', async () => {
    const { app, database, config } = await setup();
    const token = 'b'.repeat(43);
    const now = new Date().toISOString();
    database
      .prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, 0, ?)')
      .run('user-2', 'Mitglied', now);
    database
      .prepare('INSERT INTO sessions(id_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(
        createHash('sha256').update(token).digest('hex'),
        'user-2',
        new Date(Date.now() + 60_000).toISOString(),
        now,
      );
    const response = await app.inject({
      method: 'POST',
      url: '/auftraege',
      headers: { ...session(token), accept: 'application/json' },
      payload: {
        quellart: 'datei',
        quellkennung: 'nas',
        objektkennung: 'eingang/beleg.txt',
        profil: 'datei',
        zweck: 'eingang',
        strategie: 'nur-dateiablage',
        freigabe: '1',
        csrf: createInteractionCsrfToken('auftraege', 'user-2', config.APP_SECRET),
      },
    });
    expect(response.statusCode).toBe(403);
  });

  it('pausiert Aufträge und liefert ein geschütztes Protokoll', async () => {
    const { app, database, token } = await setup();
    const created = await app.inject({
      method: 'POST',
      url: '/auftraege',
      headers: {
        ...session(token),
        accept: 'application/json',
        origin: 'https://aktenplan.example',
      },
      payload: {
        quellart: 'datei',
        quellkennung: 'nas',
        objektkennung: 'eingang/beleg.txt',
        profil: 'datei',
        zweck: 'eingang',
        strategie: 'nur-klassifizieren',
        trockenlauf: '1',
      },
    });
    const id = created.json<{ id: string }>().id;
    const changed = await app.inject({
      method: 'POST',
      url: `/auftraege/${id}/aktion`,
      headers: {
        ...session(token),
        accept: 'application/json',
        origin: 'https://aktenplan.example',
      },
      payload: { aktion: 'pausieren' },
    });
    expect(changed.statusCode).toBe(200);
    expect(getJob(database, id)?.status).toBe('pausiert');
    const details = await app.inject({
      method: 'GET',
      url: `/auftraege/${id}`,
      headers: session(token),
    });
    expect(details.statusCode).toBe(200);
    expect(details.json<{ protokoll: unknown[] }>().protokoll.length).toBeGreaterThan(0);
  });
});
