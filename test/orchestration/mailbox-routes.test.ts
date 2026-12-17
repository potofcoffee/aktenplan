import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import Fastify, { type FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../src/config/env.js';
import type { GmailOAuth } from '../../src/orchestration/gmail.js';
import type { SourceReference } from '../../src/orchestration/types.js';
import {
  defaultRedirectUri,
  registerMailboxRoutes,
} from '../../src/orchestration/mailbox-routes.js';
import { getMailbox, listMailboxes } from '../../src/orchestration/mailboxes.js';
import { createInteractionCsrfToken } from '../../src/security/origin.js';
import { openDatabase } from '../../src/security/database.js';

const secret = 'c'.repeat(43);
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

interface Setup {
  readonly app: FastifyInstance;
  readonly database: Database.Database;
  readonly config: AppConfig;
  readonly adminToken: string;
  readonly memberToken: string;
  readonly oauth: ReturnType<typeof vi.fn>;
}

async function setup(pending: readonly SourceReference[] = []): Promise<Setup> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-mailbox-routes-'));
  directories.push(directory);
  const database = await openDatabase(directory);
  const now = new Date().toISOString();
  const adminToken = `admin-1${'t'.repeat(36)}`;
  const memberToken = `member-1${'t'.repeat(35)}`;
  for (const [id, admin, token] of [
    ['admin-1', 1, adminToken],
    ['member-1', 0, memberToken],
  ] as const) {
    database
      .prepare('INSERT INTO users(id, display_name, is_admin, created_at) VALUES (?, ?, ?, ?)')
      .run(id, id, admin, now);
    database
      .prepare('INSERT INTO sessions(id_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(
        createHash('sha256').update(token).digest('hex'),
        id,
        new Date(Date.now() + 60_000).toISOString(),
        now,
      );
  }
  const config = {
    NODE_ENV: 'test',
    APP_URL: 'https://aktenplan.example',
    APP_SECRET: 's'.repeat(43),
    ABLAGE_ENABLED: true,
    ABLAGE_CREDENTIAL_SECRET: secret,
    ABLAGE_GMAIL_CLIENT_ID: '',
  } as AppConfig;
  const oauth = vi.fn(() => ({
    authorizationUrl: (_userId: string, email?: string): { url: string; state: string } => ({
      url: `https://accounts.google.com/auth?state=postfach-eins.abc&login_hint=${encodeURIComponent(email ?? '')}`,
      state: 'postfach-eins.abc',
    }),
    complete: (): Promise<boolean> => Promise.resolve(true),
    revoke: (): void => undefined,
    accountEmail: (): string | null => 'test@gmail.com',
  }));
  const app = Fastify({ logger: false });
  await app.register(cookie);
  await app.register(formbody);
  registerMailboxRoutes(
    app,
    database,
    config,
    secret,
    oauth as unknown as (id: string) => GmailOAuth,
    () => ({
      listPending: (): Promise<readonly SourceReference[]> => Promise.resolve(pending),
      fetch: (): Promise<null> => Promise.resolve(null),
    }),
    () =>
      Promise.resolve([
        { id: 'Label_1', name: 'Rechnungen' },
        { id: 'Label_2', name: 'Erledigt' },
      ]),
    () => null,
  );
  await app.ready();
  return {
    app,
    database,
    config,
    adminToken,
    memberToken,
    oauth,
  };
}

const session = (token: string): Record<string, string> => ({
  cookie: `aktenplan_session=${token}`,
});
const csrfFor = (config: AppConfig, id: string): string =>
  createInteractionCsrfToken('postfaecher', id, config.APP_SECRET);

const gmailPayload = (config: AppConfig, id = 'postfach-eins'): URLSearchParams =>
  new URLSearchParams({
    id,
    typ: 'gmail',
    name: 'Evangelisches Postfach',
    labels: 'Rechnungen, Gehalt',
    statusLabels: 'Erledigt',
    modus: 'archiviert',
    intervallMinuten: '5',
    batchGroesse: '10',
    csrf: csrfFor(config, 'admin-1'),
  });

