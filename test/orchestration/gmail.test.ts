import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GmailOAuth,
  GmailQuelle,
  GmailZiel,
  type GmailConfig,
} from '../../src/orchestration/gmail.js';
import { loadCredential } from '../../src/orchestration/store.js';
import { openDatabase } from '../../src/security/database.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const secret = 'g'.repeat(48);
const config: GmailConfig = {
  clientId: 'client.apps.googleusercontent.com',
  clientSecret: 'client-secret',
  redirectUri: 'https://aktenplan.example/oauth/gmail/callback',
  sourceId: 'gmail',
  labels: [],
  statusLabels: [],
  archivedOnly: true,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const answer = (body: unknown): Promise<Response> => Promise.resolve(json(body));

async function database(): Promise<Database.Database> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aktenplan-gmail-'));
  directories.push(directory);
  return openDatabase(directory);
}

const message = {
  id: 'm1',
  internalDate: '1760000000000',
  labelIds: ['ARCHIVE'],
  payload: {
    headers: [
      { name: 'Subject', value: 'Versicherung Rechnung' },
      { name: 'From', value: 'Versicherung <service@example.de>' },
      { name: 'Date', value: 'Mon, 01 Jun 2026 10:00:00 +0000' },
    ],
    parts: [
      {
        mimeType: 'text/plain',
        body: { data: Buffer.from('Rechnungstext').toString('base64url') },
      },
      {
        mimeType: 'application/pdf',
        filename: 'rechnung.pdf',
        body: { attachmentId: 'att1' },
      },
    ],
  },
};

describe('Gmail-Adapter', () => {
  it('verlangt PKCE und speichert Tokens verschlüsselt', async () => {
    const db = await database();
    const calls: string[] = [];
    const fetchImpl = (url: string): Promise<Response> => {
      calls.push(url);
      return answer({ access_token: 'access', refresh_token: 'refresh', expiry_date: 0 });
    };
    const oauth = new GmailOAuth(db, secret, config, fetchImpl);
    const { url, state } = oauth.authorizationUrl('user-1', 'mein-postfach@gmail.com');
    expect(url).toContain('code_challenge_method=S256');
    expect(url).toContain('access_type=offline');
    expect(url).toContain(`state=${state}`);
    expect(new URL(url).searchParams.get('login_hint')).toBe('mein-postfach@gmail.com');
    expect(await oauth.complete('falsch', 'code')).toBe(false);
    expect(await oauth.complete(state, 'code')).toBe(true);
    const stored = loadCredential(db, 'gmail:gmail');
    expect(stored).not.toContain('refresh');
    expect(oauth.accountEmail()).toBe('mein-postfach@gmail.com');
    expect(calls).toHaveLength(1);
  });

  it('listet die Gmail-Labels für die Auswahl im Verbindungsablauf', async () => {
    const db = await database();
    const fetchImpl = (url: string): Promise<Response> => {
      if (url.endsWith('/labels'))
        return answer({
          labels: [
            { id: 'Label_1', name: 'Rechnungen' },
            { id: 'Label_2', name: 'Erledigt' },
            { id: 'SENT' },
          ],
        });
      return answer({ access_token: 'access', refresh_token: 'refresh' });
    };
    const oauth = new GmailOAuth(db, secret, config, fetchImpl);
    const { state } = oauth.authorizationUrl('user-1', 'mein-postfach@gmail.com');
    expect(await oauth.complete(state, 'code')).toBe(true);
    const source = new GmailQuelle(db, secret, config, fetchImpl);
    expect(await source.listLabels()).toEqual([
      { id: 'Label_1', name: 'Rechnungen' },
      { id: 'Label_2', name: 'Erledigt' },
    ]);
  });

  it('schließt Spam, Papierkorb, Entwürfe und INBOX aus', async () => {
    const db = await database();
    let query = '';
    const fetchImpl = (url: string): Promise<Response> => {
      if (url.includes('/messages?q=')) {
        query = decodeURIComponent(new URL(url).searchParams.get('q') ?? '');
        return answer({ messages: [{ id: 'm1' }] });
      }
      return answer(message);
    };
    const oauth = new GmailOAuth(db, secret, config, () =>
      answer({ access_token: 'a', refresh_token: 'r' }),
    );
    const { state } = oauth.authorizationUrl('user-1');
    await oauth.complete(state, 'code');
    const source = new GmailQuelle(db, secret, config, fetchImpl);
    const pending = await source.listPending(10);
    expect(pending).toHaveLength(1);
    expect(query).toContain('-in:spam');
    expect(query).toContain('-in:trash');
    expect(query).toContain('-in:drafts');
    expect(query).toContain('-in:inbox');
  });

  it('liest Nachrichten und meldet Anhänge mit Hash', async () => {
    const db = await database();
    const fetchImpl = (url: string): Promise<Response> => {
      if (url.includes('/attachments/'))
        return answer({ data: Buffer.from('pdf').toString('base64url') });
      return answer(message);
    };
    const oauth = new GmailOAuth(db, secret, config, () =>
      answer({ access_token: 'a', refresh_token: 'r' }),
    );
    const { state } = oauth.authorizationUrl('user-1');
    await oauth.complete(state, 'code');
    const source = new GmailQuelle(db, secret, config, fetchImpl);
    const object = await source.fetch({ kind: 'gmail', sourceId: 'gmail', objectId: 'm1' });
    expect(object?.title).toBe('Versicherung Rechnung');
    expect(object?.content).toContain('Rechnungstext');
    expect(object?.metadata['attachmentId']).toBe('att1');
    expect(object?.metadata['hash']).toHaveLength(64);
  });

  it('erstellt Labels und ändert nur addLabelIds', async () => {
    const calls: Array<{ path: string; method: string; body: string }> = [];
    const fetchImpl = (url: string, init: RequestInit = {}): Promise<Response> => {
      const path = new URL(url).pathname;
      const body = typeof init.body === 'string' ? init.body : '';
      calls.push({ path, method: init.method ?? 'GET', body });
      if (path === '/gmail/v1/users/me/labels' && (init.method ?? 'GET') === 'GET')
        return answer({ labels: [] });
      if (path === '/gmail/v1/users/me/labels') return answer({ id: 'label-1' });
      return answer({});
    };
    const target = new GmailZiel(() => Promise.resolve('token'), fetchImpl);
    const object: Parameters<typeof target.apply>[1] = {
      reference: { kind: 'gmail', sourceId: 'gmail', objectId: 'm1' },
      profile: 'email',
      title: 'Betreff',
      content: 'Text',
      metadata: {},
      receivedAt: new Date().toISOString(),
      alreadyClassified: false,
      restricted: false,
    };
    expect(
      await target.apply(
        {
          type: 'gmail.label',
          messageId: 'm1',
          labelNames: ['P2 - Gesundheit', 'P21.1 - Versicherung'],
        },
        object,
      ),
    ).toBe('Labels 2');
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(3);
    expect(calls.some((call) => call.body.includes('addLabelIds'))).toBe(true);
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
  });
});
