import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import Fastify, { type FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerAsnRoutes } from '../../src/asn/routes.js';
import type { AppConfig } from '../../src/config/env.js';
import { openDatabase } from '../../src/security/database.js';
import { createInteractionCsrfToken } from '../../src/security/origin.js';

let directory: string;
let database: Database.Database;
let app: FastifyInstance;
let config: AppConfig;
const token = 'a'.repeat(43);
const userId = 'asn-user';

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-asn-routes-'));
  database = await openDatabase(directory);
  const now = new Date().toISOString();
  database
    .prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, 1, ?)')
    .run(userId, 'ASN-Prüfer', now);
  database
    .prepare('INSERT INTO sessions(id_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(
      createHash('sha256').update(token).digest('hex'),
      userId,
      new Date(Date.now() + 60_000).toISOString(),
      now,
    );
  config = {
    NODE_ENV: 'test',
    APP_URL: 'https://aktenplan.example',
    APP_SECRET: 's'.repeat(43),
  } as AppConfig;
  app = Fastify({ logger: false });
  await app.register(cookie);
  await app.register(formbody);
  registerAsnRoutes(app, database, config);
  await app.ready();
});
afterAll(async () => {
  database.close();
  await app.close();
  await rm(directory, { recursive: true, force: true });
});

const session = { cookie: `aktenplan_session=${token}` };
const csrf = (): string => createInteractionCsrfToken('asn', userId, config.APP_SECRET);
const payload = (overrides: Record<string, string> = {}): string =>
  new URLSearchParams({
    profil: 'avery-l4731rev-25',
    praefix: 'ASN',
    startAsn: '1',
    anzahl: '2',
    startPosition: '0',
    versatzX: '0',
    versatzY: '0',
    qrGroesse: '8',
    ruhigzone: '4',
    modus: 'vorschau',
    csrf: csrf(),
    ...overrides,
  }).toString();

describe('ASN-Oberfläche', () => {
  it('verlangt für die Seite eine Sitzung', async () => {
    const anonymous = await app.inject({ method: 'GET', url: '/asn', maxRedirects: 0 });
    expect(anonymous.statusCode).toBe(302);
    expect(anonymous.headers.location).toBe('/login');
    const authenticated = await app.inject({ method: 'GET', url: '/asn', headers: session });
    expect(authenticated.statusCode).toBe(200);
    expect(authenticated.body).toContain('ASN-Etiketten');
    expect(authenticated.body).toContain('/asn.js');
    expect(authenticated.body).toContain('name="csrf"');
    expect(authenticated.body).toContain(
      '<select class="form-select" id="asn-profil" name="profil">',
    );
    expect(authenticated.body).toContain('Avery L4731REV-25 (25,4 x 10 mm)');
    expect(authenticated.body).toContain('name="praefix"');
    expect(authenticated.body).toContain('value="ASN"');
    expect(authenticated.body).toContain(
      '<select class="form-select" id="asn-modus" name="modus">',
    );
    expect(authenticated.body).toContain('<option value="druck"');
    expect(authenticated.body).toContain('<option value="vorschau" selected');
    expect(authenticated.body).toContain('<option value="kalibrierung"');
    expect(authenticated.body).toContain(
      '<input class="form-check-input" type="checkbox" id="asn-zweizeilig" name="zweizeilig" value="an">',
    );
    expect(authenticated.body).toContain('Zweizeiliger Text');
    expect(authenticated.body).not.toContain('asn-modi');
  });

  it('erzeugt eine PDF-Antwort ohne Cache und mit Downloadname', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/asn/pdf',
      headers: { ...session, 'content-type': 'application/x-www-form-urlencoded' },
      payload: payload(),
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/pdf');
    expect(response.headers['content-disposition']).toContain('asn-etiketten.pdf');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('akzeptiert die zweizeilige Textoption und weist unbekannte Werte zurück', async () => {
    const aktiviert = await app.inject({
      method: 'POST',
      url: '/asn/pdf',
      headers: { ...session, 'content-type': 'application/x-www-form-urlencoded' },
      payload: payload({ zweizeilig: 'an' }),
    });
    expect(aktiviert.statusCode).toBe(200);
    expect(aktiviert.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    const ungueltig = await app.inject({
      method: 'POST',
      url: '/asn/pdf',
      headers: { ...session, 'content-type': 'application/x-www-form-urlencoded' },
      payload: payload({ zweizeilig: 'ja' }),
    });
    expect(ungueltig.statusCode).toBe(400);
  });

  it('akzeptiert ein abweichendes Präfix', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/asn/pdf',
      headers: { ...session, 'content-type': 'application/x-www-form-urlencoded' },
      payload: payload({ praefix: 'PRJ' }),
    });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('erzeugt einen Kalibrierungsbogen', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/asn/kalibrierung',
      headers: { ...session, 'content-type': 'application/x-www-form-urlencoded' },
      payload: payload({ modus: 'vorschau' }),
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-disposition']).toContain('asn-kalibrierung.pdf');
  });

  it('weist anonyme, fremde Herkunft ohne Token und ungültige Werte zurück', async () => {
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/asn/pdf',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          payload: payload(),
        })
      ).statusCode,
    ).toBe(403);
    const fremd = await app.inject({
      method: 'POST',
      url: '/asn/pdf',
      headers: {
        ...session,
        origin: 'https://fremd.example',
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: payload().replace(`csrf=${csrf()}`, ''),
    });
    expect(fremd.statusCode).toBe(403);
    const ungueltig = await app.inject({
      method: 'POST',
      url: '/asn/pdf',
      headers: { ...session, 'content-type': 'application/x-www-form-urlencoded' },
      payload: payload({ ruhigzone: '2' }),
    });
    expect(ungueltig.statusCode).toBe(400);
  });
});