describe('Postfach-Verwaltung in der Oberfläche', () => {
  it('verlangt eine Sitzung und Administratorrecht', async () => {
    const { app } = await setup();
    expect((await app.inject({ method: 'GET', url: '/postfaecher' })).statusCode).toBe(403);
    const { app: second, memberToken } = await setup();
    expect(
      (await second.inject({ method: 'GET', url: '/postfaecher', headers: session(memberToken) }))
        .statusCode,
    ).toBe(403);
    await app.close();
    await second.close();
  });

  it('zeigt die leere Liste und legt Gmail- und IMAP-Postfächer an', async () => {
    const { app, config, adminToken, database } = await setup();
    const initial = await app.inject({
      method: 'GET',
      url: '/postfaecher',
      headers: session(adminToken),
    });
    expect(initial.statusCode).toBe(200);
    expect(initial.body).toContain('E-Mail-Postfächer');
    expect(initial.body).toContain('Noch keine Postfächer konfiguriert.');
    expect(initial.body).toContain('Gmail Schritt für Schritt einrichten');
    expect(initial.body).toContain('console.cloud.google.com/apis/credentials');
    expect(initial.body).toContain('data-copy-redirect');
    expect(initial.body).toContain('https://aktenplan.example/oauth/gmail/callback');
    expect(initial.body).toContain('/mailboxes.js');
    expect(initial.body).toContain('name="intervallMinuten"');
    expect(initial.body).toContain('Prüfintervall in Minuten (0 = aus)');
    expect(initial.body).toContain('name="batchGroesse"');
    expect(initial.body).not.toContain('name="clientId"');
    expect(defaultRedirectUri(config)).toBe('https://aktenplan.example/oauth/gmail/callback');
    const created = await app.inject({
      method: 'POST',
      url: '/postfaecher',
      headers: {
        ...session(adminToken),
        origin: 'https://fremd.example',
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: gmailPayload(config).toString(),
    });
    expect(created.statusCode).toBe(303);
    expect(listMailboxes(database, secret).map((entry) => entry.id)).toEqual(['postfach-eins']);
    const imap = await app.inject({
      method: 'POST',
      url: '/postfaecher',
      headers: { ...session(adminToken), 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        id: 'imap-eins',
        typ: 'imap',
        name: 'IMAP-Postfach',
        host: 'imap.example',
        port: '993',
        user: 'user@example',
        password: 'geheim',
        archivOrdner: 'Archiv',
        eingangOrdner: 'INBOX',
        intervallMinuten: '0',
        batchGroesse: '10',
        csrf: csrfFor(config, 'admin-1'),
      }).toString(),
    });
    expect(imap.statusCode).toBe(303);
    expect(listMailboxes(database, secret)).toHaveLength(2);
    await app.close();
  });

  it('weist fremde Herkunft ohne gültiges Token zurück', async () => {
    const { app, adminToken } = await setup();
    const response = await app.inject({
      method: 'POST',
      url: '/postfaecher',
      headers: {
        ...session(adminToken),
        origin: 'https://fremd.example',
        'content-type': 'application/x-www-form-urlencoded',
      },
      payload: new URLSearchParams({
        id: 'postfach-eins',
        typ: 'imap',
        name: 'Postfach',
        host: 'imap.example',
        port: '993',
        user: 'user@example',
        password: 'geheim',
        archivOrdner: 'Archiv',
        eingangOrdner: 'INBOX',
        intervallMinuten: '0',
        batchGroesse: '10',
      }).toString(),
    });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it('verbindet, trennt und löscht ein Postfach', async () => {
    const { app, config, adminToken, database, oauth } = await setup();
    await app.inject({
      method: 'POST',
      url: '/postfaecher',
      headers: { ...session(adminToken), 'content-type': 'application/x-www-form-urlencoded' },
      payload: gmailPayload(config).toString(),
    });
    const connect = await app.inject({
      method: 'POST',
      url: '/postfaecher/gmail/postfach-eins/verbinden',
      headers: { ...session(adminToken), 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        email: 'mein-postfach@gmail.com',
        csrf: csrfFor(config, 'admin-1'),
      }).toString(),
    });
    expect(connect.statusCode).toBe(302);
    expect(connect.headers.location).toContain('accounts.google.com');
    expect(connect.headers.location).toContain('login_hint=mein-postfach%40gmail.com');
    const callback = await app.inject({
      method: 'GET',
      url: '/oauth/gmail/callback?state=postfach-eins.abc&code=synthetic',
    });
    expect(callback.statusCode).toBe(303);
    expect(callback.headers.location).toContain('/postfaecher/gmail/postfach-eins/labels');
    expect(oauth).toHaveBeenCalledWith('postfach-eins');
    const labelPage = await app.inject({
      method: 'GET',
      url: '/postfaecher/gmail/postfach-eins/labels?verbunden=1',
      headers: session(adminToken),
    });
    expect(labelPage.statusCode).toBe(200);
    expect(labelPage.body).toContain('Rechnungen');
    expect(labelPage.body).toContain('name="labels"');
    expect(labelPage.body).toContain('name="statusLabels"');
    expect(labelPage.body).toContain('Google-Freigabe erteilt');
    const selected = await app.inject({
      method: 'POST',
      url: '/postfaecher/gmail/postfach-eins/labels',
      headers: { ...session(adminToken), 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        labels: 'Label_1',
        statusLabels: 'Label_2',
        csrf: csrfFor(config, 'admin-1'),
      }).toString(),
    });
    expect(selected.statusCode).toBe(303);
    const saved = getMailbox(database, secret, 'postfach-eins');
    expect(saved?.typ === 'gmail' && saved.einstellungen.labels).toEqual(['Label_1']);
    expect(saved?.typ === 'gmail' && saved.einstellungen.statusLabels).toEqual(['Label_2']);
    const disconnect = await app.inject({
      method: 'POST',
      url: '/postfaecher/gmail/postfach-eins/trennen',
      headers: { ...session(adminToken), 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ csrf: csrfFor(config, 'admin-1') }).toString(),
    });
    expect(disconnect.statusCode).toBe(303);
    const removed = await app.inject({
      method: 'POST',
      url: '/postfaecher/postfach-eins/loeschen',
      headers: { ...session(adminToken), 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ csrf: csrfFor(config, 'admin-1') }).toString(),
    });
    expect(removed.statusCode).toBe(303);
    expect(getMailbox(database, secret, 'postfach-eins')).toBeNull();
    await app.close();
  });

  it('merkt eine Testnachricht als Trockenlauf-Auftrag vor', async () => {
    const reference: SourceReference = {
      kind: 'gmail',
      sourceId: 'postfach-eins',
      objectId: 'synthetische-nachricht',
    };
    const { app, config, adminToken, database } = await setup([reference]);
    await app.inject({
      method: 'POST',
      url: '/postfaecher',
      headers: { ...session(adminToken), 'content-type': 'application/x-www-form-urlencoded' },
      payload: gmailPayload(config).toString(),
    });
    const response = await app.inject({
      method: 'POST',
      url: '/postfaecher/postfach-eins/testen',
      headers: { ...session(adminToken), 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ csrf: csrfFor(config, 'admin-1') }).toString(),
    });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toMatch(/^\/auftraege\//u);
    const jobs = database.prepare('SELECT COUNT(*) AS n FROM orchestration_jobs').get() as {
      n: number;
    };
    expect(jobs.n).toBe(1);
    const job = database.prepare('SELECT dry_run, source_id FROM orchestration_jobs').get() as {
      dry_run: number;
      source_id: string;
    };
    expect(job.dry_run).toBe(1);
    expect(job.source_id).toBe('postfach-eins');
    await app.close();
  });
});
